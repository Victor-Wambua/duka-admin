/**
 * Decides where one gateway payment stands in this shop. Pure: the caller supplies the shop's
 * orders and what has already been recorded or dismissed, so this is the same code on the server
 * and in tests.
 *
 * The rule that matters: a gateway payment is matched to an order only by an exact reference
 * (`D-0123` names order 123). There is no scoring and no guessing, and nothing here ever applies
 * money; a person (or the cashier's own request flow) does that.
 */
import { exceptionAdvice, isDoubtful, orderIdFromGatewayReference } from './gateway.js';
import type { GatewayPayment, GatewayTriageItem, GatewayTriageKind } from './gateway.js';
import { formatKes, orderNumber } from './money.js';

export interface ShopOrder {
  id: number;
  status: string;
  totalKes: number;
  balanceKes: number;
  customerName: string;
}

export interface TriageContext {
  order: (id: number) => ShopOrder | undefined;
  /** Gateway payment id -> id of the payments row it was applied through. */
  recorded: ReadonlyMap<string, number>;
  /** Gateway payment ids recorded in this shop but not yet applied to an order (they sit in the Payments inbox). */
  inbox?: ReadonlyMap<string, number>;
  /** Gateway payment ids this shop dismissed. */
  dismissed: ReadonlySet<string>;
  /** Gateway payment ids this shop asked for itself. */
  requestedHere: ReadonlySet<string>;
}

export const NO_ORDER_MESSAGE = 'No order with this reference in this shop.';
export const EXACT_REFERENCE_LABEL = 'Exact reference match';

const ms = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
};

export function triageGatewayPayment(p: GatewayPayment, ctx: TriageContext): GatewayTriageItem {
  const base = {
    paymentId: p.id,
    reference: p.reference,
    amountKes: p.amount,
    status: p.status,
    flags: p.flags,
    receipt: p.mpesa_receipt ?? null,
    phoneMasked: p.phone_masked,
    createdAt: ms(p.created_at),
    updatedAt: ms(p.updated_at),
    requestedHere: ctx.requestedHere.has(p.id),
  };
  const orderId = orderIdFromGatewayReference(p.reference);
  const o = orderId === null ? undefined : ctx.order(orderId);
  const order = o
    ? {
        id: o.id,
        number: orderNumber(o.id),
        customerName: o.customerName,
        status: o.status,
        totalKes: o.totalKes,
        balanceKes: o.balanceKes,
      }
    : null;
  const make = (
    kind: GatewayTriageKind,
    message: string,
    extra: Partial<GatewayTriageItem> = {},
  ): GatewayTriageItem => ({
    ...base,
    kind,
    order,
    match: null,
    message,
    nextSteps: [],
    recordedPaymentId: null,
    ...extra,
  });

  const recordedId = ctx.recorded.get(p.id);
  if (recordedId !== undefined)
    return make(
      'recorded',
      order ? `Recorded in this shop against ${order.number}.` : 'Recorded in this shop.',
      { recordedPaymentId: recordedId },
    );
  if (ctx.inbox?.has(p.id))
    return make('recorded', 'In the Payments inbox, waiting to be applied to an order.', {
      recordedPaymentId: ctx.inbox?.get(p.id) ?? null,
    });
  if (ctx.dismissed.has(p.id)) return make('dismissed', 'Dismissed in this shop.');

  if (p.status === 'pending')
    return make('in_progress', 'Waiting for the customer to answer the prompt.');

  if (p.status === 'needs_review' || (p.status === 'succeeded' && isDoubtful(p))) {
    const advice = exceptionAdvice(p.flags);
    return make(
      'exception',
      order
        ? `${advice.why} The reference names ${order.number}.`
        : `${advice.why} ${NO_ORDER_MESSAGE}`,
      { nextSteps: advice.steps },
    );
  }

  if (p.status !== 'succeeded') {
    const why = p.result_desc ? ` ${p.result_desc}` : '';
    const label =
      p.status === 'failed'
        ? 'The payment failed.'
        : p.status === 'cancelled'
          ? 'The customer cancelled the prompt.'
          : 'No answer arrived before the deadline.';
    return make('ended', `${label}${why} No money was taken.`);
  }

  // Succeeded and not doubted.
  if (!order) {
    return make(
      'unmatched',
      `${NO_ORDER_MESSAGE} It was probably made somewhere else, such as the separate storefront demo, or by another visitor. Dismiss it if it is not a payment for this shop.`,
    );
  }
  if (order.status === 'cancelled' || order.balanceKes <= 0) {
    return make(
      'order_closed',
      order.status === 'cancelled'
        ? `${order.number} is cancelled, so this ${formatKes(p.amount)} cannot be applied to it.`
        : `${order.number} is already fully paid, so this ${formatKes(p.amount)} would be an overpayment.`,
      {
        nextSteps: [
          'Move it to the Payments inbox, where it can be applied to another order or refunded.',
        ],
      },
    );
  }
  const relation =
    p.amount === order.balanceKes ? 'exact' : p.amount < order.balanceKes ? 'partial' : 'overpay';
  const reasons = [`Reference ${p.reference} names this order`];
  reasons.push(
    relation === 'exact'
      ? 'Amount equals the balance'
      : relation === 'partial'
        ? `Less than the ${formatKes(order.balanceKes)} balance`
        : `More than the ${formatKes(order.balanceKes)} balance`,
  );
  return make('ready', `Ready to record against ${order.number}.`, {
    match: { confidence: 'high', label: EXACT_REFERENCE_LABEL, relation, reasons },
  });
}
