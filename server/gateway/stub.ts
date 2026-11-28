/**
 * An in-memory stand-in for the gateway, for tests. It is scriptable (`setStatus`, `add`) and
 * records every call, so a test can assert that nothing was sent twice. It follows the gateway's
 * documented behaviour that matters here: the same Idempotency-Key with the same body returns
 * the same payment, and a different body is a 409.
 */
import type {
  GatewayConfig,
  GatewayFeedItem,
  GatewayPayment,
  GatewayReconciliation,
  GatewayStatus,
} from '../../shared/gateway.js';
import { GATEWAY_STATUSES } from '../../shared/gateway.js';
import { GatewayError } from './client.js';
import type { CreatePaymentInput, Gateway } from './client.js';

export interface StubGateway extends Gateway {
  readonly payments: Map<string, GatewayPayment>;
  readonly calls: { method: string; args: unknown[] }[];
  /** Put a payment in a state, with the fields the gateway would then show. */
  setStatus(id: string, status: GatewayStatus, extra?: Partial<GatewayPayment>): GatewayPayment;
  /** Add a payment as if some other client had made it. */
  add(p: Partial<GatewayPayment> & { reference: string; amount: number }): GatewayPayment;
  reconciliationFor: (date: string) => GatewayReconciliation;
  /** Make every call fail as if the network were down. */
  offline: boolean;
}

export function emptyReconciliation(date: string): GatewayReconciliation {
  const zero = { count: 0, amount_kes: 0 };
  return {
    date,
    timezone: 'Africa/Nairobi',
    from: `${date}T00:00:00.000Z`,
    to: `${date}T23:59:59.999Z`,
    totals: { ...zero },
    by_status: Object.fromEntries(GATEWAY_STATUSES.map((s) => [s, { ...zero }])) as Record<
      GatewayStatus,
      { count: number; amount_kes: number }
    >,
    ledger: {
      balanced: true,
      day: { debit_cents: 0, credit_cents: 0, balanced: true },
      all_time: { debit_cents: 0, credit_cents: 0, balanced: true },
      succeeded_without_posting: [],
      postings_without_success: [],
      note: 'needs_review payments are never posted; they wait for a person to resolve them.',
    },
    exceptions: [],
    unmatched_callbacks: 0,
  };
}

export function createStubGateway(
  opts: { mode?: string; scenarios?: string[]; maxAmount?: number; now?: () => number } = {},
): StubGateway {
  const payments = new Map<string, GatewayPayment>();
  const events: GatewayFeedItem[] = [];
  const keys = new Map<string, { body: string; id: string }>();
  const calls: StubGateway['calls'] = [];
  const now = opts.now ?? Date.now;
  let seq = 0;
  let cursor = 0;
  const stub = { offline: false } as { offline: boolean };

  const guard = (method: string, ...args: unknown[]) => {
    calls.push({ method, args });
    if (stub.offline)
      throw new GatewayError(0, 'gateway_unreachable', 'The payment gateway could not be reached.');
  };
  const emit = (p: GatewayPayment, type: string, from: string | null) => {
    events.push({
      cursor: String(++cursor),
      at: p.updated_at,
      type,
      from_state: from,
      to_state: p.status,
      status: p.status,
      payment: p,
    });
  };
  const put = (p: GatewayPayment, type: string, from: string | null) => {
    payments.set(p.id, p);
    emit(p, type, from);
    return p;
  };
  const build = (
    over: Partial<GatewayPayment> & { reference: string; amount: number },
  ): GatewayPayment => {
    const t = new Date(now()).toISOString();
    seq += 1;
    return {
      id: `pay_stub${String(seq).padStart(6, '0')}`,
      currency: 'KES',
      phone_masked: '2547****001',
      status: 'pending',
      created_at: t,
      updated_at: t,
      expires_at: new Date(now() + 90_000).toISOString(),
      flags: [],
      ...over,
    };
  };

  const config: GatewayConfig = {
    mode: opts.mode ?? 'mock',
    currency: 'KES',
    limits: {
      amount_min: 1,
      amount_max: 150_000,
      publishable_key_max_amount: opts.maxAmount ?? 1000,
    },
    scenarios: opts.scenarios ?? [
      'success',
      'insufficient_funds',
      'wrong_pin',
      'cancelled_by_user',
    ],
    moves_real_money: false,
    configured: true,
  };

  const g: StubGateway = {
    payments,
    calls,
    get offline() {
      return stub.offline;
    },
    set offline(v: boolean) {
      stub.offline = v;
    },
    settings: { baseUrl: 'https://gateway.invalid', publishableKey: true },
    reconciliationFor: emptyReconciliation,
    setStatus(id, status, extra = {}) {
      const cur = payments.get(id);
      if (!cur) throw new Error(`stub: no payment ${id}`);
      const next: GatewayPayment = {
        ...cur,
        ...extra,
        status,
        updated_at: new Date(now()).toISOString(),
      };
      if (status === 'succeeded') {
        next.mpesa_receipt ??= `MOCK${String(seq).padStart(6, '0')}`;
        next.result_code ??= 0;
      }
      return put(next, 'payment.state_changed', cur.status);
    },
    add(p) {
      return put(build(p), 'payment.created', null);
    },
    async config() {
      guard('config');
      return config;
    },
    async createPayment(input: CreatePaymentInput, idempotencyKey: string) {
      guard('createPayment', input, idempotencyKey);
      const body = JSON.stringify(input, Object.keys(input).sort());
      const seen = keys.get(idempotencyKey);
      if (seen) {
        if (seen.body !== body)
          throw new GatewayError(
            409,
            'idempotency_conflict',
            'This Idempotency-Key was used with a different request.',
          );
        return { payment: payments.get(seen.id) as GatewayPayment, replayed: true };
      }
      for (const p of payments.values())
        if (p.reference === input.reference && p.status === 'pending')
          throw new GatewayError(
            409,
            'reference_pending',
            'A payment for this reference is still in flight.',
          );
      if (input.amount > config.limits.publishable_key_max_amount)
        throw new GatewayError(422, 'amount_exceeds_key_cap', 'Over the cap for this key.');
      const p = put(
        build({ reference: input.reference, amount: input.amount }),
        'payment.created',
        null,
      );
      keys.set(idempotencyKey, { body, id: p.id });
      return { payment: p, replayed: false };
    },
    async getPayment(id) {
      guard('getPayment', id);
      const p = payments.get(id);
      if (!p) throw new GatewayError(404, 'not_found', 'No such payment.');
      return p;
    },
    async refreshPayment(id) {
      guard('refreshPayment', id);
      const p = payments.get(id);
      if (!p) throw new GatewayError(404, 'not_found', 'No such payment.');
      return p;
    },
    async feed(since, limit = 100) {
      guard('feed', since, limit);
      const after = since ? Number(since) : 0;
      const items = events.filter((e) => Number(e.cursor) > after).slice(0, limit);
      // The feed is a log: each item carries the payment's current snapshot.
      const current = items.map((e) => ({
        ...e,
        payment: payments.get(e.payment.id) ?? e.payment,
      }));
      return {
        items: current,
        next_cursor: current.length
          ? (current[current.length - 1] as GatewayFeedItem).cursor
          : (since ?? '0'),
      };
    },
    async reconciliation(date) {
      guard('reconciliation', date);
      return g.reconciliationFor(date);
    },
  };
  return g;
}
