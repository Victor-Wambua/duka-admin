/**
 * Types and pure rules for the live payments gateway (https://github.com/Victor-Wambua/mpesa-gateway).
 * The gateway's own objects keep the snake_case of its API contract; the shapes this app sends to
 * its own web client are camelCase like the rest of `dto.ts`.
 */
import { orderNumber } from './money.js';

export const GATEWAY_STATUSES = [
  'pending',
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
  'needs_review',
] as const;
export type GatewayStatus = (typeof GATEWAY_STATUSES)[number];

export const GATEWAY_STATUS_LABEL: Record<GatewayStatus, string> = {
  pending: 'Waiting for the customer',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled by the customer',
  timed_out: 'Timed out',
  needs_review: 'Needs review',
};

export interface GatewayPayment {
  id: string;
  reference: string;
  amount: number;
  currency: string;
  phone_masked: string;
  status: GatewayStatus;
  result_code?: number;
  result_desc?: string;
  mpesa_receipt?: string;
  checkout_request_id?: string;
  created_at: string;
  updated_at: string;
  expires_at: string;
  flags: string[];
}

export interface GatewayFeedItem {
  cursor: string;
  at: string;
  type: string;
  from_state: string | null;
  to_state: string;
  /** The status right after that change. The current state is `payment.status`. */
  status: GatewayStatus;
  payment: GatewayPayment;
}

export interface GatewayFeedPage {
  items: GatewayFeedItem[];
  next_cursor: string;
}

export interface GatewayStatusTotals {
  count: number;
  amount_kes: number;
}

export interface GatewayException {
  type: string;
  payment_id?: string;
  reference?: string;
  amount?: number;
  status?: GatewayStatus;
  created_at?: string;
  count?: number;
}

export interface GatewayReconciliation {
  date: string;
  timezone: string;
  from: string;
  to: string;
  totals: GatewayStatusTotals;
  by_status: Record<GatewayStatus, GatewayStatusTotals>;
  ledger: {
    balanced: boolean;
    day: { debit_cents: number; credit_cents: number; balanced: boolean };
    all_time: { debit_cents: number; credit_cents: number; balanced: boolean };
    succeeded_without_posting: unknown[];
    postings_without_success: unknown[];
    note: string;
  };
  exceptions: GatewayException[];
  unmatched_callbacks: number;
}

export interface GatewayConfig {
  mode: string;
  currency: string;
  limits: {
    amount_min: number;
    amount_max: number;
    publishable_key_max_amount: number;
  };
  scenarios: string[];
  moves_real_money: boolean;
  configured: boolean;
}

/** Statuses after which nothing else will happen (a `needs_review` item waits for a person). */
export const GATEWAY_SETTLED: readonly GatewayStatus[] = [
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
];

/** The reference sent to the gateway for an order: the order number, exactly as printed in the shop. */
export const gatewayReference = (orderId: number): string => orderNumber(orderId);

/** `D-0123` -> 123. Strict on purpose: a reference that merely resembles an order number is not a match. */
export function orderIdFromGatewayReference(reference: string): number | null {
  const m = /^D-(\d{4,9})$/.exec(reference);
  if (!m) return null;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) && id > 0 && orderNumber(id) === reference ? id : null;
}

/** Flags that mean the gateway itself is not sure the money arrived as described. */
const DOUBTFUL_FLAGS = [
  'late_success',
  'callback_query_mismatch',
  'callback_field_mismatch',
  'unverified_success',
  'push_outcome_unknown',
];

export const isDoubtful = (p: Pick<GatewayPayment, 'status' | 'flags'>): boolean =>
  p.status === 'needs_review' || p.flags.some((f) => DOUBTFUL_FLAGS.includes(f));

/** Plain-language explanation and next steps for a payment (or reconciliation exception) that needs a person. */
export function exceptionAdvice(flagsOrType: string[]): { why: string; steps: string[] } {
  const has = (f: string) => flagsOrType.includes(f);
  const check =
    'Look for the amount from that phone number in the M-Pesa statement (the portal or the till statement).';
  if (has('late_success'))
    return {
      why: 'M-Pesa reported success after the gateway had already given up waiting, so the gateway did not post it and nothing was recorded here.',
      steps: [
        check,
        'If the money is there, record it on the order with Record a payment, using the M-Pesa code.',
        'If it is not there, dismiss this item and say so in the reason.',
      ],
    };
  if (has('callback_query_mismatch'))
    return {
      why: 'The first message said the payment succeeded, but the gateway’s follow-up check with M-Pesa said it did not. The gateway trusts the check and stopped.',
      steps: [
        check,
        'If the money is there, record it on the order with Record a payment, using the M-Pesa code.',
        'If it is not, dismiss this item with a note. Do not hand over goods on the strength of this message alone.',
      ],
    };
  if (has('callback_field_mismatch'))
    return {
      why: 'The success message did not match what was asked for (a different amount or request), so the gateway held it back.',
      steps: [
        check,
        'Record it only if you can see the right amount for this order; otherwise dismiss it with a note.',
      ],
    };
  if (has('push_outcome_unknown'))
    return {
      why: 'The gateway could not tell whether the prompt ever reached the phone.',
      steps: [
        'Ask the customer whether a prompt appeared and whether money left their account.',
        check,
        'Request a fresh payment only once you know the first one did not go through.',
      ],
    };
  if (has('ledger_unbalanced'))
    return {
      why: 'The gateway’s own books do not balance for this day: money it recorded as received does not add up with what it posted.',
      steps: [
        'Do not treat the gateway totals as final. Tell whoever runs the gateway.',
        'Close the day on your own counts, and note the gateway problem in the close note.',
      ],
    };
  if (has('stuck_pending'))
    return {
      why: 'The request is still waiting well past its deadline.',
      steps: [
        'Ask the gateway to check again from the order screen, or look at the M-Pesa statement.',
        'If nothing arrived, ask the customer to try again.',
      ],
    };
  return {
    why: 'The gateway flagged this payment for a person to look at.',
    steps: [check, 'Record it by hand if the money is there, otherwise dismiss it with a note.'],
  };
}

/** Exception types the gateway lists for information only; the gateway has already dealt with them. */
export const INFORMATIONAL_EXCEPTIONS = ['duplicate_callbacks_ignored'];

// ---------------------------------------------------------------------------------------------
// Shapes the app's API returns to its web client.
// ---------------------------------------------------------------------------------------------

export interface GatewayStatusDto {
  configured: boolean;
  reachable: boolean;
  mode: string | null;
  movesRealMoney: boolean | null;
  /** Mock scenarios, offered only in the demo and only while the gateway is in mock mode. */
  scenarios: string[] | null;
  /** The most one request may be for with the key in use, when it is capped. */
  maxAmountKes: number | null;
  publishableKey: boolean;
  gatewayHost: string;
}

export interface GatewayRequestDto {
  gatewayId: string;
  orderId: number;
  orderNumber: string;
  amountKes: number;
  phoneMasked: string | null;
  scenario: string | null;
  requestedByName: string | null;
  createdAt: number;
  /** Live from the gateway; null when it could not be reached. */
  payment: GatewayPayment | null;
  /** The row in this shop's payments that the gateway payment became, once recorded. */
  recordedPaymentId: number | null;
}

export interface GatewayRecordResult {
  paymentId: number;
  orderId: number | null;
  /** True when this gateway payment had already been recorded: nothing new was written. */
  alreadyRecorded: boolean;
  allocatedKes: number;
  excessKes: number;
  orderStatus: string | null;
  balanceKes: number | null;
}

export type GatewayTriageKind =
  | 'ready'
  | 'order_closed'
  | 'unmatched'
  | 'exception'
  | 'in_progress'
  | 'recorded'
  | 'dismissed'
  | 'ended';

export interface GatewayTriageItem {
  paymentId: string;
  reference: string;
  amountKes: number;
  status: GatewayStatus;
  flags: string[];
  receipt: string | null;
  phoneMasked: string;
  createdAt: number;
  updatedAt: number;
  kind: GatewayTriageKind;
  order: {
    id: number;
    number: string;
    customerName: string;
    status: string;
    totalKes: number;
    balanceKes: number;
  } | null;
  /** Present only for a payment whose reference names an order that can take it. */
  match: {
    confidence: 'high';
    label: string;
    relation: 'exact' | 'partial' | 'overpay';
    reasons: string[];
  } | null;
  /** One plain sentence saying where this payment stands. */
  message: string;
  nextSteps: string[];
  requestedHere: boolean;
  recordedPaymentId: number | null;
}

export interface GatewayReconciliationException extends GatewayException {
  /** The shop has recorded or dismissed this payment, so it no longer needs a person. */
  resolved: boolean;
  needsAction: boolean;
  forThisShop: boolean;
  orderNumber: string | null;
  why: string;
  nextSteps: string[];
}

export interface GatewayReconciliationView {
  day: string;
  reconciliation: GatewayReconciliation;
  exceptions: GatewayReconciliationException[];
  unresolvedExceptions: number;
  recordedHere: { count: number; amountKes: number };
}
