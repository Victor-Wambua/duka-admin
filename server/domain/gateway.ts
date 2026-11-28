/**
 * The shop's side of the payments gateway: ask for a payment, record one that succeeded, triage
 * what the gateway's feed shows, and read the end-of-day reconciliation.
 *
 * Recording goes through `confirmPayment`, the same function a person triggers from the inbox, so
 * stock, balance, order status, audit trail and takings change exactly as for any other confirmed
 * payment. It is idempotent by the gateway payment id (a unique column), so a reload, a double
 * click or two pollers cannot record the same payment twice.
 */
import {
  INFORMATIONAL_EXCEPTIONS,
  exceptionAdvice,
  gatewayReference,
  orderIdFromGatewayReference,
} from '../../shared/gateway.js';
import type {
  GatewayPayment,
  GatewayReconciliationException,
  GatewayReconciliationView,
  GatewayRecordResult,
  GatewayRequestDto,
  GatewayStatusDto,
  GatewayTriageItem,
} from '../../shared/gateway.js';
import { triageGatewayPayment } from '../../shared/gatewayMatch.js';
import type { ShopOrder } from '../../shared/gatewayMatch.js';
import { formatKes, normalisePhone, orderNumber } from '../../shared/money.js';
import { all, get, run, tx } from '../db/connection.js';
import { GatewayError } from '../gateway/client.js';
import type { Gateway } from '../gateway/client.js';
import { HttpError, badRequest, conflict, notFound } from '../lib/errors.js';
import { dayBounds, isDay } from '../lib/time.js';
import { audit } from './audit.js';
import type { Ctx } from './context.js';
import { getOrderRow, ORDER_SELECT } from './orderCore.js';
import { confirmPayment, getPayment } from './payments.js';

/** Turn a gateway failure into an error the web app can show. Nothing about it is hidden or softened. */
export function toHttpError(e: unknown): unknown {
  if (!(e instanceof GatewayError)) return e;
  if (e.status === 0) return new HttpError(502, e.code, e.message);
  if (e.status === 429)
    return new HttpError(
      429,
      'gateway_rate_limited',
      `The gateway is rate limiting this demo${e.retryAfterSeconds ? `. Try again in ${e.retryAfterSeconds} seconds` : ''}.`,
      { retryAfterSeconds: e.retryAfterSeconds ?? null },
    );
  if (e.status === 409) return conflict(e.code, e.message);
  if (e.status === 404) return notFound('Gateway payment');
  if (e.status === 400 || e.status === 422)
    return badRequest(e.message, e.field ? [{ path: e.field, message: e.message }] : undefined);
  return new HttpError(502, 'gateway_error', e.message);
}

function need(gw: Gateway | null): Gateway {
  if (!gw)
    throw new HttpError(
      503,
      'gateway_not_configured',
      'No payments gateway is configured for this shop.',
    );
  return gw;
}

export async function viaGateway<T>(
  gw: Gateway | null,
  fn: (g: Gateway) => Promise<T>,
): Promise<T> {
  const g = need(gw);
  try {
    return await fn(g);
  } catch (e) {
    throw toHttpError(e);
  }
}

// ---------------------------------------------------------------------------------------------

export async function gatewayStatus(
  gw: Gateway | null,
  opts: { demoMode: boolean },
): Promise<GatewayStatusDto> {
  if (!gw)
    return {
      configured: false,
      reachable: false,
      mode: null,
      movesRealMoney: null,
      scenarios: null,
      maxAmountKes: null,
      publishableKey: false,
      gatewayHost: '',
    };
  const host = (() => {
    try {
      return new URL(gw.settings.baseUrl).host;
    } catch {
      return gw.settings.baseUrl;
    }
  })();
  const base = {
    configured: true,
    publishableKey: gw.settings.publishableKey,
    gatewayHost: host,
  };
  try {
    const c = await gw.config();
    return {
      ...base,
      reachable: true,
      mode: c.mode,
      movesRealMoney: c.moves_real_money,
      // Scenario choice exists only in the mock gateway, and the app offers it only in the demo.
      scenarios: opts.demoMode && c.mode === 'mock' ? c.scenarios : null,
      maxAmountKes: gw.settings.publishableKey ? c.limits.publishable_key_max_amount : null,
    };
  } catch {
    return {
      ...base,
      reachable: false,
      mode: null,
      movesRealMoney: null,
      scenarios: null,
      maxAmountKes: null,
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Requesting a payment for an order

interface RequestRow {
  gateway_id: string;
  order_id: number;
  amount_kes: number;
  phone_masked: string | null;
  scenario: string | null;
  created_at: number;
  staff_name: string | null;
  payment_id: number | null;
}

const REQUEST_SELECT = `
  SELECT r.gateway_id, r.order_id, r.amount_kes, r.phone_masked, r.scenario, r.created_at,
         s.name AS staff_name,
         (SELECT p.id FROM payments p WHERE p.gateway_id = r.gateway_id AND p.status = 'confirmed') AS payment_id
    FROM gateway_requests r LEFT JOIN staff s ON s.id = r.staff_id`;

const toRequestDto = (r: RequestRow, payment: GatewayPayment | null): GatewayRequestDto => ({
  gatewayId: r.gateway_id,
  orderId: r.order_id,
  orderNumber: orderNumber(r.order_id),
  amountKes: r.amount_kes,
  phoneMasked: r.phone_masked,
  scenario: r.scenario,
  requestedByName: r.staff_name,
  createdAt: r.created_at,
  payment,
  recordedPaymentId: r.payment_id,
});

export interface RequestInput {
  orderId: number;
  amountKes?: number | undefined;
  phone: string;
  scenario?: string | undefined;
  idempotencyKey: string;
}

export async function requestGatewayPayment(
  ctx: Ctx,
  gw: Gateway | null,
  input: RequestInput,
): Promise<GatewayRequestDto> {
  const order = getOrderRow(ctx.db, input.orderId);
  if (order.status === 'cancelled') throw conflict('order_cancelled', 'That order is cancelled');
  const balance = order.total_kes - order.paid_kes;
  if (balance <= 0)
    throw conflict('order_already_paid', `${orderNumber(order.id)} is already fully paid`);
  const amount = input.amountKes ?? balance;
  if (!Number.isInteger(amount) || amount <= 0)
    throw badRequest('Amount must be a positive whole number of shillings');
  if (amount > balance)
    throw badRequest(
      `The balance is ${formatKes(balance)}. Ask for that or less; a larger request would create an overpayment.`,
    );
  const phone = normalisePhone(input.phone);
  if (!phone) throw badRequest('Enter a Kenyan mobile number, like 0712 345 678');
  if (!/^[\x21-\x7e]{8,128}$/.test(input.idempotencyKey))
    throw badRequest('The idempotency key must be 8 to 128 printable characters');

  const { payment } = await viaGateway(gw, (g) =>
    g.createPayment(
      {
        amount,
        phone,
        reference: gatewayReference(order.id),
        description: `Order ${orderNumber(order.id)}`,
        ...(input.scenario ? { scenario: input.scenario } : {}),
      },
      input.idempotencyKey,
    ),
  );

  // A retry with the same key returns the same payment from the gateway; the shop notes it once.
  tx(ctx.db, () => {
    if (get(ctx.db, 'SELECT 1 FROM gateway_requests WHERE gateway_id = ?', payment.id)) return;
    run(
      ctx.db,
      `INSERT INTO gateway_requests (gateway_id, order_id, idempotency_key, amount_kes, phone_masked, scenario, staff_id, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      payment.id,
      order.id,
      input.idempotencyKey,
      payment.amount,
      payment.phone_masked,
      input.scenario ?? null,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'order', order.id, 'order.gateway_requested', {
      gatewayId: payment.id,
      amountKes: payment.amount,
      phoneMasked: payment.phone_masked,
      scenario: input.scenario ?? null,
    });
  });
  return toRequestDto(requestRow(ctx, payment.id), payment);
}

/** This order's gateway requests, newest first, with the live state of each (null when the gateway cannot be reached). */
export async function listGatewayRequests(
  ctx: Pick<Ctx, 'db'>,
  gw: Gateway | null,
  orderId: number,
): Promise<{ requests: GatewayRequestDto[]; reachable: boolean }> {
  const rows = all<RequestRow>(
    ctx.db,
    `${REQUEST_SELECT} WHERE r.order_id = ? ORDER BY r.created_at DESC, r.gateway_id DESC LIMIT 20`,
    orderId,
  );
  if (!gw || rows.length === 0)
    return { requests: rows.map((r) => toRequestDto(r, null)), reachable: !!gw };
  let reachable = true;
  const live = await Promise.all(
    rows.map(async (r) => {
      try {
        return await gw.getPayment(r.gateway_id);
      } catch {
        reachable = false;
        return null;
      }
    }),
  );
  return { requests: rows.map((r, i) => toRequestDto(r, live[i] ?? null)), reachable };
}

/** Only payments this shop asked for can be polled or nudged from an order. */
function requestRow(ctx: Pick<Ctx, 'db'>, gatewayId: string): RequestRow {
  const row = get<RequestRow>(ctx.db, `${REQUEST_SELECT} WHERE r.gateway_id = ?`, gatewayId);
  if (!row) throw notFound('Gateway request');
  return row;
}

export async function pollGatewayRequest(
  ctx: Pick<Ctx, 'db'>,
  gw: Gateway | null,
  gatewayId: string,
  opts: { refresh?: boolean } = {},
): Promise<GatewayRequestDto> {
  requestRow(ctx, gatewayId);
  const payment = await viaGateway(gw, (g) =>
    opts.refresh ? g.refreshPayment(gatewayId) : g.getPayment(gatewayId),
  );
  return toRequestDto(requestRow(ctx, gatewayId), payment);
}

// ---------------------------------------------------------------------------------------------
// Recording a payment that succeeded

interface GatewayRow {
  id: number;
  status: 'pending' | 'confirmed' | 'dismissed';
}

const rowFor = (ctx: Pick<Ctx, 'db'>, gatewayId: string) =>
  get<GatewayRow>(ctx.db, 'SELECT id, status FROM payments WHERE gateway_id = ?', gatewayId);

/**
 * The same M-Pesa receipt may already be in the shop, pasted from an SMS or typed in by hand. That is
 * the same money, so the gateway payment joins that row instead of creating a second one.
 */
function adoptByReceipt(ctx: Pick<Ctx, 'db'>, p: GatewayPayment): GatewayRow | undefined {
  if (!p.mpesa_receipt) return undefined;
  const row = get<GatewayRow & { gateway_id: string | null }>(
    ctx.db,
    'SELECT id, status, gateway_id FROM payments WHERE tx_code = ?',
    p.mpesa_receipt,
  );
  if (!row || row.gateway_id) return undefined;
  run(ctx.db, 'UPDATE payments SET gateway_id = ? WHERE id = ?', p.id, row.id);
  return row;
}

function resultFor(ctx: Ctx, paymentId: number, alreadyRecorded: boolean): GatewayRecordResult {
  const p = getPayment(ctx, paymentId);
  const alloc = get<{ order_id: number }>(
    ctx.db,
    "SELECT order_id FROM payment_allocations WHERE payment_id = ? AND kind = 'order' ORDER BY id LIMIT 1",
    paymentId,
  );
  const order = alloc ? getOrderRow(ctx.db, alloc.order_id) : null;
  return {
    paymentId,
    orderId: order?.id ?? null,
    alreadyRecorded,
    allocatedKes: p.allocatedKes,
    excessKes: p.unallocatedKes,
    orderStatus: order?.status ?? null,
    balanceKes: order ? Math.max(0, order.total_kes - order.paid_kes) : null,
  };
}

/**
 * Record a succeeded gateway payment against an order (`orderId`), or just file it in the Payments
 * inbox (no `orderId`). The gateway is asked for the payment itself, so the amount, receipt and
 * reference come from it and never from the caller. The reference must name the order exactly.
 */
export async function recordGatewayPayment(
  ctx: Ctx,
  gw: Gateway | null,
  gatewayId: string,
  opts: { orderId?: number } = {},
): Promise<GatewayRecordResult> {
  // Already done? Answer from our own books without bothering the gateway.
  const done = rowFor(ctx, gatewayId);
  if (done?.status === 'dismissed')
    throw conflict('payment_dismissed', 'This gateway payment was dismissed in this shop');
  if (done?.status === 'confirmed') return resultFor(ctx, done.id, true);
  if (done && opts.orderId === undefined) return resultFor(ctx, done.id, true);

  const p = await viaGateway(gw, (g) => g.getPayment(gatewayId));
  if (p.status !== 'succeeded')
    throw conflict(
      'gateway_not_succeeded',
      `The gateway says this payment is ${p.status.replace('_', ' ')}, so it cannot be recorded.`,
    );
  if (!p.mpesa_receipt)
    throw conflict(
      'gateway_no_receipt',
      'The gateway has not given an M-Pesa receipt for this payment yet',
    );
  if (p.flags.includes('unverified_success'))
    throw conflict(
      'gateway_unverified',
      'The gateway could not verify this success, so it is not recorded automatically',
    );
  if (opts.orderId !== undefined && gatewayReference(opts.orderId) !== p.reference)
    throw conflict(
      'reference_mismatch',
      `This payment's reference is ${p.reference}, which does not name ${orderNumber(opts.orderId)}.`,
    );

  // Insert the payment (once), then apply it. The insert is kept even if applying fails, so money
  // that arrived is never lost: it waits in the inbox.
  const paymentId = tx(ctx.db, () => {
    const existing = rowFor(ctx, p.id) ?? adoptByReceipt(ctx, p);
    if (existing) return existing.id;
    const at = Date.parse(p.created_at);
    const res = run(
      ctx.db,
      `INSERT INTO payments (method, source, tx_code, amount_kes, account_ref, received_at, raw, status, created_by, created_at, gateway_id)
       VALUES ('mpesa', 'manual', ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      p.mpesa_receipt as string,
      p.amount,
      p.reference,
      Number.isFinite(at) ? at : ctx.now(),
      JSON.stringify({ gateway: p }),
      ctx.actor.id,
      ctx.now(),
      p.id,
    );
    const id = Number(res.lastInsertRowid);
    audit(ctx, 'payment', id, 'payment.received', {
      source: 'gateway',
      gatewayId: p.id,
      txCode: p.mpesa_receipt,
      amountKes: p.amount,
      reference: p.reference,
    });
    return id;
  });

  if (opts.orderId === undefined) return resultFor(ctx, paymentId, false);
  // Another caller may have applied it while we were waiting on the gateway.
  if (rowFor(ctx, p.id)?.status === 'confirmed') return resultFor(ctx, paymentId, true);
  try {
    confirmPayment(ctx, paymentId, opts.orderId, { acknowledgeDuplicate: true });
  } catch (e) {
    if (e instanceof HttpError)
      throw new HttpError(
        e.status,
        e.code,
        `${e.message}. The money is kept in the Payments inbox.`,
        e.details,
      );
    throw e;
  }
  return resultFor(ctx, paymentId, false);
}

/** Say that a gateway payment is not for this shop (or has been dealt with by hand). It stays on record, out of takings. */
export async function dismissGatewayPayment(
  ctx: Ctx,
  gw: Gateway | null,
  gatewayId: string,
  reason: string,
): Promise<{ paymentId: number }> {
  const why = reason.trim();
  if (why.length < 3) throw badRequest('Say why this payment is being dismissed');
  const done = rowFor(ctx, gatewayId);
  if (done?.status === 'dismissed') return { paymentId: done.id };
  if (done?.status === 'confirmed')
    throw conflict('already_recorded', 'This gateway payment is already recorded against an order');
  const p = await viaGateway(gw, (g) => g.getPayment(gatewayId));
  const paymentId = tx(ctx.db, () => {
    const existing = rowFor(ctx, p.id) ?? adoptByReceipt(ctx, p);
    if (existing) {
      if (existing.status === 'confirmed')
        throw conflict(
          'already_recorded',
          'This gateway payment is already recorded against an order',
        );
      if (existing.status === 'dismissed') return existing.id;
      run(
        ctx.db,
        "UPDATE payments SET status = 'dismissed', note = ?, resolved_by = ?, resolved_at = ? WHERE id = ?",
        why,
        ctx.actor.id,
        ctx.now(),
        existing.id,
      );
      audit(ctx, 'payment', existing.id, 'payment.dismissed', { reason: why });
      return existing.id;
    }
    const at = Date.parse(p.created_at);
    const res = run(
      ctx.db,
      `INSERT INTO payments (method, source, tx_code, amount_kes, account_ref, received_at, raw, status, note,
                             created_by, created_at, resolved_by, resolved_at, gateway_id)
       VALUES ('mpesa', 'manual', ?, ?, ?, ?, ?, 'dismissed', ?, ?, ?, ?, ?, ?)`,
      p.mpesa_receipt ?? null,
      p.amount,
      p.reference,
      Number.isFinite(at) ? at : ctx.now(),
      JSON.stringify({ gateway: p }),
      why,
      ctx.actor.id,
      ctx.now(),
      ctx.actor.id,
      ctx.now(),
      p.id,
    );
    const id = Number(res.lastInsertRowid);
    audit(ctx, 'payment', id, 'payment.received', {
      source: 'gateway',
      gatewayId: p.id,
      amountKes: p.amount,
      reference: p.reference,
    });
    audit(ctx, 'payment', id, 'payment.dismissed', { reason: why });
    return id;
  });
  return { paymentId };
}

// ---------------------------------------------------------------------------------------------
// Triage of what the feed shows

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(',');

export function triageGatewayPayments(
  ctx: Pick<Ctx, 'db'>,
  payments: GatewayPayment[],
): GatewayTriageItem[] {
  if (payments.length === 0) return [];
  const ids = payments.map((p) => p.id);
  const orderIds = [
    ...new Set(
      payments
        .map((p) => orderIdFromGatewayReference(p.reference))
        .filter((n): n is number => n !== null),
    ),
  ];
  const orders = new Map<number, ShopOrder>();
  for (let i = 0; i < orderIds.length; i += 200) {
    const chunk = orderIds.slice(i, i + 200);
    const rows = all<{
      id: number;
      status: string;
      total_kes: number;
      paid_kes: number;
      customer_name: string;
    }>(
      ctx.db,
      `SELECT * FROM (${ORDER_SELECT}) WHERE id IN (${placeholders(chunk.length)})`,
      ...chunk,
    );
    for (const r of rows)
      orders.set(r.id, {
        id: r.id,
        status: r.status,
        totalKes: r.total_kes,
        balanceKes: r.status === 'cancelled' ? 0 : Math.max(0, r.total_kes - r.paid_kes),
        customerName: r.customer_name,
      });
  }

  const recorded = new Map<string, number>();
  const inbox = new Map<string, number>();
  const dismissed = new Set<string>();
  const requested = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const marks = placeholders(chunk.length);
    for (const r of all<{ gateway_id: string; id: number; status: string }>(
      ctx.db,
      `SELECT gateway_id, id, status FROM payments WHERE gateway_id IN (${marks})`,
      ...chunk,
    )) {
      if (r.status === 'confirmed') recorded.set(r.gateway_id, r.id);
      else if (r.status === 'dismissed') dismissed.add(r.gateway_id);
      else inbox.set(r.gateway_id, r.id);
    }
    for (const r of all<{ gateway_id: string }>(
      ctx.db,
      `SELECT gateway_id FROM gateway_requests WHERE gateway_id IN (${marks})`,
      ...chunk,
    ))
      requested.add(r.gateway_id);
  }
  return payments.map((p) =>
    triageGatewayPayment(p, {
      order: (id) => orders.get(id),
      recorded,
      inbox,
      dismissed,
      requestedHere: requested,
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// End of day

export async function gatewayReconciliation(
  ctx: Pick<Ctx, 'db' | 'tzOffsetMinutes'>,
  gw: Gateway | null,
  day: string,
): Promise<GatewayReconciliationView> {
  if (!isDay(day)) throw badRequest('day must be YYYY-MM-DD');
  const rec = await viaGateway(gw, (g) => g.reconciliation(day));
  const ids = rec.exceptions.map((e) => e.payment_id).filter((x): x is string => !!x);
  const handled = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    for (const r of all<{ gateway_id: string }>(
      ctx.db,
      `SELECT gateway_id FROM payments WHERE gateway_id IN (${placeholders(chunk.length)}) AND status IN ('confirmed','dismissed')`,
      ...chunk,
    ))
      handled.add(r.gateway_id);
  }
  const exceptions: GatewayReconciliationException[] = rec.exceptions.map((e) => {
    const info = INFORMATIONAL_EXCEPTIONS.includes(e.type);
    const orderId = e.reference ? orderIdFromGatewayReference(e.reference) : null;
    const order =
      orderId === null ? undefined : get(ctx.db, 'SELECT id FROM orders WHERE id = ?', orderId);
    const advice = exceptionAdvice([e.type]);
    return {
      ...e,
      needsAction: !info,
      resolved: info || (!!e.payment_id && handled.has(e.payment_id)),
      forThisShop: !!order,
      orderNumber: order && orderId !== null ? orderNumber(orderId) : null,
      why: info
        ? 'The gateway received the same success message more than once and ignored the repeats. Nothing to do.'
        : advice.why,
      nextSteps: info ? [] : advice.steps,
    };
  });
  const ledger = rec.ledger;
  if (
    !ledger.balanced ||
    ledger.succeeded_without_posting.length > 0 ||
    ledger.postings_without_success.length > 0
  ) {
    const advice = exceptionAdvice(['ledger_unbalanced']);
    exceptions.push({
      type: 'ledger_unbalanced',
      needsAction: true,
      resolved: false,
      forThisShop: false,
      orderNumber: null,
      why: advice.why,
      nextSteps: advice.steps,
    });
  }
  const [start, end] = dayBounds(day, ctx.tzOffsetMinutes);
  const here = get<{ n: number; kes: number }>(
    ctx.db,
    `SELECT COUNT(*) AS n, COALESCE(SUM(amount_kes), 0) AS kes FROM payments
      WHERE gateway_id IS NOT NULL AND status = 'confirmed' AND received_at >= ? AND received_at < ?`,
    start,
    end,
  );
  return {
    day,
    reconciliation: rec,
    exceptions,
    unresolvedExceptions: exceptions.filter((e) => e.needsAction && !e.resolved).length,
    recordedHere: { count: here?.n ?? 0, amountKes: here?.kes ?? 0 },
  };
}
