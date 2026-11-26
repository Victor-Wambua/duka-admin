import type { DeliveryMethod, OrderStatus } from '@shared/constants.js';
import { allowedTransitions } from '@shared/transitions.js';

export type ColumnKey = 'new' | 'paid' | 'packed' | 'dispatch' | 'done';

export const COLUMNS: { key: ColumnKey; title: string; statuses: OrderStatus[]; hint: string }[] = [
  { key: 'new', title: 'New', statuses: ['new'], hint: 'Waiting for payment' },
  { key: 'paid', title: 'Paid', statuses: ['paid'], hint: 'Ready to pack' },
  { key: 'packed', title: 'Packed', statuses: ['packed'], hint: 'Ready to leave' },
  {
    key: 'dispatch',
    title: 'Out / ready',
    statuses: ['out_for_delivery', 'ready_for_pickup'],
    hint: 'On the way or waiting for pickup',
  },
  { key: 'done', title: 'Closed', statuses: ['completed', 'cancelled'], hint: 'Last two days' },
];

export interface Movable {
  status: OrderStatus;
  deliveryMethod: DeliveryMethod;
}

export function columnOf(status: OrderStatus): ColumnKey {
  return (COLUMNS.find((c) => c.statuses.includes(status)) as (typeof COLUMNS)[number]).key;
}

/**
 * The status an order would take if dropped on a column, or null if that is not a legal move.
 * Cancelling is never a drop: it needs a reason, so it lives in the order detail.
 */
export function moveTarget(order: Movable, column: ColumnKey): OrderStatus | null {
  const col = COLUMNS.find((c) => c.key === column);
  if (!col) return null;
  const options = allowedTransitions(order.status, order.deliveryMethod).filter(
    (s) => s !== 'cancelled',
  );
  return options.find((s) => col.statuses.includes(s)) ?? null;
}

/** Neighbouring column in a direction, for Shift+Arrow keyboard moves. */
export function neighbour(column: ColumnKey, dir: 1 | -1): ColumnKey | null {
  const i = COLUMNS.findIndex((c) => c.key === column);
  return COLUMNS[i + dir]?.key ?? null;
}

/** Label for the single forward action on a card. */
export function advanceAction(order: Movable): { to: OrderStatus; label: string } | null {
  switch (order.status) {
    case 'paid':
      return { to: 'packed', label: 'Mark packed' };
    case 'packed':
      return order.deliveryMethod === 'delivery'
        ? { to: 'out_for_delivery', label: 'Send out' }
        : { to: 'ready_for_pickup', label: 'Ready for pickup' };
    case 'out_for_delivery':
      return { to: 'completed', label: 'Delivered' };
    case 'ready_for_pickup':
      return { to: 'completed', label: 'Handed over' };
    default:
      return null;
  }
}
