import { normalisePhone } from '../../shared/money.js';
import { all, get, run } from '../db/connection.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { audit } from './audit.js';
import type { Ctx } from './context.js';
import type { OrderSummary } from './orderCore.js';
import { toSummary, ORDER_SELECT } from './orderCore.js';
import type { OrderRow } from './orderCore.js';

export interface CustomerDto {
  id: number;
  name: string;
  phone: string | null;
  note: string | null;
  createdAt: number;
  orderCount: number;
  lifetimeValueKes: number;
  outstandingKes: number;
  creditKes: number;
  lastOrderAt: number | null;
}

const STATS_SQL = `
  SELECT c.id, c.name, c.phone, c.note, c.created_at,
         COUNT(o.id) AS order_count,
         COALESCE(SUM(o.total_kes), 0) AS ltv,
         COALESCE(SUM(MAX(o.total_kes - o.paid, 0)), 0) AS outstanding,
         MAX(o.created_at) AS last_order_at
    FROM customers c
    LEFT JOIN (
      SELECT o.*, COALESCE((SELECT SUM(a.amount_kes) FROM payment_allocations a
                             WHERE a.order_id = o.id AND a.kind = 'order'), 0) AS paid
        FROM orders o WHERE o.status <> 'cancelled'
    ) o ON o.customer_id = c.id`;

interface StatsRow {
  id: number;
  name: string;
  phone: string | null;
  note: string | null;
  created_at: number;
  order_count: number;
  ltv: number;
  outstanding: number;
  last_order_at: number | null;
}

function creditByCustomer(ctx: Pick<Ctx, 'db'>): Map<number, number> {
  // Excess on confirmed payments that were applied to one of the customer's orders.
  const rows = all<{ customer_id: number; excess: number }>(
    ctx.db,
    `SELECT x.customer_id, SUM(x.excess) AS excess FROM (
       SELECT p.id, (SELECT o.customer_id FROM payment_allocations a JOIN orders o ON o.id = a.order_id
                      WHERE a.payment_id = p.id AND a.kind = 'order' ORDER BY a.id LIMIT 1) AS customer_id,
              p.amount_kes - COALESCE((SELECT SUM(a.amount_kes) FROM payment_allocations a WHERE a.payment_id = p.id), 0) AS excess
         FROM payments p WHERE p.status = 'confirmed'
     ) x WHERE x.customer_id IS NOT NULL AND x.excess > 0 GROUP BY x.customer_id`,
  );
  return new Map(rows.map((r) => [r.customer_id, r.excess]));
}

function toDto(r: StatsRow, credit: Map<number, number>): CustomerDto {
  return {
    id: r.id,
    name: r.name,
    phone: r.phone,
    note: r.note,
    createdAt: r.created_at,
    orderCount: r.order_count,
    lifetimeValueKes: r.ltv,
    outstandingKes: r.outstanding,
    creditKes: credit.get(r.id) ?? 0,
    lastOrderAt: r.last_order_at,
  };
}

export function listCustomers(
  ctx: Pick<Ctx, 'db'>,
  q: string | undefined,
  limit: number,
  offset: number,
) {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (q?.trim()) {
    const digits = q.replace(/\D/g, '');
    where.push(digits.length >= 4 ? '(c.name LIKE ? OR c.phone LIKE ?)' : 'c.name LIKE ?');
    params.push(`%${q.trim()}%`);
    if (digits.length >= 4) params.push(`%${digits.replace(/^0/, '')}%`);
  }
  const rows = all<StatsRow>(
    ctx.db,
    `${STATS_SQL} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} GROUP BY c.id ORDER BY ltv DESC, c.name LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset,
  );
  const credit = creditByCustomer(ctx);
  const total =
    get<{ n: number }>(
      ctx.db,
      `SELECT COUNT(*) AS n FROM customers c ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`,
      ...params,
    )?.n ?? 0;
  return { items: rows.map((r) => toDto(r, credit)), total };
}

export function customerDetail(ctx: Pick<Ctx, 'db'>, id: number) {
  const row = get<StatsRow>(ctx.db, `${STATS_SQL} WHERE c.id = ? GROUP BY c.id`, id);
  if (!row) throw notFound('Customer');
  const orders = all<OrderRow>(
    ctx.db,
    `SELECT * FROM (${ORDER_SELECT}) WHERE customer_id = ? ORDER BY created_at DESC LIMIT 100`,
    id,
  );
  return {
    customer: toDto(row, creditByCustomer(ctx)),
    orders: orders.map<OrderSummary>(toSummary),
  };
}

export function createCustomer(
  ctx: Ctx,
  input: { name: string; phone?: string | undefined; note?: string | undefined },
) {
  const phone = input.phone ? normalisePhone(input.phone) : null;
  if (input.phone && !phone)
    throw badRequest('That phone number does not look right (try 0700 000 001)');
  if (phone && get(ctx.db, 'SELECT 1 FROM customers WHERE phone = ?', phone)) {
    throw conflict('duplicate_phone', 'A customer with that phone number already exists');
  }
  const res = run(
    ctx.db,
    'INSERT INTO customers (name, phone, note, created_at) VALUES (?,?,?,?)',
    input.name.trim(),
    phone,
    input.note?.trim() || null,
    ctx.now(),
  );
  const id = Number(res.lastInsertRowid);
  audit(ctx, 'customer', id, 'customer.created', { name: input.name });
  return id;
}
