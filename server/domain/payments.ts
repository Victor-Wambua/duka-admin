import { orderNumber } from '../../shared/money.js';
import { all, get, run, tx } from '../db/connection.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { audit } from './audit.js';
import type { Ctx } from './context.js';
import type { MatchResult, OpenOrder } from './matching.js';
import { matchPayment, orderIdFromReference } from './matching.js';
import type { ParsedPayment } from './mpesaParser.js';
import { getOrderRow, markPaidIfCovered, openOrdersWithBalance } from './orderCore.js';
import type { PaymentMethod, PaymentStatus } from '../../shared/constants.js';

const DUPLICATE_WINDOW_MS = 30 * 60_000;

interface PaymentRow {
  id: number;
  method: PaymentMethod;
  source: 'sms' | 'csv' | 'manual';
  tx_code: string | null;
  amount_kes: number;
  payer_phone: string | null;
  payer_name: string | null;
  account_ref: string | null;
  received_at: number;
  status: PaymentStatus;
  duplicate_of: number | null;
  duplicate_code: string | null;
  note: string | null;
  allocated_kes: number;
  refunded_kes: number;
  resolved_by_name: string | null;
  resolved_at: number | null;
}

const PAYMENT_SELECT = `
  SELECT p.*, d.tx_code AS duplicate_code, s.name AS resolved_by_name,
         COALESCE((SELECT SUM(a.amount_kes) FROM payment_allocations a
                    WHERE a.payment_id = p.id AND a.kind = 'order'), 0) AS allocated_kes,
         COALESCE((SELECT SUM(a.amount_kes) FROM payment_allocations a
                    WHERE a.payment_id = p.id AND a.kind = 'refund'), 0) AS refunded_kes
    FROM payments p
    LEFT JOIN payments d ON d.id = p.duplicate_of
    LEFT JOIN staff s ON s.id = p.resolved_by`;

export interface CandidateDto {
  orderId: number;
  number: string;
  customerName: string;
  totalKes: number;
  balanceKes: number;
  createdAt: number;
  score: number;
  confidence: 'high' | 'medium' | 'low';
  relation: 'exact' | 'partial' | 'overpay';
  reasons: string[];
}

export interface PaymentDto {
  id: number;
  method: PaymentMethod;
  source: 'sms' | 'csv' | 'manual';
  txCode: string | null;
  amountKes: number;
  payerPhone: string | null;
  payerName: string | null;
  accountRef: string | null;
  receivedAt: number;
  status: PaymentStatus;
  duplicateOfId: number | null;
  duplicateOfCode: string | null;
  note: string | null;
  allocatedKes: number;
  refundedKes: number;
  unallocatedKes: number;
  resolvedByName: string | null;
  resolvedAt: number | null;
  /** Reference points at an order that is already fully paid: likely a second payment for it. */
  alreadyPaidOrderNumber: string | null;
  match:
    | (Omit<MatchResult, 'candidates' | 'best'> & {
        candidates: CandidateDto[];
        best: CandidateDto | null;
      })
    | null;
}

function toDto(r: PaymentRow): PaymentDto {
  return {
    id: r.id,
    method: r.method,
    source: r.source,
    txCode: r.tx_code,
    amountKes: r.amount_kes,
    payerPhone: r.payer_phone,
    payerName: r.payer_name,
    accountRef: r.account_ref,
    receivedAt: r.received_at,
    status: r.status,
    duplicateOfId: r.duplicate_of,
    duplicateOfCode: r.duplicate_code,
    note: r.note,
    allocatedKes: r.allocated_kes,
    refundedKes: r.refunded_kes,
    unallocatedKes: r.amount_kes - r.allocated_kes - r.refunded_kes,
    resolvedByName: r.resolved_by_name,
    resolvedAt: r.resolved_at,
    alreadyPaidOrderNumber: null,
    match: null,
  };
}

function enrichMatch(payment: PaymentDto, orders: OpenOrder[], names: Map<number, OpenOrder>) {
  const result = matchPayment(
    {
      amountKes: payment.unallocatedKes > 0 ? payment.unallocatedKes : payment.amountKes,
      payerPhone: payment.payerPhone,
      payerName: payment.payerName,
      accountRef: payment.accountRef,
      receivedAt: payment.receivedAt,
    },
    orders,
  );
  const dto = (c: NonNullable<MatchResult['best']>): CandidateDto => {
    const o = names.get(c.orderId) as OpenOrder;
    return {
      ...c,
      number: orderNumber(c.orderId),
      customerName: o.customerName,
      totalKes: o.totalKes,
      balanceKes: o.balanceKes,
      createdAt: o.createdAt,
    };
  };
  return {
    kind: result.kind,
    candidates: result.candidates.map(dto),
    best: result.best ? dto(result.best) : null,
  };
}

export type Bucket = 'inbox' | 'excess' | 'history';

export function listPayments(ctx: Pick<Ctx, 'db'>, bucket: Bucket, limit = 100, offset = 0) {
  const where =
    bucket === 'inbox'
      ? "p.status = 'pending'"
      : bucket === 'excess'
        ? "p.status = 'confirmed' AND p.amount_kes - (SELECT COALESCE(SUM(a.amount_kes),0) FROM payment_allocations a WHERE a.payment_id = p.id) > 0"
        : '1 = 1';
  const rows = all<PaymentRow>(
    ctx.db,
    `SELECT * FROM (${PAYMENT_SELECT}) p WHERE ${where} ORDER BY p.received_at DESC, p.id DESC LIMIT ? OFFSET ?`,
    limit,
    offset,
  );
  const dtos = rows.map(toDto);
  if (bucket !== 'history') {
    const openRows = openOrdersWithBalance(ctx.db);
    const open: OpenOrder[] = openRows.map((o) => ({
      id: o.id,
      totalKes: o.total_kes,
      balanceKes: o.total_kes - o.paid_kes,
      paidKes: o.paid_kes,
      customerName: o.customer_name,
      customerPhone: o.customer_phone,
      createdAt: o.created_at,
    }));
    const byId = new Map(open.map((o) => [o.id, o]));
    for (const d of dtos) {
      d.match = enrichMatch(d, open, byId);
      const refId = orderIdFromReference(d.accountRef);
      if (refId !== null && !byId.has(refId)) {
        const o = get<{ id: number; status: string }>(
          ctx.db,
          'SELECT id, status FROM orders WHERE id = ?',
          refId,
        );
        if (o && o.status !== 'cancelled') d.alreadyPaidOrderNumber = orderNumber(o.id);
      }
    }
  }
  return dtos;
}

export function getPayment(ctx: Pick<Ctx, 'db'>, id: number): PaymentDto {
  const row = get<PaymentRow>(ctx.db, `SELECT * FROM (${PAYMENT_SELECT}) p WHERE p.id = ?`, id);
  if (!row) throw notFound('Payment');
  return toDto(row);
}

export interface IngestResult {
  created: number[];
  duplicates: string[];
}

/** Insert parsed M-Pesa payments as `pending`. A transaction code that already exists is skipped, so re-importing is safe. */
export function ingestPayments(
  ctx: Ctx,
  parsed: ParsedPayment[],
  source: 'sms' | 'csv',
): IngestResult {
  return tx(ctx.db, () => {
    const created: number[] = [];
    const duplicates: string[] = [];
    for (const p of parsed) {
      if (get(ctx.db, 'SELECT 1 FROM payments WHERE tx_code = ?', p.txCode)) {
        duplicates.push(p.txCode);
        continue;
      }
      const receivedAt = p.receivedAt ?? ctx.now();
      // Same payer, same amount, within 30 minutes, different code: the customer probably paid twice.
      const twin = p.payerPhone
        ? get<{ id: number }>(
            ctx.db,
            `SELECT id FROM payments WHERE payer_phone = ? AND amount_kes = ? AND status <> 'dismissed'
               AND ABS(received_at - ?) <= ? ORDER BY received_at LIMIT 1`,
            p.payerPhone,
            p.amountKes,
            receivedAt,
            DUPLICATE_WINDOW_MS,
          )
        : undefined;
      const res = run(
        ctx.db,
        `INSERT INTO payments (method, source, tx_code, amount_kes, payer_phone, payer_name, account_ref,
                               received_at, raw, status, duplicate_of, created_by, created_at)
         VALUES ('mpesa', ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
        source,
        p.txCode,
        p.amountKes,
        p.payerPhone,
        p.payerName,
        p.accountRef,
        receivedAt,
        p.raw,
        twin?.id ?? null,
        ctx.actor.id,
        ctx.now(),
      );
      const id = Number(res.lastInsertRowid);
      created.push(id);
      audit(ctx, 'payment', id, 'payment.received', {
        source,
        txCode: p.txCode,
        amountKes: p.amountKes,
        possibleDuplicateOf: twin?.id ?? null,
      });
    }
    return { created, duplicates };
  });
}

export interface ConfirmResult {
  paymentId: number;
  orderId: number;
  allocatedKes: number;
  excessKes: number;
  orderStatus: string;
  balanceKes: number;
}

/**
 * A human decision. Allocates as much of the payment as the order still owes and no more; the rest
 * stays visible as excess. A payment flagged as a likely duplicate needs explicit acknowledgement.
 */
export function confirmPayment(
  ctx: Ctx,
  paymentId: number,
  orderId: number,
  opts: { amountKes?: number; acknowledgeDuplicate?: boolean } = {},
): ConfirmResult {
  return tx(ctx.db, () => {
    const p = getPayment(ctx, paymentId);
    if (p.status === 'dismissed') throw conflict('payment_dismissed', 'This payment was dismissed');
    if (p.unallocatedKes <= 0)
      throw conflict('nothing_to_allocate', 'This payment is already fully allocated');
    if (p.status === 'pending' && p.duplicateOfId && !opts.acknowledgeDuplicate) {
      throw conflict(
        'duplicate_unacknowledged',
        `Looks like a second payment of KES ${p.amountKes} from the same payer (see ${p.duplicateOfCode}). Confirm only if it is genuinely separate.`,
        { duplicateOfId: p.duplicateOfId },
      );
    }
    const order = getOrderRow(ctx.db, orderId);
    if (order.status === 'cancelled') throw conflict('order_cancelled', 'That order is cancelled');
    const balance = order.total_kes - order.paid_kes;
    if (balance <= 0)
      throw conflict('order_already_paid', `${orderNumber(orderId)} is already fully paid`);
    const requested = opts.amountKes ?? p.unallocatedKes;
    if (requested > p.unallocatedKes)
      throw badRequest('Amount exceeds what is left of this payment');
    const amount = Math.min(requested, balance);

    run(
      ctx.db,
      `INSERT INTO payment_allocations (payment_id, kind, order_id, amount_kes, staff_id, created_at)
       VALUES (?, 'order', ?, ?, ?, ?)`,
      paymentId,
      orderId,
      amount,
      ctx.actor.id,
      ctx.now(),
    );
    if (p.status === 'pending') {
      run(
        ctx.db,
        "UPDATE payments SET status = 'confirmed', resolved_by = ?, resolved_at = ? WHERE id = ?",
        ctx.actor.id,
        ctx.now(),
        paymentId,
      );
    }
    audit(ctx, 'payment', paymentId, 'payment.confirmed', { orderId, amountKes: amount });
    audit(ctx, 'order', orderId, 'order.payment_applied', {
      paymentId,
      txCode: p.txCode,
      method: p.method,
      amountKes: amount,
    });
    markPaidIfCovered(ctx, orderId);
    const after = getOrderRow(ctx.db, orderId);
    return {
      paymentId,
      orderId,
      allocatedKes: amount,
      excessKes: p.unallocatedKes - amount,
      orderStatus: after.status,
      balanceKes: Math.max(0, after.total_kes - after.paid_kes),
    };
  });
}

export function dismissPayment(ctx: Ctx, paymentId: number, reason: string) {
  const why = reason.trim();
  if (why.length < 3) throw badRequest('Say why this payment is being dismissed');
  return tx(ctx.db, () => {
    const p = getPayment(ctx, paymentId);
    if (p.status !== 'pending')
      throw conflict('not_pending', 'Only payments waiting in the inbox can be dismissed');
    run(
      ctx.db,
      "UPDATE payments SET status = 'dismissed', note = ?, resolved_by = ?, resolved_at = ? WHERE id = ?",
      why,
      ctx.actor.id,
      ctx.now(),
      paymentId,
    );
    audit(ctx, 'payment', paymentId, 'payment.dismissed', { reason: why });
  });
}

/** Record that the unallocated rest of a payment went back to the payer. Excluded from takings. */
export function refundExcess(ctx: Ctx, paymentId: number, note: string) {
  const why = note.trim();
  if (why.length < 3)
    throw badRequest('Say how the refund was made (for example the M-Pesa reversal code)');
  return tx(ctx.db, () => {
    const p = getPayment(ctx, paymentId);
    if (p.status !== 'confirmed' || p.unallocatedKes <= 0) {
      throw conflict('nothing_to_refund', 'There is no excess on this payment');
    }
    run(
      ctx.db,
      `INSERT INTO payment_allocations (payment_id, kind, order_id, amount_kes, reason, staff_id, created_at)
       VALUES (?, 'refund', NULL, ?, ?, ?, ?)`,
      paymentId,
      p.unallocatedKes,
      why,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'payment', paymentId, 'payment.refunded', {
      amountKes: p.unallocatedKes,
      note: why,
    });
    return { refundedKes: p.unallocatedKes };
  });
}

/**
 * Cashier records money taken at the counter or an M-Pesa code read off a phone.
 * If that code is already sitting in the inbox, the inbox payment is used rather than a second row.
 */
export function recordPayment(
  ctx: Ctx,
  orderId: number,
  input: { method: PaymentMethod; amountKes?: number; txCode?: string },
): ConfirmResult {
  return tx(ctx.db, () => {
    const order = getOrderRow(ctx.db, orderId);
    if (order.status === 'cancelled') throw conflict('order_cancelled', 'That order is cancelled');
    const balance = order.total_kes - order.paid_kes;
    if (balance <= 0)
      throw conflict('order_already_paid', `${orderNumber(orderId)} is already fully paid`);
    if (input.method === 'mpesa') {
      const code = input.txCode?.trim().toUpperCase();
      if (!code || !/^[A-Z0-9]{10}$/.test(code))
        throw badRequest('Enter the 10-character M-Pesa code');
      const existing = get<{ id: number }>(
        ctx.db,
        'SELECT id FROM payments WHERE tx_code = ?',
        code,
      );
      if (existing)
        return confirmPayment(ctx, existing.id, orderId, { acknowledgeDuplicate: true });
      const amount = input.amountKes ?? balance;
      const res = run(
        ctx.db,
        `INSERT INTO payments (method, source, tx_code, amount_kes, received_at, status, created_by, created_at, resolved_by, resolved_at)
         VALUES ('mpesa', 'manual', ?, ?, ?, 'pending', ?, ?, NULL, NULL)`,
        code,
        amount,
        ctx.now(),
        ctx.actor.id,
        ctx.now(),
      );
      const id = Number(res.lastInsertRowid);
      audit(ctx, 'payment', id, 'payment.received', {
        source: 'manual',
        txCode: code,
        amountKes: amount,
      });
      return confirmPayment(ctx, id, orderId);
    }
    const amount = input.amountKes ?? balance;
    if (!Number.isInteger(amount) || amount <= 0)
      throw badRequest('Amount must be a positive whole number of shillings');
    if (amount > balance)
      throw badRequest(
        `Cash received exceeds the KES ${balance} balance: give change and record only what is owed`,
      );
    const res = run(
      ctx.db,
      `INSERT INTO payments (method, source, amount_kes, received_at, status, created_by, created_at)
       VALUES ('cash', 'manual', ?, ?, 'pending', ?, ?)`,
      amount,
      ctx.now(),
      ctx.actor.id,
      ctx.now(),
    );
    const id = Number(res.lastInsertRowid);
    audit(ctx, 'payment', id, 'payment.received', {
      source: 'manual',
      method: 'cash',
      amountKes: amount,
    });
    return confirmPayment(ctx, id, orderId);
  });
}
