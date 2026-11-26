import type { Channel, DeliveryMethod, OrderStatus } from '../../shared/constants.js';
import { orderNumber } from '../../shared/money.js';
import { all, get, run } from '../db/connection.js';
import { notFound } from '../lib/errors.js';
import { audit } from './audit.js';
import type { Ctx } from './context.js';

export interface OrderRow {
  id: number;
  customer_id: number;
  customer_name: string;
  customer_phone: string | null;
  channel: Channel;
  status: OrderStatus;
  delivery_method: DeliveryMethod;
  address: string | null;
  delivery_fee_kes: number;
  subtotal_kes: number;
  total_kes: number;
  note: string | null;
  cancel_reason: string | null;
  created_at: number;
  updated_at: number;
  paid_kes: number;
  item_count: number;
  created_by_name: string | null;
}

export const ORDER_SELECT = `
  SELECT o.*, c.name AS customer_name, c.phone AS customer_phone,
         COALESCE((SELECT SUM(a.amount_kes) FROM payment_allocations a
                    WHERE a.order_id = o.id AND a.kind = 'order'), 0) AS paid_kes,
         (SELECT COALESCE(SUM(i.qty), 0) FROM order_items i WHERE i.order_id = o.id) AS item_count,
         s.name AS created_by_name
    FROM orders o
    JOIN customers c ON c.id = o.customer_id
    LEFT JOIN staff s ON s.id = o.created_by`;

export interface OrderSummary {
  id: number;
  number: string;
  customerId: number;
  customerName: string;
  customerPhone: string | null;
  channel: Channel;
  status: OrderStatus;
  deliveryMethod: DeliveryMethod;
  address: string | null;
  note: string | null;
  totalKes: number;
  paidKes: number;
  balanceKes: number;
  itemCount: number;
  createdAt: number;
  updatedAt: number;
  createdByName: string | null;
}

export function toSummary(r: OrderRow): OrderSummary {
  return {
    id: r.id,
    number: orderNumber(r.id),
    customerId: r.customer_id,
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    channel: r.channel,
    status: r.status,
    deliveryMethod: r.delivery_method,
    address: r.address,
    note: r.note,
    totalKes: r.total_kes,
    paidKes: r.paid_kes,
    balanceKes: r.status === 'cancelled' ? 0 : Math.max(0, r.total_kes - r.paid_kes),
    itemCount: r.item_count,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    createdByName: r.created_by_name,
  };
}

export function getOrderRow(db: Ctx['db'], id: number): OrderRow {
  const row = get<OrderRow>(db, `${ORDER_SELECT} WHERE o.id = ?`, id);
  if (!row) throw notFound('Order');
  return row;
}

/** Orders that can still receive money: not cancelled, not fully paid. */
export function openOrdersWithBalance(db: Ctx['db']): OrderRow[] {
  return all<OrderRow>(
    db,
    `SELECT * FROM (${ORDER_SELECT}) WHERE status NOT IN ('cancelled') AND total_kes - paid_kes > 0`,
  );
}

/** After an allocation: a `new` order whose payments now cover the total becomes `paid`. */
export function markPaidIfCovered(ctx: Ctx, orderId: number): boolean {
  const o = getOrderRow(ctx.db, orderId);
  if (o.status === 'new' && o.paid_kes >= o.total_kes) {
    run(
      ctx.db,
      "UPDATE orders SET status = 'paid', updated_at = ? WHERE id = ?",
      ctx.now(),
      orderId,
    );
    audit(ctx, 'order', orderId, 'order.status', { from: 'new', to: 'paid', automatic: true });
    return true;
  }
  return false;
}
