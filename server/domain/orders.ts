import type {
  Channel,
  DeliveryMethod,
  OrderStatus,
  PaymentMethod,
} from '../../shared/constants.js';
import { normalisePhone, orderNumber } from '../../shared/money.js';
import { allowedTransitions, canTransition } from '../../shared/transitions.js';
import { all, get, run, tx } from '../db/connection.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import type { AuditEntry } from './audit.js';
import { audit, auditFor } from './audit.js';
import type { Ctx } from './context.js';
import type { OrderRow, OrderSummary } from './orderCore.js';
import { getOrderRow, ORDER_SELECT, toSummary } from './orderCore.js';
import { recordPayment } from './payments.js';
import { appendLedger, onHand } from './stock.js';

export interface CreateOrderInput {
  customer: { id: number } | { name: string; phone?: string | undefined };
  channel: Channel;
  deliveryMethod: DeliveryMethod;
  address?: string | undefined;
  deliveryFeeKes?: number | undefined;
  note?: string | undefined;
  items: { variantId: number; qty: number }[];
  payNow?: { method: 'cash' } | { method: 'mpesa'; txCode: string } | undefined;
}

const WALKIN_NAME = 'Walk-in customer';

export function resolveCustomer(ctx: Ctx, c: CreateOrderInput['customer']): number {
  if ('id' in c) {
    if (!get(ctx.db, 'SELECT 1 FROM customers WHERE id = ?', c.id)) throw notFound('Customer');
    return c.id;
  }
  const phone = c.phone ? normalisePhone(c.phone) : null;
  if (c.phone && !phone)
    throw badRequest('That phone number does not look right (try 0700 000 001)');
  if (phone) {
    const existing = get<{ id: number }>(ctx.db, 'SELECT id FROM customers WHERE phone = ?', phone);
    if (existing) return existing.id;
  } else if (c.name.trim() === '' || c.name === WALKIN_NAME) {
    const w = get<{ id: number }>(
      ctx.db,
      'SELECT id FROM customers WHERE phone IS NULL AND name = ?',
      WALKIN_NAME,
    );
    if (w) return w.id;
    c = { name: WALKIN_NAME };
  }
  const res = run(
    ctx.db,
    'INSERT INTO customers (name, phone, created_at) VALUES (?,?,?)',
    c.name.trim() || WALKIN_NAME,
    phone,
    ctx.now(),
  );
  const id = Number(res.lastInsertRowid);
  audit(ctx, 'customer', id, 'customer.created', { name: c.name });
  return id;
}

export function createOrder(ctx: Ctx, input: CreateOrderInput): number {
  if (input.items.length === 0) throw badRequest('Add at least one item');
  if (input.deliveryMethod === 'delivery' && (input.address ?? '').trim().length < 3) {
    throw badRequest('A delivery order needs an address');
  }
  return tx(ctx.db, () => {
    // Merge repeated variants so the stock check sees the true quantity.
    const wanted = new Map<number, number>();
    for (const it of input.items)
      wanted.set(it.variantId, (wanted.get(it.variantId) ?? 0) + it.qty);

    const lines: { variantId: number; sku: string; name: string; price: number; qty: number }[] =
      [];
    const shortages: { variantId: number; name: string; available: number; requested: number }[] =
      [];
    for (const [variantId, qty] of wanted) {
      const v = get<{
        id: number;
        sku: string;
        label: string;
        price_kes: number;
        allow_negative: number;
        name: string;
        active: number;
      }>(
        ctx.db,
        `SELECT v.id, v.sku, v.label, v.price_kes, v.allow_negative, v.active, p.name
           FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`,
        variantId,
      );
      if (!v || !v.active) throw notFound(`Variant ${variantId}`);
      const name = v.label ? `${v.name} (${v.label})` : v.name;
      const available = onHand(ctx.db, variantId);
      if (available < qty && !v.allow_negative)
        shortages.push({ variantId, name, available, requested: qty });
      lines.push({ variantId, sku: v.sku, name, price: v.price_kes, qty });
    }
    if (shortages.length > 0) {
      throw conflict(
        'insufficient_stock',
        'Not enough stock for: ' +
          shortages.map((s) => `${s.name} (${s.available} left)`).join(', '),
        shortages,
      );
    }

    const customerId = resolveCustomer(ctx, input.customer);
    const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
    const fee = input.deliveryMethod === 'delivery' ? (input.deliveryFeeKes ?? 0) : 0;
    const now = ctx.now();
    const res = run(
      ctx.db,
      `INSERT INTO orders (customer_id, channel, status, delivery_method, address, delivery_fee_kes,
                           subtotal_kes, total_kes, note, created_by, created_at, updated_at)
       VALUES (?,?, 'new', ?,?,?,?,?,?,?,?,?)`,
      customerId,
      input.channel,
      input.deliveryMethod,
      input.deliveryMethod === 'delivery' ? (input.address ?? '').trim() : null,
      fee,
      subtotal,
      subtotal + fee,
      input.note?.trim() || null,
      ctx.actor.id,
      now,
      now,
    );
    const orderId = Number(res.lastInsertRowid);
    for (const l of lines) {
      run(
        ctx.db,
        `INSERT INTO order_items (order_id, variant_id, sku, name, unit_price_kes, qty, line_total_kes)
         VALUES (?,?,?,?,?,?,?)`,
        orderId,
        l.variantId,
        l.sku,
        l.name,
        l.price,
        l.qty,
        l.price * l.qty,
      );
      appendLedger(ctx, {
        variantId: l.variantId,
        kind: 'sale',
        qtyDelta: -l.qty,
        refType: 'order',
        refId: orderId,
        reason: `Order ${orderNumber(orderId)}`,
      });
    }
    audit(ctx, 'order', orderId, 'order.created', {
      channel: input.channel,
      totalKes: subtotal + fee,
      items: lines.length,
    });
    if (input.payNow) {
      recordPayment(ctx, orderId, {
        method: input.payNow.method as PaymentMethod,
        ...(input.payNow.method === 'mpesa' ? { txCode: input.payNow.txCode } : {}),
      });
    }
    return orderId;
  });
}

/**
 * Move an order along the state machine. The graph itself lives in shared/transitions so the UI
 * offers exactly the moves the server will accept. `expectedFrom` guards against a stale board.
 */
export function transitionOrder(
  ctx: Ctx,
  orderId: number,
  to: OrderStatus,
  opts: { reason?: string | undefined; expectedFrom?: OrderStatus | undefined } = {},
) {
  return tx(ctx.db, () => {
    const o = getOrderRow(ctx.db, orderId);
    if (opts.expectedFrom && opts.expectedFrom !== o.status) {
      throw conflict(
        'stale_status',
        `${orderNumber(orderId)} is now "${o.status}", not "${opts.expectedFrom}". Refresh and try again.`,
        { current: o.status },
      );
    }
    if (!canTransition(o.status, to, o.delivery_method)) {
      throw conflict(
        'invalid_transition',
        `Cannot move ${orderNumber(orderId)} from "${o.status}" to "${to}"`,
        { from: o.status, to, allowed: allowedTransitions(o.status, o.delivery_method) },
      );
    }
    const balance = o.total_kes - o.paid_kes;
    if (to === 'paid' && balance > 0) {
      throw conflict(
        'balance_outstanding',
        `${orderNumber(orderId)} still has KES ${balance} to pay. Confirm the payment in the inbox or record cash.`,
        { balanceKes: balance },
      );
    }
    if (to === 'cancelled') {
      const reason = (opts.reason ?? '').trim();
      if (reason.length < 3) throw badRequest('Say why the order is being cancelled');
      cancelEffects(ctx, o, reason);
    }
    run(
      ctx.db,
      'UPDATE orders SET status = ?, updated_at = ?, cancel_reason = COALESCE(?, cancel_reason) WHERE id = ?',
      to,
      ctx.now(),
      to === 'cancelled' ? (opts.reason ?? '').trim() : null,
      orderId,
    );
    audit(ctx, 'order', orderId, 'order.status', {
      from: o.status,
      to,
      ...(to === 'cancelled' ? { reason: (opts.reason ?? '').trim() } : {}),
    });
    return { id: orderId, status: to };
  });
}

/** Cancelling puts the goods back (return entries) and releases any money (negative allocations). */
function cancelEffects(ctx: Ctx, o: OrderRow, reason: string) {
  const items = all<{ variant_id: number; qty: number }>(
    ctx.db,
    'SELECT variant_id, qty FROM order_items WHERE order_id = ?',
    o.id,
  );
  for (const it of items) {
    appendLedger(ctx, {
      variantId: it.variant_id,
      kind: 'return',
      qtyDelta: it.qty,
      refType: 'order',
      refId: o.id,
      reason: `Order ${orderNumber(o.id)} cancelled: ${reason}`,
    });
  }
  const allocations = all<{ payment_id: number; net: number }>(
    ctx.db,
    `SELECT payment_id, SUM(amount_kes) AS net FROM payment_allocations
      WHERE order_id = ? AND kind = 'order' GROUP BY payment_id HAVING SUM(amount_kes) > 0`,
    o.id,
  );
  for (const a of allocations) {
    run(
      ctx.db,
      `INSERT INTO payment_allocations (payment_id, kind, order_id, amount_kes, reason, staff_id, created_at)
       VALUES (?, 'order', ?, ?, ?, ?, ?)`,
      a.payment_id,
      o.id,
      -a.net,
      `Order cancelled: ${reason}`,
      ctx.actor.id,
      ctx.now(),
    );
  }
}

export interface OrderFilters {
  status?: OrderStatus[];
  q?: string;
  channel?: Channel;
  from?: number;
  to?: number;
  limit: number;
  offset: number;
}

export function listOrders(ctx: Pick<Ctx, 'db'>, f: OrderFilters) {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (f.status?.length) {
    where.push(`status IN (${f.status.map(() => '?').join(',')})`);
    params.push(...f.status);
  }
  if (f.channel) {
    where.push('channel = ?');
    params.push(f.channel);
  }
  if (f.from !== undefined) {
    where.push('created_at >= ?');
    params.push(f.from);
  }
  if (f.to !== undefined) {
    where.push('created_at < ?');
    params.push(f.to);
  }
  if (f.q) {
    const q = f.q.trim();
    const digits = q.replace(/\D/g, '');
    const like = `%${q.replace(/[%_]/g, '')}%`;
    const clauses = ['customer_name LIKE ?'];
    params.push(like);
    if (/^(d-?)?\d+$/i.test(q) && digits) {
      clauses.push('id = ?');
      params.push(Number(digits));
    }
    if (digits.length >= 4) {
      clauses.push('customer_phone LIKE ?');
      params.push(`%${digits.replace(/^0/, '')}%`);
    }
    where.push(`(${clauses.join(' OR ')})`);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total =
    get<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM (${ORDER_SELECT}) ${w}`, ...params)?.n ??
    0;
  const rows = all<OrderRow>(
    ctx.db,
    `SELECT * FROM (${ORDER_SELECT}) ${w} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    ...params,
    f.limit,
    f.offset,
  );
  return { items: rows.map(toSummary), total };
}

/** Everything still in flight, plus what finished since `sinceMs` (so the board stays short). */
export function boardOrders(ctx: Pick<Ctx, 'db'>, sinceMs: number): OrderSummary[] {
  const rows = all<OrderRow>(
    ctx.db,
    `SELECT * FROM (${ORDER_SELECT})
      WHERE status IN ('new','paid','packed','out_for_delivery','ready_for_pickup')
         OR (status IN ('completed','cancelled') AND updated_at >= ?)
      ORDER BY created_at DESC, id DESC`,
    sinceMs,
  );
  return rows.map(toSummary);
}

export interface OrderDetail extends OrderSummary {
  deliveryFeeKes: number;
  subtotalKes: number;
  cancelReason: string | null;
  items: {
    id: number;
    variantId: number;
    sku: string;
    name: string;
    unitPriceKes: number;
    qty: number;
    lineTotalKes: number;
  }[];
  payments: {
    paymentId: number;
    method: PaymentMethod;
    txCode: string | null;
    amountKes: number;
    reason: string | null;
    at: number;
    staffName: string | null;
  }[];
  timeline: AuditEntry[];
  nextStatuses: OrderStatus[];
}

export function orderDetail(ctx: Pick<Ctx, 'db'>, id: number): OrderDetail {
  const row = getOrderRow(ctx.db, id);
  const items = all<{
    id: number;
    variant_id: number;
    sku: string;
    name: string;
    unit_price_kes: number;
    qty: number;
    line_total_kes: number;
  }>(ctx.db, 'SELECT * FROM order_items WHERE order_id = ? ORDER BY id', id);
  const payments = all<{
    payment_id: number;
    method: PaymentMethod;
    tx_code: string | null;
    amount_kes: number;
    reason: string | null;
    created_at: number;
    staff_name: string | null;
  }>(
    ctx.db,
    `SELECT a.payment_id, p.method, p.tx_code, a.amount_kes, a.reason, a.created_at, s.name AS staff_name
       FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
       LEFT JOIN staff s ON s.id = a.staff_id
      WHERE a.order_id = ? AND a.kind = 'order' ORDER BY a.id`,
    id,
  );
  return {
    ...toSummary(row),
    deliveryFeeKes: row.delivery_fee_kes,
    subtotalKes: row.subtotal_kes,
    cancelReason: row.cancel_reason,
    items: items.map((i) => ({
      id: i.id,
      variantId: i.variant_id,
      sku: i.sku,
      name: i.name,
      unitPriceKes: i.unit_price_kes,
      qty: i.qty,
      lineTotalKes: i.line_total_kes,
    })),
    payments: payments.map((p) => ({
      paymentId: p.payment_id,
      method: p.method,
      txCode: p.tx_code,
      amountKes: p.amount_kes,
      reason: p.reason,
      at: p.created_at,
      staffName: p.staff_name,
    })),
    timeline: auditFor(ctx, 'order', id),
    nextStatuses: allowedTransitions(row.status, row.delivery_method),
  };
}

export interface PackingOrder {
  id: number;
  number: string;
  status: OrderStatus;
  deliveryMethod: DeliveryMethod;
  customerName: string;
  address: string | null;
  note: string | null;
  createdAt: number;
  items: { name: string; qty: number }[];
  nextStatuses: OrderStatus[];
}

/** What a packer may see: no prices, no payments, no phone numbers. */
export function packingQueue(ctx: Pick<Ctx, 'db'>): PackingOrder[] {
  const rows = all<OrderRow>(
    ctx.db,
    `SELECT * FROM (${ORDER_SELECT})
      WHERE status IN ('paid','packed','out_for_delivery','ready_for_pickup')
      ORDER BY CASE status WHEN 'paid' THEN 0 WHEN 'packed' THEN 1 ELSE 2 END, created_at`,
  );
  if (rows.length === 0) return [];
  const items = all<{ order_id: number; name: string; qty: number }>(
    ctx.db,
    `SELECT order_id, name, qty FROM order_items WHERE order_id IN (${rows.map(() => '?').join(',')}) ORDER BY id`,
    ...rows.map((r) => r.id),
  );
  const byOrder = new Map<number, { name: string; qty: number }[]>();
  for (const i of items) {
    const list = byOrder.get(i.order_id) ?? [];
    list.push({ name: i.name, qty: i.qty });
    byOrder.set(i.order_id, list);
  }
  return rows.map((r) => ({
    id: r.id,
    number: orderNumber(r.id),
    status: r.status,
    deliveryMethod: r.delivery_method,
    customerName: r.customer_name.split(' ')[0] ?? r.customer_name,
    address: r.address,
    note: r.note,
    createdAt: r.created_at,
    items: byOrder.get(r.id) ?? [],
    nextStatuses: allowedTransitions(r.status, r.delivery_method).filter((s) => s !== 'cancelled'),
  }));
}
