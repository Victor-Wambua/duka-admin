import { addDays, dayBounds, dayKey, sqlDay, sqlHour } from '../lib/time.js';
import { all, get } from '../db/connection.js';
import type { Ctx } from './context.js';
import { onHandMap } from './stock.js';
import type { OrderStatus } from '../../shared/constants.js';

const NET = `p.amount_kes - COALESCE((SELECT SUM(a.amount_kes) FROM payment_allocations a WHERE a.payment_id = p.id AND a.kind = 'refund'), 0)`;

export interface DashboardDto {
  today: string;
  takings: { cashKes: number; mpesaKes: number; totalKes: number; paymentCount: number };
  awaiting: { count: number; kes: number };
  ordersToday: { count: number; salesKes: number };
  statusCounts: Record<OrderStatus, number>;
  lowStock: {
    variantId: number;
    name: string;
    sku: string;
    onHand: number;
    reorderLevel: number;
  }[];
  bestSellers: { name: string; qty: number; revenueKes: number }[];
  salesByDay: { day: string; orders: number; salesKes: number; takingsKes: number }[];
  hourly: { hour: number; orders: number }[];
  hourlyToday: { hour: number; orders: number }[];
}

export function dashboard(ctx: Pick<Ctx, 'db' | 'now' | 'tzOffsetMinutes'>): DashboardDto {
  const off = ctx.tzOffsetMinutes;
  const today = dayKey(ctx.now(), off);
  const [todayStart, todayEnd] = dayBounds(today, off);
  const firstDay = addDays(today, -13);
  const [rangeStart] = dayBounds(firstDay, off);

  const takeRows = all<{ day: string; method: string; kes: number; n: number }>(
    ctx.db,
    `SELECT ${sqlDay('p.received_at', off)} AS day, p.method, SUM(${NET}) AS kes, COUNT(*) AS n
       FROM payments p WHERE p.status = 'confirmed' AND p.received_at >= ? AND p.received_at < ?
      GROUP BY day, p.method`,
    rangeStart,
    todayEnd,
  );
  const tk = (day: string, m?: string) =>
    takeRows.filter((r) => r.day === day && (!m || r.method === m)).reduce((s, r) => s + r.kes, 0);
  const cashKes = tk(today, 'cash');
  const mpesaKes = tk(today, 'mpesa');

  const awaiting = get<{ n: number; kes: number }>(
    ctx.db,
    "SELECT COUNT(*) AS n, COALESCE(SUM(amount_kes), 0) AS kes FROM payments WHERE status = 'pending'",
  );

  const orderRows = all<{ day: string; n: number; kes: number }>(
    ctx.db,
    `SELECT ${sqlDay('created_at', off)} AS day, COUNT(*) AS n, SUM(total_kes) AS kes FROM orders
      WHERE created_at >= ? AND created_at < ? AND status <> 'cancelled' GROUP BY day`,
    rangeStart,
    todayEnd,
  );
  const salesByDay: DashboardDto['salesByDay'] = [];
  for (let i = 0; i < 14; i++) {
    const d = addDays(firstDay, i);
    const o = orderRows.find((r) => r.day === d);
    salesByDay.push({ day: d, orders: o?.n ?? 0, salesKes: o?.kes ?? 0, takingsKes: tk(d) });
  }

  const statusCounts = Object.fromEntries(
    ['new', 'paid', 'packed', 'out_for_delivery', 'ready_for_pickup', 'completed', 'cancelled'].map(
      (s) => [s, 0],
    ),
  ) as Record<OrderStatus, number>;
  for (const r of all<{ status: OrderStatus; n: number }>(
    ctx.db,
    `SELECT status, COUNT(*) AS n FROM orders
      WHERE status IN ('new','paid','packed','out_for_delivery','ready_for_pickup')
         OR (status IN ('completed','cancelled') AND updated_at >= ? AND updated_at < ?)
      GROUP BY status`,
    todayStart,
    todayEnd,
  )) {
    statusCounts[r.status] = r.n;
  }

  const stock = onHandMap(ctx.db);
  const lowStock = all<{
    id: number;
    sku: string;
    label: string;
    reorder_level: number;
    name: string;
  }>(
    ctx.db,
    `SELECT v.id, v.sku, v.label, v.reorder_level, p.name FROM variants v JOIN products p ON p.id = v.product_id
      WHERE v.active = 1 AND p.active = 1 AND v.reorder_level > 0`,
  )
    .map((v) => ({
      variantId: v.id,
      name: v.label ? `${v.name} (${v.label})` : v.name,
      sku: v.sku,
      onHand: stock.get(v.id) ?? 0,
      reorderLevel: v.reorder_level,
    }))
    .filter((v) => v.onHand <= v.reorderLevel)
    .sort((a, b) => a.onHand / a.reorderLevel - b.onHand / b.reorderLevel)
    .slice(0, 8);

  const bestSellers = all<{ name: string; qty: number; revenue: number }>(
    ctx.db,
    `SELECT i.name, SUM(i.qty) AS qty, SUM(i.line_total_kes) AS revenue
       FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE o.status <> 'cancelled' AND o.created_at >= ? AND o.created_at < ?
      GROUP BY i.variant_id ORDER BY revenue DESC LIMIT 5`,
    rangeStart,
    todayEnd,
  ).map((r) => ({ name: r.name, qty: r.qty, revenueKes: r.revenue }));

  const hourRows = (from: number, to: number) => {
    const rows = all<{ h: number; n: number }>(
      ctx.db,
      `SELECT ${sqlHour('created_at', off)} AS h, COUNT(*) AS n FROM orders
        WHERE created_at >= ? AND created_at < ? AND status <> 'cancelled' GROUP BY h`,
      from,
      to,
    );
    return Array.from({ length: 24 }, (_, hour) => ({
      hour,
      orders: rows.find((r) => r.h === hour)?.n ?? 0,
    }));
  };

  return {
    today,
    takings: {
      cashKes,
      mpesaKes,
      totalKes: cashKes + mpesaKes,
      paymentCount: takeRows.filter((r) => r.day === today).reduce((s, r) => s + r.n, 0),
    },
    awaiting: { count: awaiting?.n ?? 0, kes: awaiting?.kes ?? 0 },
    ordersToday: {
      count: orderRows.find((r) => r.day === today)?.n ?? 0,
      salesKes: orderRows.find((r) => r.day === today)?.kes ?? 0,
    },
    statusCounts,
    lowStock,
    bestSellers,
    salesByDay,
    hourly: hourRows(rangeStart, todayEnd),
    hourlyToday: hourRows(todayStart, todayEnd),
  };
}
