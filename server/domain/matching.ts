import {
  AMBIGUITY_GAP,
  CONFIDENCE_HIGH,
  CONFIDENCE_LOW,
  CONFIDENCE_MEDIUM,
} from '../../shared/constants.js';

export interface OpenOrder {
  id: number;
  totalKes: number;
  balanceKes: number;
  paidKes: number;
  customerName: string;
  customerPhone: string | null;
  createdAt: number;
}

export interface MatchablePayment {
  amountKes: number;
  payerPhone: string | null;
  payerName: string | null;
  accountRef: string | null;
  receivedAt: number;
}

export type AmountRelation = 'exact' | 'partial' | 'overpay';
export type Confidence = 'high' | 'medium' | 'low';

export interface Candidate {
  orderId: number;
  score: number;
  confidence: Confidence;
  relation: AmountRelation;
  reasons: string[];
}

export type MatchKind = AmountRelation | 'ambiguous' | 'unmatched';

export interface MatchResult {
  kind: MatchKind;
  candidates: Candidate[];
  /** The candidate offered for one-click confirm; null when ambiguous or nothing plausible. */
  best: Candidate | null;
}

const DAY = 86_400_000;

/** "D-0123", "d0123", "ORD 123", "#123" -> 123. Anything longer or odder than that is not a reference. */
export function orderIdFromReference(ref: string | null): number | null {
  if (!ref) return null;
  const m = /^(?:D|DK|ORD|ORDER)?[-\s#]*0*(\d{1,6})$/i.exec(ref.trim());
  return m ? Number(m[1]) : null;
}

const tokens = (name: string | null) =>
  new Set(
    (name ?? '')
      .toUpperCase()
      .split(/[^A-Z]+/)
      .filter((t) => t.length > 1),
  );

export function confidenceOf(score: number): Confidence | null {
  if (score >= CONFIDENCE_HIGH) return 'high';
  if (score >= CONFIDENCE_MEDIUM) return 'medium';
  if (score >= CONFIDENCE_LOW) return 'low';
  return null;
}

/**
 * Score one payment against one open order. Evidence adds up: a reference is the strongest
 * signal, then payer phone, then amount, then name and timing. The numbers are heuristics, not
 * probabilities; they decide ordering and which badge a human sees, never whether money is applied.
 */
export function scoreCandidate(p: MatchablePayment, o: OpenOrder): Candidate | null {
  let score = 0;
  const reasons: string[] = [];

  const refId = orderIdFromReference(p.accountRef);
  if (refId !== null && refId === o.id) {
    score += 60;
    reasons.push(`Reference ${p.accountRef} names this order`);
  }

  if (p.payerPhone && o.customerPhone && p.payerPhone === o.customerPhone) {
    score += 25;
    reasons.push('Paid from the customer’s phone');
  }

  const relation: AmountRelation =
    p.amountKes === o.balanceKes ? 'exact' : p.amountKes < o.balanceKes ? 'partial' : 'overpay';
  if (relation === 'exact') {
    score += 30;
    reasons.push('Amount equals the balance');
  } else if (relation === 'partial') {
    score += 8;
    reasons.push(`Less than the KES ${o.balanceKes} balance`);
  } else {
    score += 4;
    reasons.push(`More than the KES ${o.balanceKes} balance`);
  }

  const a = tokens(p.payerName);
  const shared = [...tokens(o.customerName)].filter((t) => a.has(t)).length;
  if (shared >= 2) {
    score += 10;
    reasons.push('Names match');
  } else if (shared === 1) {
    score += 5;
    reasons.push('One name matches');
  }

  if (o.createdAt > p.receivedAt + 5 * 60_000) {
    score -= 25;
    reasons.push('Order was created after the payment arrived');
  } else if (p.receivedAt - o.createdAt <= 3 * DAY) {
    score += 5;
  }

  score = Math.max(0, Math.min(100, score));
  const confidence = confidenceOf(score);
  if (!confidence) return null;
  return { orderId: o.id, score, confidence, relation, reasons };
}

export function matchPayment(p: MatchablePayment, openOrders: OpenOrder[]): MatchResult {
  const candidates = openOrders
    .map((o) => scoreCandidate(p, o))
    .filter((c): c is Candidate => c !== null)
    .sort((a, b) => b.score - a.score || a.orderId - b.orderId)
    .slice(0, 3);
  const [top, second] = candidates;
  if (!top) return { kind: 'unmatched', candidates: [], best: null };
  if (second && top.score - second.score <= AMBIGUITY_GAP) {
    return { kind: 'ambiguous', candidates, best: null };
  }
  return { kind: top.relation, candidates, best: top };
}
