import { orderNumber } from '../../shared/money.js';
import { all, get, run, tx } from '../db/connection.js';
import { badRequest, conflict } from '../lib/errors.js';
import type { CsvCell } from '../lib/csv.js';
import { toCsv } from '../lib/csv.js';
import { addDays, dayBounds, dayKey, isDay, sqlDay } from '../lib/time.js';
import { audit } from './audit.js';
import { computeClose } from './close.js';
import type { Ctx } from './context.js';

const NET = `p.amount_kes - COALESCE((SELECT SUM(a.amount_kes) FROM payment_allocations a WHERE a.payment_id = p.id AND a.kind = 'refund'), 0)`;

export interface DayFigures {
  day: string;
  orders: number;
  salesKes: number;
  cashKes: number;
  mpesaConfirmedKes: number;
  mpesaPendingKes: number;
  mpesaDismissedKes: number;
  pendingPayments: number;
}

export function dayFigures(ctx: Pick<Ctx, 'db' | 'tzOffsetMinutes'>, day: string): DayFigures {
  const [start, end] = dayBounds(day, ctx.tzOffsetMinutes);
  const pay = all<{ method: string; status: string; kes: number; n: number }>(
    ctx.db,
    `SELECT p.method, p.status, SUM(${NET}) AS kes, COUNT(*) AS n FROM payments p
      WHERE p.received_at >= ? AND p.received_at < ? GROUP BY p.method, p.status`,
    start,
    end,
  );
  const sum = (m: string, s: string) => pay.find((r) => r.method === m && r.status === s)?.kes ?? 0;
  const ord = get<{ n: number; kes: number }>(
    ctx.db,
    `SELECT COUNT(*) AS n, COALESCE(SUM(total_kes), 0) AS kes FROM orders
      WHERE created_at >= ? AND created_at < ? AND status <> 'cancelled'`,
    start,
    end,
  );
  return {
    day,
    orders: ord?.n ?? 0,
    salesKes: ord?.kes ?? 0,
    cashKes: sum('cash', 'confirmed'),
    mpesaConfirmedKes: sum('mpesa', 'confirmed'),
    mpesaPendingKes: sum('mpesa', 'pending'),
    mpesaDismissedKes: sum('mpesa', 'dismissed'),
    pendingPayments: pay.filter((r) => r.status === 'pending').reduce((s, r) => s + r.n, 0),
  };
}

export interface CloseRecord {
  day: string;
  openingFloatKes: number;
  expectedCashKes: number;
  countedCashKes: number;
  cashVarianceKes: number;
  expectedMpesaKes: number;
  countedMpesaKes: number;
  mpesaVarianceKes: number;
  pendingPayments: number;
  note: string | null;
  closedByName: string;
  closedAt: number;
}

interface CloseRow {
  day: string;
  opening_float_kes: number;
  expected_cash_kes: number;
  counted_cash_kes: number;
  cash_variance_kes: number;
  expected_mpesa_kes: number;
  counted_mpesa_kes: number;
  mpesa_variance_kes: number;
  pending_payments: number;
  note: string | null;
  closed_by_name: string;
  closed_at: number;
}

const toClose = (r: CloseRow): CloseRecord => ({
  day: r.day,
  openingFloatKes: r.opening_float_kes,
  expectedCashKes: r.expected_cash_kes,
  countedCashKes: r.counted_cash_kes,
  cashVarianceKes: r.cash_variance_kes,
  expectedMpesaKes: r.expected_mpesa_kes,
  countedMpesaKes: r.counted_mpesa_kes,
  mpesaVarianceKes: r.mpesa_variance_kes,
  pendingPayments: r.pending_payments,
  note: r.note,
  closedByName: r.closed_by_name,
  closedAt: r.closed_at,
});

const CLOSE_SELECT = `SELECT d.*, s.name AS closed_by_name FROM day_closes d JOIN staff s ON s.id = d.closed_by`;

export function getClose(
  ctx: Pick<Ctx, 'db' | 'tzOffsetMinutes'>,
  day: string,
  defaultFloatKes: number,
) {
  if (!isDay(day)) throw badRequest('day must be YYYY-MM-DD');
  const figures = dayFigures(ctx, day);
  const row = get<CloseRow>(ctx.db, `${CLOSE_SELECT} WHERE d.day = ?`, day);
  const close = row ? toClose(row) : null;
  // Money that moved after the close was recorded shows up as drift against the frozen snapshot.
  let drift: { cashKes: number; mpesaKes: number } | null = null;
  if (close) {
    const live = computeClose({
      openingFloatKes: close.openingFloatKes,
      cashTakingsKes: figures.cashKes,
      mpesaConfirmedKes: figures.mpesaConfirmedKes,
      mpesaPendingKes: figures.mpesaPendingKes,
      mpesaDismissedKes: figures.mpesaDismissedKes,
      countedCashKes: close.countedCashKes,
      countedMpesaKes: close.countedMpesaKes,
    });
    drift = {
      cashKes: live.expectedCashKes - close.expectedCashKes,
      mpesaKes: live.expectedMpesaKes - close.expectedMpesaKes,
    };
  }
  return { figures, close, drift, defaultFloatKes };
}

export function listCloses(ctx: Pick<Ctx, 'db'>, limit = 45): CloseRecord[] {
  return all<CloseRow>(ctx.db, `${CLOSE_SELECT} ORDER BY d.day DESC LIMIT ?`, limit).map(toClose);
}

export function closeDay(
  ctx: Ctx,
  day: string,
  input: {
    openingFloatKes: number;
    countedCashKes: number;
    countedMpesaKes: number;
    note?: string | undefined;
  },
) {
  if (!isDay(day)) throw badRequest('day must be YYYY-MM-DD');
  if (day > dayKey(ctx.now(), ctx.tzOffsetMinutes))
    throw badRequest('Cannot close a day that has not happened yet');
  return tx(ctx.db, () => {
    if (get(ctx.db, 'SELECT 1 FROM day_closes WHERE day = ?', day)) {
      throw conflict('already_closed', `${day} is already closed. Closes are final.`);
    }
    const f = dayFigures(ctx, day);
    const r = computeClose({
      openingFloatKes: input.openingFloatKes,
      cashTakingsKes: f.cashKes,
      mpesaConfirmedKes: f.mpesaConfirmedKes,
      mpesaPendingKes: f.mpesaPendingKes,
      mpesaDismissedKes: f.mpesaDismissedKes,
      countedCashKes: input.countedCashKes,
      countedMpesaKes: input.countedMpesaKes,
    });
    const varianceTotal = Math.abs(r.cashVarianceKes) + Math.abs(r.mpesaVarianceKes);
    if (varianceTotal > 0 && (input.note ?? '').trim().length < 3) {
      throw badRequest('There is a variance: add a note saying what you think happened');
    }
    run(
      ctx.db,
      `INSERT INTO day_closes (day, opening_float_kes, expected_cash_kes, counted_cash_kes, cash_variance_kes,
         expected_mpesa_kes, counted_mpesa_kes, mpesa_variance_kes, pending_payments, note, closed_by, closed_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      day,
      input.openingFloatKes,
      r.expectedCashKes,
      input.countedCashKes,
      r.cashVarianceKes,
      r.expectedMpesaKes,
      input.countedMpesaKes,
      r.mpesaVarianceKes,
      f.pendingPayments,
      input.note?.trim() || null,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'day_close', Number(day.replaceAll('-', '')), 'day.closed', {
      day,
      cashVarianceKes: r.cashVarianceKes,
      mpesaVarianceKes: r.mpesaVarianceKes,
      pendingPayments: f.pendingPayments,
    });
    return getClose(ctx, day, input.openingFloatKes);
  });
}

const local = (ms: number, off: number) =>
  new Date(ms + off * 60_000).toISOString().slice(0, 16).replace('T', ' ');

export type ExportKind = 'orders' | 'payments' | 'ledger' | 'sales';

export function exportCsv(
  ctx: Pick<Ctx, 'db' | 'tzOffsetMinutes'>,
  kind: ExportKind,
  fromDay: string,
  toDay: string,
) {
  if (!isDay(fromDay) || !isDay(toDay) || fromDay > toDay)
    throw badRequest('Choose a valid from/to date range');
  const off = ctx.tzOffsetMinutes;
  const [start] = dayBounds(fromDay, off);
  const [, end] = dayBounds(toDay, off);
  if (kind === 'orders') {
    const rows = all<{
      id: number;
      created_at: number;
      name: string;
      phone: string | null;
      channel: string;
      status: string;
      delivery_method: string;
      items: number;
      total_kes: number;
      paid: number;
    }>(
      ctx.db,
      `SELECT o.id, o.created_at, c.name, c.phone, o.channel, o.status, o.delivery_method, o.total_kes,
              (SELECT COALESCE(SUM(qty),0) FROM order_items i WHERE i.order_id = o.id) AS items,
              COALESCE((SELECT SUM(a.amount_kes) FROM payment_allocations a WHERE a.order_id = o.id AND a.kind='order'),0) AS paid
         FROM orders o JOIN customers c ON c.id = o.customer_id
        WHERE o.created_at >= ? AND o.created_at < ? ORDER BY o.id`,
      start,
      end,
    );
    return toCsv(
      [
        'order',
        'created',
        'customer',
        'phone',
        'channel',
        'status',
        'delivery',
        'items',
        'total_kes',
        'paid_kes',
      ],
      rows.map((r): CsvCell[] => [
        orderNumber(r.id),
        local(r.created_at, off),
        r.name,
        r.phone,
        r.channel,
        r.status,
        r.delivery_method,
        r.items,
        r.total_kes,
        r.paid,
      ]),
    );
  }
  if (kind === 'payments') {
    const rows = all<{
      id: number;
      received_at: number;
      method: string;
      tx_code: string | null;
      amount_kes: number;
      payer_name: string | null;
      payer_phone: string | null;
      account_ref: string | null;
      status: string;
      allocated: number;
      orders: string | null;
    }>(
      ctx.db,
      `SELECT p.id, p.received_at, p.method, p.tx_code, p.amount_kes, p.payer_name, p.payer_phone, p.account_ref, p.status,
              COALESCE((SELECT SUM(a.amount_kes) FROM payment_allocations a WHERE a.payment_id = p.id AND a.kind='order'),0) AS allocated,
              (SELECT group_concat(DISTINCT 'D-' || substr('0000' || a.order_id, -4, 4)) FROM payment_allocations a WHERE a.payment_id = p.id AND a.kind='order') AS orders
         FROM payments p WHERE p.received_at >= ? AND p.received_at < ? ORDER BY p.received_at`,
      start,
      end,
    );
    return toCsv(
      [
        'received',
        'method',
        'code',
        'amount_kes',
        'payer',
        'phone',
        'reference',
        'status',
        'applied_kes',
        'orders',
      ],
      rows.map((r): CsvCell[] => [
        local(r.received_at, off),
        r.method,
        r.tx_code,
        r.amount_kes,
        r.payer_name,
        r.payer_phone,
        r.account_ref,
        r.status,
        r.allocated,
        r.orders,
      ]),
    );
  }
  if (kind === 'ledger') {
    const rows = all<{
      created_at: number;
      sku: string;
      name: string;
      label: string;
      kind: string;
      qty_delta: number;
      reason: string | null;
      staff: string | null;
    }>(
      ctx.db,
      `SELECT l.created_at, v.sku, p.name, v.label, l.kind, l.qty_delta, l.reason, s.name AS staff
         FROM stock_ledger l JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
         LEFT JOIN staff s ON s.id = l.staff_id
        WHERE l.created_at >= ? AND l.created_at < ? ORDER BY l.id`,
      start,
      end,
    );
    return toCsv(
      ['time', 'sku', 'product', 'variant', 'kind', 'qty', 'reason', 'staff'],
      rows.map((r): CsvCell[] => [
        local(r.created_at, off),
        r.sku,
        r.name,
        r.label,
        r.kind,
        r.qty_delta,
        r.reason,
        r.staff,
      ]),
    );
  }
  const days: string[] = [];
  for (let d = fromDay; d <= toDay && days.length < 400; d = addDays(d, 1)) days.push(d);
  const orders = new Map(
    all<{ day: string; n: number; kes: number }>(
      ctx.db,
      `SELECT ${sqlDay('created_at', off)} AS day, COUNT(*) AS n, SUM(total_kes) AS kes FROM orders
        WHERE created_at >= ? AND created_at < ? AND status <> 'cancelled' GROUP BY day`,
      start,
      end,
    ).map((r) => [r.day, r]),
  );
  const pay = all<{ day: string; method: string; kes: number }>(
    ctx.db,
    `SELECT ${sqlDay('p.received_at', off)} AS day, p.method, SUM(${NET}) AS kes FROM payments p
      WHERE p.status = 'confirmed' AND p.received_at >= ? AND p.received_at < ? GROUP BY day, p.method`,
    start,
    end,
  );
  return toCsv(
    ['day', 'orders', 'sales_kes', 'cash_kes', 'mpesa_kes'],
    days.map((d): CsvCell[] => [
      d,
      orders.get(d)?.n ?? 0,
      orders.get(d)?.kes ?? 0,
      pay.find((p) => p.day === d && p.method === 'cash')?.kes ?? 0,
      pay.find((p) => p.day === d && p.method === 'mpesa')?.kes ?? 0,
    ]),
  );
}
