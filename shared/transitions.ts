import type { DeliveryMethod, OrderStatus } from './constants.js';
import type { Permission } from './permissions.js';

/** Which status a packed order moves to, depending on how it leaves the shop. */
export function dispatchStatus(method: DeliveryMethod): OrderStatus {
  return method === 'delivery' ? 'out_for_delivery' : 'ready_for_pickup';
}

/**
 * The order state machine. One function, used by the server to enforce and by the UI to
 * decide which moves to offer. `new -> paid` is normally automatic (when payment covers the total).
 */
export function allowedTransitions(from: OrderStatus, method: DeliveryMethod): OrderStatus[] {
  switch (from) {
    case 'new':
      return ['paid', 'cancelled'];
    case 'paid':
      return ['packed', 'cancelled'];
    case 'packed':
      return [dispatchStatus(method), 'cancelled'];
    case 'out_for_delivery':
      return ['completed', 'packed'];
    case 'ready_for_pickup':
      return ['completed'];
    case 'completed':
    case 'cancelled':
      return [];
  }
}

export function canTransition(from: OrderStatus, to: OrderStatus, method: DeliveryMethod): boolean {
  return allowedTransitions(from, method).includes(to);
}

/** Permission needed to make a given move. */
export function transitionPermission(from: OrderStatus, to: OrderStatus): Permission {
  if (to === 'paid') return 'orders:record_payment';
  if (to === 'cancelled') return from === 'new' ? 'orders:cancel' : 'orders:cancel_paid';
  return 'orders:fulfil';
}

export const OPEN_STATUSES: readonly OrderStatus[] = [
  'new',
  'paid',
  'packed',
  'out_for_delivery',
  'ready_for_pickup',
];
