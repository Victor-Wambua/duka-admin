import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { orderIdFromGatewayReference } from '../../shared/gateway.js';
import type { GatewayPayment, GatewayTriageItem } from '../../shared/gateway.js';
import {
  EXACT_REFERENCE_LABEL,
  NO_ORDER_MESSAGE,
  triageGatewayPayment,
} from '../../shared/gatewayMatch.js';
import type { ShopOrder, TriageContext } from '../../shared/gatewayMatch.js';
import { run } from '../db/connection.js';
import type { GatewayError } from '../gateway/client.js';
import { createHttpGateway } from '../gateway/client.js';
import { createStubGateway, emptyReconciliation } from '../gateway/stub.js';
import type { StubGateway } from '../gateway/stub.js';
import { makeEnv, sms, T0 } from './helpers.js';
import type { TestEnv } from './helpers.js';

// --- the feed matcher (pure) ------------------------------------------------------------------

const pay = (over: Partial<GatewayPayment> = {}): GatewayPayment => ({
  id: 'pay_unit000001',
  reference: 'D-0012',
  amount: 400,
  currency: 'KES',
  phone_masked: '2547****001',
  status: 'succeeded',
  mpesa_receipt: 'MOCKAAAA01',
  created_at: '2026-03-10T06:00:00.000Z',
  updated_at: '2026-03-10T06:00:05.000Z',
  expires_at: '2026-03-10T06:01:30.000Z',
  flags: [],
  ...over,
});
const shopOrder = (over: Partial<ShopOrder> = {}): ShopOrder => ({
  id: 12,
  status: 'new',
  totalKes: 400,
  balanceKes: 400,
  customerName: 'Achieng Test',
  ...over,
});
const ctxOf = (orders: ShopOrder[], over: Partial<TriageContext> = {}): TriageContext => ({
  order: (id) => orders.find((o) => o.id === id),
  recorded: new Map(),
  dismissed: new Set(),
  requestedHere: new Set(),
  ...over,
});

describe('gateway references', () => {
  it('names an order only by its exact order number', () => {
    assert.equal(orderIdFromGatewayReference('D-0012'), 12);
    assert.equal(orderIdFromGatewayReference('D-12345'), 12345);
    for (const bad of [
      'd-0012',
      'D-12',
      'D0012',
      ' D-0012',
      'D-0012 ',
      'ORD-0012',
      'D-0000',
      'DUKA-7K3Q9X',
      '',
      'D-00012',
    ]) {
      assert.equal(orderIdFromGatewayReference(bad), null, JSON.stringify(bad));
    }
  });
});

describe('gateway feed matcher', () => {
  it('matches a succeeded payment to its order by exact reference, with the reason', () => {
    const t = triageGatewayPayment(pay(), ctxOf([shopOrder()]));
    assert.equal(t.kind, 'ready');
    assert.equal(t.match?.confidence, 'high');
    assert.equal(t.match?.label, EXACT_REFERENCE_LABEL);
    assert.equal(t.match?.relation, 'exact');
    assert.equal(t.order?.number, 'D-0012');
    assert.ok(t.match?.reasons.includes('Reference D-0012 names this order'));
  });

  it('says partial or overpay when the amount differs, but the reference still decides the order', () => {
    assert.equal(
      triageGatewayPayment(pay({ amount: 100 }), ctxOf([shopOrder()])).match?.relation,
      'partial',
    );
    assert.equal(
      triageGatewayPayment(pay({ amount: 900 }), ctxOf([shopOrder()])).match?.relation,
      'overpay',
    );
  });

  it('never matches without the reference, however well the amount fits', () => {
    // Another order has exactly this balance; it must not attract the payment.
    const t = triageGatewayPayment(
      pay({ reference: 'DUKA-7K3Q9X' }),
      ctxOf([shopOrder({ id: 7, balanceKes: 400 })]),
    );
    assert.equal(t.kind, 'unmatched');
    assert.equal(t.order, null);
    assert.equal(t.match, null);
    assert.ok(t.message.startsWith(NO_ORDER_MESSAGE));
  });

  it('is unmatched when the reference looks like an order number but no such order exists here', () => {
    const t = triageGatewayPayment(pay({ reference: 'D-0999' }), ctxOf([shopOrder()]));
    assert.equal(t.kind, 'unmatched');
    assert.match(t.message, /No order with this reference in this shop/);
  });

  it('does not offer an order that is paid or cancelled', () => {
    const paid = triageGatewayPayment(pay(), ctxOf([shopOrder({ balanceKes: 0, status: 'paid' })]));
    assert.equal(paid.kind, 'order_closed');
    assert.equal(paid.match, null);
    assert.match(paid.message, /already fully paid/);
    const cancelled = triageGatewayPayment(
      pay(),
      ctxOf([shopOrder({ status: 'cancelled', balanceKes: 0 })]),
    );
    assert.equal(cancelled.kind, 'order_closed');
    assert.match(cancelled.message, /cancelled/);
  });

  it('puts needs_review and late_success items in the exceptions, with next steps, and never offers a match', () => {
    const late = triageGatewayPayment(
      pay({ status: 'needs_review', flags: ['late_success'], mpesa_receipt: 'MOCKLATE01' }),
      ctxOf([shopOrder()]),
    );
    assert.equal(late.kind, 'exception');
    assert.equal(late.match, null);
    assert.ok(late.nextSteps.length >= 2);
    assert.match(late.message, /after the gateway had already given up/);
    const mismatch = triageGatewayPayment(
      pay({ status: 'needs_review', flags: ['callback_query_mismatch'] }),
      ctxOf([]),
    );
    assert.equal(mismatch.kind, 'exception');
    assert.match(mismatch.message, /No order with this reference in this shop/);
  });

  it('treats a succeeded payment the gateway itself doubts as an exception, not a match', () => {
    for (const flag of ['unverified_success', 'callback_field_mismatch', 'late_success']) {
      const t = triageGatewayPayment(pay({ flags: [flag] }), ctxOf([shopOrder()]));
      assert.equal(t.kind, 'exception', flag);
      assert.equal(t.match, null, flag);
    }
    // Harmless flags do not demote a clean success.
    assert.equal(
      triageGatewayPayment(pay({ flags: ['settled_by_query'] }), ctxOf([shopOrder()])).kind,
      'ready',
    );
  });

  it('classifies the other states', () => {
    const ctx = ctxOf([shopOrder()]);
    assert.equal(
      triageGatewayPayment(pay({ status: 'pending', mpesa_receipt: undefined }), ctx).kind,
      'in_progress',
    );
    for (const status of ['failed', 'cancelled', 'timed_out'] as const) {
      const t = triageGatewayPayment(pay({ status, result_desc: 'No luck' }), ctx);
      assert.equal(t.kind, 'ended', status);
      assert.match(t.message, /No money was taken/);
    }
  });

  it('lets what the shop has already done win over the gateway state', () => {
    const base = ctxOf([shopOrder()]);
    const recorded = triageGatewayPayment(pay(), {
      ...base,
      recorded: new Map([['pay_unit000001', 5]]),
    });
    assert.equal(recorded.kind, 'recorded');
    assert.equal(recorded.recordedPaymentId, 5);
    const dismissed = triageGatewayPayment(pay({ reference: 'DUKA-AAAAAA' }), {
      ...base,
      dismissed: new Set(['pay_unit000001']),
    });
    assert.equal(dismissed.kind, 'dismissed');
    const inbox = triageGatewayPayment(pay(), { ...base, inbox: new Map([['pay_unit000001', 9]]) });
    assert.equal(inbox.kind, 'recorded');
    assert.match(inbox.message, /inbox/);
    const mine = triageGatewayPayment(pay(), {
      ...base,
      requestedHere: new Set(['pay_unit000001']),
    });
    assert.equal(mine.requestedHere, true);
  });
});

// --- the gateway client (HTTP layer stubbed) --------------------------------------------------

describe('gateway HTTP client', () => {
  const fakeFetch =
    (handler: (url: string, init: RequestInit) => Response | Promise<Response>) => () =>
      ((url: string, init: RequestInit) =>
        Promise.resolve(handler(String(url), init))) as unknown as typeof fetch;
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });

  it('sends the bearer key and the Idempotency-Key, and reports a replay', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const gw = createHttpGateway(
      { baseUrl: 'https://gw.example/', key: 'pk_test_key' },
      fakeFetch((url, init) => {
        seen.push({ url, init });
        return json(seen.length === 1 ? 202 : 200, { data: pay({ status: 'pending' }) });
      }),
    );
    const input = { amount: 400, phone: '254700000001', reference: 'D-0012' };
    const first = await gw.createPayment(input, 'key-abcdefgh-1');
    const again = await gw.createPayment(input, 'key-abcdefgh-1');
    assert.equal(first.replayed, false);
    assert.equal(again.replayed, true);
    assert.equal(seen[0]?.url, 'https://gw.example/v1/payments');
    const h = seen[0]?.init.headers as Record<string, string>;
    assert.equal(h.Authorization, 'Bearer pk_test_key');
    assert.equal(h['Idempotency-Key'], 'key-abcdefgh-1');
    assert.equal(h['Content-Type'], 'application/json');
    assert.equal(gw.settings.publishableKey, true);
  });

  it('calls the public config without the key, and pages the feed by cursor', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const gw = createHttpGateway(
      { baseUrl: 'https://gw.example', key: 'pk_x' },
      fakeFetch((url, init) => {
        seen.push({ url, init });
        return json(200, {
          data: url.includes('/v1/feed') ? { items: [], next_cursor: '7' } : { mode: 'mock' },
        });
      }),
    );
    await gw.config();
    await gw.feed('7', 50);
    assert.equal((seen[0]?.init.headers as Record<string, string>).Authorization, undefined);
    assert.equal(seen[1]?.url, 'https://gw.example/v1/feed?limit=50&since=7');
    assert.ok((seen[1]?.init.headers as Record<string, string>).Authorization);
  });

  it('maps errors, including field, Retry-After and no answer at all', async () => {
    const gw = createHttpGateway(
      { baseUrl: 'https://gw.example', key: 'pk_x' },
      fakeFetch((url) => {
        if (url.endsWith('/v1/payments/pay_a'))
          return json(
            429,
            { error: { code: 'rate_limited', message: 'Slow down' } },
            { 'Retry-After': '12' },
          );
        if (url.endsWith('/v1/payments/pay_b'))
          return json(422, {
            error: { code: 'validation_error', message: 'bad phone', field: 'phone' },
          });
        return new Response('<html>oops</html>', { status: 500 });
      }),
    );
    await assert.rejects(
      gw.getPayment('pay_a'),
      (e: GatewayError) => e.status === 429 && e.retryAfterSeconds === 12,
    );
    await assert.rejects(
      gw.getPayment('pay_b'),
      (e: GatewayError) => e.field === 'phone' && e.code === 'validation_error',
    );
    await assert.rejects(
      gw.getPayment('pay_c'),
      (e: GatewayError) => e.status === 500 && e.code === 'gateway_error',
    );

    const down = createHttpGateway(
      { baseUrl: 'https://gw.example', key: 'pk_x' },
      () => (() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch,
    );
    await assert.rejects(
      down.config(),
      (e: GatewayError) => e.status === 0 && e.code === 'gateway_unreachable',
    );
  });
});

// --- recording, requesting and the rest, through the real app ---------------------------------

interface Fixture {
  env: TestEnv;
  gw: StubGateway;
  cashier: Awaited<ReturnType<TestEnv['login']>>;
  owner: Awaited<ReturnType<TestEnv['login']>>;
}

async function fixture(opts: { demoMode?: boolean; mode?: string } = {}): Promise<Fixture> {
  const gw = createStubGateway({ mode: opts.mode ?? 'mock', now: () => T0 });
  const env = await makeEnv({ gateway: gw, demoMode: opts.demoMode ?? false });
  return { env, gw, cashier: await env.login('cashier'), owner: await env.login('owner') };
}

/** 2 x 150 + 100 delivery = KES 400, unpaid. */
async function newOrder(f: Fixture, over: Record<string, unknown> = {}) {
  const res = await f.cashier.post('/api/orders', {
    customer: { name: 'Achieng Test', phone: '0700 000 010' },
    channel: 'whatsapp',
    deliveryMethod: 'delivery',
    address: 'Gate 4',
    deliveryFeeKes: 100,
    items: [{ variantId: f.env.variants['UNGA-2'], qty: 2 }],
    ...over,
  });
  assert.equal(res.status, 201);
  const o = await f.cashier.json<{ id: number; number: string; totalKes: number }>(res);
  return o;
}

const count = (env: TestEnv, sql: string, ...p: (string | number)[]) =>
  (env.db.prepare(sql).get(...p) as { n: number }).n;

describe('requesting a payment from an order', () => {
  it('asks the gateway with the order number as reference and keeps the request', async () => {
    const f = await fixture();
    const o = await newOrder(f);
    const res = await f.cashier.post('/api/gateway/requests', {
      orderId: o.id,
      phone: '0712 345 678',
      idempotencyKey: 'attempt-0001-abcd',
    });
    assert.equal(res.status, 201);
    const { request } = await f.cashier.json(res);
    assert.equal(request.orderNumber, o.number);
    assert.equal(request.amountKes, 400, 'defaults to the balance');
    assert.equal(request.payment.status, 'pending');
    const call = f.gw.calls.find((c) => c.method === 'createPayment');
    assert.deepEqual((call?.args[0] as Record<string, unknown>).reference, o.number);
    assert.equal(
      (call?.args[0] as Record<string, unknown>).phone,
      '254712345678',
      'normalised before sending',
    );
    assert.equal(call?.args[1], 'attempt-0001-abcd');
    assert.equal(
      count(f.env, 'SELECT COUNT(*) AS n FROM payments'),
      0,
      'nothing is recorded as money yet',
    );
  });

  it('is safe to retry with the same key: one gateway payment, one request, one audit line', async () => {
    const f = await fixture();
    const o = await newOrder(f);
    const body = { orderId: o.id, phone: '0712345678', idempotencyKey: 'attempt-0002-abcd' };
    const a = await f.cashier.json(await f.cashier.post('/api/gateway/requests', body));
    const b = await f.cashier.json(await f.cashier.post('/api/gateway/requests', body));
    assert.equal(a.request.gatewayId, b.request.gatewayId);
    assert.equal(f.gw.payments.size, 1);
    assert.equal(count(f.env, 'SELECT COUNT(*) AS n FROM gateway_requests'), 1);
    assert.equal(
      count(f.env, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'order.gateway_requested'"),
      1,
    );
  });

  it('refuses a different body under a used key, and a second request while one is in flight', async () => {
    const f = await fixture();
    const o = await newOrder(f);
    await f.cashier.post('/api/gateway/requests', {
      orderId: o.id,
      phone: '0712345678',
      idempotencyKey: 'attempt-0003-abcd',
    });
    const conflict = await f.cashier.post('/api/gateway/requests', {
      orderId: o.id,
      phone: '0712345678',
      amountKes: 100,
      idempotencyKey: 'attempt-0003-abcd',
    });
    assert.equal(conflict.status, 409);
    assert.equal((await f.cashier.json(conflict)).error.code, 'idempotency_conflict');
    const inFlight = await f.cashier.post('/api/gateway/requests', {
      orderId: o.id,
      phone: '0712345678',
      idempotencyKey: 'attempt-0004-abcd',
    });
    assert.equal(inFlight.status, 409);
    assert.equal((await f.cashier.json(inFlight)).error.code, 'reference_pending');
    assert.equal(count(f.env, 'SELECT COUNT(*) AS n FROM gateway_requests'), 1);
  });

  it('validates before it calls the gateway', async () => {
    const f = await fixture();
    const o = await newOrder(f);
    const key = () => `attempt-${Math.random().toString(36).slice(2, 12)}`;
    const tooMuch = await f.cashier.post('/api/gateway/requests', {
      orderId: o.id,
      phone: '0712345678',
      amountKes: 401,
      idempotencyKey: key(),
    });
    assert.equal(tooMuch.status, 400);
    const badPhone = await f.cashier.post('/api/gateway/requests', {
      orderId: o.id,
      phone: '12345',
      idempotencyKey: key(),
    });
    assert.equal(badPhone.status, 400);
    const missing = await f.cashier.post('/api/gateway/requests', {
      orderId: 99999,
      phone: '0712345678',
      idempotencyKey: key(),
    });
    assert.equal(missing.status, 404);
    assert.equal(f.gw.calls.filter((c) => c.method === 'createPayment').length, 0);

    await f.cashier.post(`/api/orders/${o.id}/payments`, { method: 'cash' });
    const paid = await f.cashier.post('/api/gateway/requests', {
      orderId: o.id,
      phone: '0712345678',
      idempotencyKey: key(),
    });
    assert.equal(paid.status, 409);
    assert.equal((await f.cashier.json(paid)).error.code, 'order_already_paid');
  });

  it('says plainly when the gateway cannot be reached, and stores nothing', async () => {
    const f = await fixture();
    const o = await newOrder(f);
    f.gw.offline = true;
    const res = await f.cashier.post('/api/gateway/requests', {
      orderId: o.id,
      phone: '0712345678',
      idempotencyKey: 'attempt-0005-abcd',
    });
    assert.equal(res.status, 502);
    assert.equal((await f.cashier.json(res)).error.code, 'gateway_unreachable');
    assert.equal(count(f.env, 'SELECT COUNT(*) AS n FROM gateway_requests'), 0);
  });

  it("lists an order's requests with their live state, and shows null when offline", async () => {
    const f = await fixture();
    const o = await newOrder(f);
    const { request } = await f.cashier.json(
      await f.cashier.post('/api/gateway/requests', {
        orderId: o.id,
        phone: '0712345678',
        idempotencyKey: 'attempt-0006-abcd',
      }),
    );
    f.gw.setStatus(request.gatewayId, 'failed', {
      result_desc: 'The balance is insufficient',
      result_code: 1,
    });
    const live = await f.cashier.json(await f.cashier.get(`/api/gateway/requests?orderId=${o.id}`));
    assert.equal(live.reachable, true);
    assert.equal(live.requests[0].payment.status, 'failed');
    f.gw.offline = true;
    const off = await f.cashier.json(await f.cashier.get(`/api/gateway/requests?orderId=${o.id}`));
    assert.equal(off.reachable, false);
    assert.equal(off.requests[0].payment, null);
    assert.equal(off.requests[0].amountKes, 400, 'what the shop knows is still shown');
  });

  it('only polls requests this shop made', async () => {
    const f = await fixture();
    const other = f.gw.add({ reference: 'D-0001', amount: 10 });
    assert.equal((await f.cashier.get(`/api/gateway/requests/${other.id}`)).status, 404);
  });
});

describe('recording a payment that succeeded (idempotent by gateway id)', () => {
  async function succeededRequest(f: Fixture, over: { amountKes?: number } = {}) {
    const o = await newOrder(f);
    const { request } = await f.cashier.json(
      await f.cashier.post('/api/gateway/requests', {
        orderId: o.id,
        phone: '0712345678',
        idempotencyKey: `attempt-${o.id}-abcdefgh`,
        ...over,
      }),
    );
    f.gw.setStatus(request.gatewayId, 'succeeded', {
      mpesa_receipt: `MOCK${String(o.id).padStart(6, '0')}`,
    });
    return { o, id: request.gatewayId as string };
  }

  it('goes through the same confirm path: allocation, order paid, audit trail, takings', async () => {
    const f = await fixture();
    const { o, id } = await succeededRequest(f);
    const res = await f.cashier.post(`/api/gateway/payments/${id}/record`, { orderId: o.id });
    assert.equal(res.status, 201);
    const { result } = await f.cashier.json(res);
    assert.equal(result.alreadyRecorded, false);
    assert.equal(result.allocatedKes, 400);
    assert.equal(result.orderStatus, 'paid');
    assert.equal(result.balanceKes, 0);

    const detail = await f.cashier.json(await f.cashier.get(`/api/orders/${o.id}`));
    assert.equal(detail.paidKes, 400);
    assert.equal(detail.status, 'paid');
    assert.equal(detail.payments[0].txCode, `MOCK${String(o.id).padStart(6, '0')}`);
    const actions = detail.timeline.map((t: { action: string }) => t.action);
    assert.ok(actions.includes('order.payment_applied'));
    assert.ok(actions.includes('order.status'));

    const history = await f.cashier.json(await f.cashier.get('/api/payments?bucket=history'));
    const row = history.payments[0];
    assert.equal(row.source, 'gateway');
    assert.equal(row.gatewayId, id);
    assert.equal(row.status, 'confirmed');
    assert.equal(row.method, 'mpesa');

    const close = await f.owner.json(await f.owner.get('/api/reports/close?day=2026-03-10'));
    assert.equal(
      close.figures.mpesaConfirmedKes,
      400,
      'counts in the day close like any other M-Pesa payment',
    );
  });

  it('cannot record twice: reload, a double click or two pollers change nothing the second time', async () => {
    const f = await fixture();
    const { o, id } = await succeededRequest(f);
    const first = await f.cashier.post(`/api/gateway/payments/${id}/record`, { orderId: o.id });
    const second = await f.cashier.post(`/api/gateway/payments/${id}/record`, { orderId: o.id });
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    const again = (await f.cashier.json(second)).result;
    assert.equal(again.alreadyRecorded, true);
    assert.equal(again.paymentId, (await f.cashier.json(first)).result.paymentId);
    assert.equal(count(f.env, 'SELECT COUNT(*) AS n FROM payments WHERE gateway_id = ?', id), 1);
    assert.equal(
      count(f.env, "SELECT COUNT(*) AS n FROM payment_allocations WHERE kind = 'order'"),
      1,
    );
    assert.equal(
      count(f.env, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'payment.confirmed'"),
      1,
    );
    // The second answer came from the shop's own books: the gateway was asked once.
    assert.equal(f.gw.calls.filter((c) => c.method === 'getPayment').length, 1);
    assert.equal((await f.cashier.json(await f.cashier.get(`/api/orders/${o.id}`))).paidKes, 400);
  });

  it('cannot record twice when two calls overlap', async () => {
    const f = await fixture();
    const { o, id } = await succeededRequest(f);
    const [a, b, c] = await Promise.all(
      [1, 2, 3].map(() => f.cashier.post(`/api/gateway/payments/${id}/record`, { orderId: o.id })),
    );
    const statuses = [a, b, c].map((r) => r?.status).sort();
    assert.deepEqual(statuses, [200, 200, 201]);
    assert.equal(
      count(f.env, "SELECT COUNT(*) AS n FROM payment_allocations WHERE kind = 'order'"),
      1,
    );
    assert.equal(count(f.env, 'SELECT COUNT(*) AS n FROM payments WHERE gateway_id = ?', id), 1);
    assert.equal((await f.cashier.json(await f.cashier.get(`/api/orders/${o.id}`))).paidKes, 400);
  });

  it('records a partial payment as a partial payment', async () => {
    const f = await fixture();
    const { o, id } = await succeededRequest(f, { amountKes: 150 });
    const { result } = await f.cashier.json(
      await f.cashier.post(`/api/gateway/payments/${id}/record`, { orderId: o.id }),
    );
    assert.equal(result.allocatedKes, 150);
    assert.equal(result.orderStatus, 'new');
    assert.equal(result.balanceKes, 250);
  });

  it('takes the amount, receipt and reference from the gateway, never from the caller', async () => {
    const f = await fixture();
    const { o, id } = await succeededRequest(f);
    const res = await f.cashier.post(`/api/gateway/payments/${id}/record`, {
      orderId: o.id,
      amountKes: 1,
      txCode: 'FAKEFAKE12',
    });
    assert.equal(res.status, 201);
    assert.equal((await f.cashier.json(res)).result.allocatedKes, 400);
  });

  it('refuses anything the gateway has not confirmed as a clean success', async () => {
    const f = await fixture();
    const o = await newOrder(f);
    const base = { reference: o.number, amount: 400 };
    const cases: [string, Partial<GatewayPayment>][] = [
      ['pending', { status: 'pending' }],
      ['failed', { status: 'failed' }],
      ['cancelled', { status: 'cancelled' }],
      ['timed_out', { status: 'timed_out' }],
      [
        'needs_review',
        { status: 'needs_review', flags: ['late_success'], mpesa_receipt: 'MOCKLATE01' },
      ],
      ['no receipt', { status: 'succeeded' }],
      [
        'unverified',
        { status: 'succeeded', mpesa_receipt: 'MOCKUNVER1', flags: ['unverified_success'] },
      ],
    ];
    for (const [name, over] of cases) {
      const p = f.gw.add({ ...base, ...over });
      const res = await f.cashier.post(`/api/gateway/payments/${p.id}/record`, { orderId: o.id });
      assert.equal(res.status, 409, name);
    }
    assert.equal(count(f.env, 'SELECT COUNT(*) AS n FROM payments'), 0);
    assert.equal((await f.cashier.json(await f.cashier.get(`/api/orders/${o.id}`))).paidKes, 0);
  });

  it('refuses to apply a payment to an order its reference does not name', async () => {
    const f = await fixture();
    const a = await newOrder(f);
    const b = await newOrder(f);
    const p = f.gw.add({
      reference: a.number,
      amount: 400,
      status: 'succeeded',
      mpesa_receipt: 'MOCKREFMM1',
    });
    const res = await f.cashier.post(`/api/gateway/payments/${p.id}/record`, { orderId: b.id });
    assert.equal(res.status, 409);
    assert.equal((await f.cashier.json(res)).error.code, 'reference_mismatch');
    assert.equal(count(f.env, 'SELECT COUNT(*) AS n FROM payments'), 0);
    // A foreign reference cannot be recorded against anything.
    const foreign = f.gw.add({
      reference: 'DUKA-7K3Q9X',
      amount: 400,
      status: 'succeeded',
      mpesa_receipt: 'MOCKFORE01',
    });
    assert.equal(
      (await f.cashier.post(`/api/gateway/payments/${foreign.id}/record`, { orderId: a.id }))
        .status,
      409,
    );
  });

  it('keeps the money in the inbox when the order can no longer take it', async () => {
    const f = await fixture();
    const { o, id } = await succeededRequest(f);
    await f.cashier.post(`/api/orders/${o.id}/payments`, { method: 'cash' }); // paid at the counter meanwhile
    const res = await f.cashier.post(`/api/gateway/payments/${id}/record`, { orderId: o.id });
    assert.equal(res.status, 409);
    assert.match((await f.cashier.json(res)).error.message, /kept in the Payments inbox/);
    const inbox = await f.cashier.json(await f.cashier.get('/api/payments?bucket=inbox'));
    assert.equal(inbox.payments.length, 1);
    assert.equal(inbox.payments[0].gatewayId, id);
    assert.equal(inbox.payments[0].amountKes, 400);
    assert.equal(
      (await f.cashier.json(await f.cashier.get(`/api/orders/${o.id}`))).paidKes,
      400,
      'not double counted',
    );
    // Asking to file it again is harmless.
    const filed = await f.cashier.post(`/api/gateway/payments/${id}/record`, {});
    assert.equal(filed.status, 200);
    assert.equal(count(f.env, 'SELECT COUNT(*) AS n FROM payments WHERE gateway_id = ?', id), 1);
  });

  it('joins the row that is already there when the same M-Pesa receipt was pasted from an SMS', async () => {
    const f = await fixture();
    const { o, id } = await succeededRequest(f);
    const receipt = `MOCK${String(o.id).padStart(6, '0')}`;
    const pasted = await f.cashier.post('/api/payments/sms', {
      text: sms({ code: receipt, amount: 400 }),
    });
    assert.equal(pasted.status, 201);
    const { result } = await f.cashier.json(
      await f.cashier.post(`/api/gateway/payments/${id}/record`, { orderId: o.id }),
    );
    assert.equal(result.allocatedKes, 400);
    assert.equal(count(f.env, 'SELECT COUNT(*) AS n FROM payments'), 1, 'one payment, not two');
    assert.equal(count(f.env, 'SELECT COUNT(*) AS n FROM payments WHERE gateway_id = ?', id), 1);
  });

  it('needs the role to confirm payments', async () => {
    const f = await fixture();
    const { o, id } = await succeededRequest(f);
    const packer = await f.env.login('packer');
    assert.equal(
      (await packer.post(`/api/gateway/payments/${id}/record`, { orderId: o.id })).status,
      403,
    );
    assert.equal((await f.env.anon('POST', `/api/gateway/payments/${id}/record`, {})).status, 401);
  });
});

describe('the feed', () => {
  it('passes the cursor through and returns the next one', async () => {
    const f = await fixture();
    f.gw.add({ reference: 'D-0001', amount: 10 });
    f.gw.add({ reference: 'D-0002', amount: 20 });
    const first = await f.cashier.json(await f.cashier.get('/api/gateway/feed?limit=1'));
    assert.equal(first.items.length, 1);
    const rest = await f.cashier.json(
      await f.cashier.get(`/api/gateway/feed?since=${first.nextCursor}`),
    );
    assert.equal(rest.items.length, 1);
    const none = await f.cashier.json(
      await f.cashier.get(`/api/gateway/feed?since=${rest.nextCursor}`),
    );
    assert.equal(none.items.length, 0);
    assert.equal(none.nextCursor, rest.nextCursor, 'unchanged when there is nothing new');
    assert.equal((await f.cashier.get('/api/gateway/feed?since=%3Cscript%3E')).status, 400);
  });

  it('triages payments against this shop only by exact reference', async () => {
    const f = await fixture();
    const o = await newOrder(f);
    const mine = f.gw.add({
      reference: o.number,
      amount: 400,
      status: 'succeeded',
      mpesa_receipt: 'MOCKTRI001',
    });
    const storefront = f.gw.add({
      reference: 'DUKA-7K3Q9X',
      amount: 400,
      status: 'succeeded',
      mpesa_receipt: 'MOCKTRI002',
    });
    const review = f.gw.add({
      reference: o.number,
      amount: 400,
      status: 'needs_review',
      flags: ['late_success'],
    });
    const triage = async () =>
      (
        await f.cashier.json<{ items: GatewayTriageItem[] }>(
          await f.cashier.post('/api/gateway/triage', { payments: [mine, storefront, review] }),
        )
      ).items;
    let items = await triage();
    assert.deepEqual(
      items.map((i) => i.kind),
      ['ready', 'unmatched', 'exception'],
    );
    assert.equal(items[0]?.order?.number, o.number);
    assert.match(items[1]?.message ?? '', /No order with this reference in this shop/);

    // Dismiss the foreign one; record mine; the review item is untouched.
    assert.equal(
      (
        await f.owner.post(`/api/gateway/payments/${storefront.id}/dismiss`, {
          reason: 'Storefront demo payment',
        })
      ).status,
      200,
    );
    await f.cashier.post(`/api/gateway/payments/${mine.id}/record`, { orderId: o.id });
    items = await triage();
    assert.deepEqual(
      items.map((i) => i.kind),
      ['recorded', 'dismissed', 'exception'],
    );
    assert.equal(
      count(f.env, 'SELECT COUNT(*) AS n FROM payments'),
      2,
      'the exception was never recorded',
    );
  });

  it('dismissing keeps the payment on record, out of takings, and cannot undo a recorded one', async () => {
    const f = await fixture();
    const o = await newOrder(f);
    const foreign = f.gw.add({
      reference: 'DUKA-AAAAAA',
      amount: 250,
      status: 'succeeded',
      mpesa_receipt: 'MOCKDIS001',
    });
    const d1 = await f.owner.post(`/api/gateway/payments/${foreign.id}/dismiss`, {
      reason: 'Not a shop payment',
    });
    const d2 = await f.owner.post(`/api/gateway/payments/${foreign.id}/dismiss`, {
      reason: 'Not a shop payment',
    });
    assert.equal((await f.owner.json(d1)).paymentId, (await f.owner.json(d2)).paymentId);
    assert.equal(count(f.env, "SELECT COUNT(*) AS n FROM payments WHERE status = 'dismissed'"), 1);
    const close = await f.owner.json(await f.owner.get('/api/reports/close?day=2026-03-10'));
    assert.equal(close.figures.mpesaConfirmedKes, 0);
    assert.equal(close.figures.mpesaDismissedKes, 250);
    assert.equal(
      (await f.owner.post(`/api/gateway/payments/${foreign.id}/record`, { orderId: o.id })).status,
      409,
    );

    const mine = f.gw.add({
      reference: o.number,
      amount: 400,
      status: 'succeeded',
      mpesa_receipt: 'MOCKDIS002',
    });
    await f.cashier.post(`/api/gateway/payments/${mine.id}/record`, { orderId: o.id });
    assert.equal(
      (
        await f.owner.post(`/api/gateway/payments/${mine.id}/dismiss`, {
          reason: 'Changed my mind',
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await f.cashier.post(`/api/gateway/payments/${foreign.id}/dismiss`, {
          reason: 'x'.repeat(5),
        })
      ).status,
      403,
      "dismissing is the owner's call",
    );
    assert.equal(
      (await f.owner.post(`/api/gateway/payments/${foreign.id}/dismiss`, { reason: 'x' })).status,
      400,
    );
  });
});

describe('end-of-day reconciliation', () => {
  const rec = (f: Fixture, mutate: (r: ReturnType<typeof emptyReconciliation>) => void) => {
    f.gw.reconciliationFor = (date) => {
      const r = emptyReconciliation(date);
      mutate(r);
      return r;
    };
  };

  it('returns the gateway figures and counts only exceptions a person still has to deal with', async () => {
    const f = await fixture();
    const o = await newOrder(f);
    const late = f.gw.add({
      reference: o.number,
      amount: 400,
      status: 'needs_review',
      flags: ['late_success'],
    });
    const elsewhere = f.gw.add({
      reference: 'DUKA-AAAAAA',
      amount: 150,
      status: 'needs_review',
      flags: ['callback_query_mismatch'],
    });
    rec(f, (r) => {
      r.totals = { count: 3, amount_kes: 700 };
      r.by_status.succeeded = { count: 1, amount_kes: 150 };
      r.by_status.needs_review = { count: 2, amount_kes: 550 };
      r.exceptions = [
        {
          type: 'late_success',
          payment_id: late.id,
          reference: o.number,
          amount: 400,
          status: 'needs_review',
        },
        {
          type: 'callback_query_mismatch',
          payment_id: elsewhere.id,
          reference: 'DUKA-AAAAAA',
          amount: 150,
          status: 'needs_review',
        },
        { type: 'duplicate_callbacks_ignored', payment_id: 'pay_other000001', count: 2 },
      ];
    });
    let v = await f.owner.json(await f.owner.get('/api/gateway/reconciliation?day=2026-03-10'));
    assert.equal(v.reconciliation.totals.count, 3);
    assert.equal(v.reconciliation.ledger.balanced, true);
    assert.equal(v.exceptions.length, 3);
    assert.equal(v.unresolvedExceptions, 2, 'duplicate callbacks are information, not work');
    const [a, b, c] = v.exceptions;
    assert.equal(a.forThisShop, true);
    assert.equal(a.orderNumber, o.number);
    assert.ok(a.nextSteps.length >= 2);
    assert.equal(b.forThisShop, false);
    assert.equal(c.needsAction, false);

    // Dismissing one resolves it; the count follows.
    await f.owner.post(`/api/gateway/payments/${elsewhere.id}/dismiss`, {
      reason: 'Storefront demo, not ours',
    });
    v = await f.owner.json(await f.owner.get('/api/gateway/reconciliation?day=2026-03-10'));
    assert.equal(v.unresolvedExceptions, 1);
    assert.equal(v.exceptions[1].resolved, true);
  });

  it('counts what this shop recorded from the gateway that day', async () => {
    const f = await fixture();
    const o = await newOrder(f);
    const p = f.gw.add({
      reference: o.number,
      amount: 400,
      status: 'succeeded',
      mpesa_receipt: 'MOCKREC001',
      created_at: '2026-03-10T06:00:00.000Z',
    });
    await f.cashier.post(`/api/gateway/payments/${p.id}/record`, { orderId: o.id });
    const v = await f.owner.json(await f.owner.get('/api/gateway/reconciliation?day=2026-03-10'));
    assert.deepEqual(v.recordedHere, { count: 1, amountKes: 400 });
    const other = await f.owner.json(
      await f.owner.get('/api/gateway/reconciliation?day=2026-03-09'),
    );
    assert.deepEqual(other.recordedHere, { count: 0, amountKes: 0 });
  });

  it('is for the owner, validates the day, and reports an unreachable gateway', async () => {
    const f = await fixture();
    assert.equal((await f.cashier.get('/api/gateway/reconciliation?day=2026-03-10')).status, 403);
    assert.equal((await f.owner.get('/api/gateway/reconciliation?day=10-03-2026')).status, 400);
    f.gw.offline = true;
    const res = await f.owner.get('/api/gateway/reconciliation?day=2026-03-10');
    assert.equal(res.status, 502);
  });
});

describe('gateway status', () => {
  it('offers mock scenarios only in the demo and only while the gateway is mocked', async () => {
    const demo = await fixture({ demoMode: true });
    const s = await demo.cashier.json(await demo.cashier.get('/api/gateway/status'));
    assert.equal(s.configured, true);
    assert.equal(s.mode, 'mock');
    assert.equal(s.movesRealMoney, false);
    assert.ok(s.scenarios.includes('success'));
    assert.equal(s.maxAmountKes, 1000);
    assert.equal(s.publishableKey, true);

    const real = await fixture({ demoMode: false });
    assert.equal(
      (await real.cashier.json(await real.cashier.get('/api/gateway/status'))).scenarios,
      null,
    );
    const sandbox = await fixture({ demoMode: true, mode: 'sandbox' });
    assert.equal(
      (await sandbox.cashier.json(await sandbox.cashier.get('/api/gateway/status'))).scenarios,
      null,
    );
  });

  it('works without a gateway and when it is down', async () => {
    const env = await makeEnv();
    const cashier = await env.login('cashier');
    const s = await cashier.json(await cashier.get('/api/gateway/status'));
    assert.equal(s.configured, false);
    const o = await cashier.json(
      await cashier.post('/api/orders', {
        customer: { name: 'A', phone: '0700 000 011' },
        channel: 'walkin',
        deliveryMethod: 'pickup',
        items: [{ variantId: env.variants['SOAP-1'], qty: 1 }],
      }),
    );
    const res = await cashier.post('/api/gateway/requests', {
      orderId: o.id,
      phone: '0712345678',
      idempotencyKey: 'attempt-0099-abcd',
    });
    assert.equal(res.status, 503);
    assert.equal((await cashier.json(res)).error.code, 'gateway_not_configured');

    const f = await fixture();
    f.gw.offline = true;
    const down = await f.cashier.json(await f.cashier.get('/api/gateway/status'));
    assert.equal(down.configured, true);
    assert.equal(down.reachable, false);
  });
});

describe('schema upgrade', () => {
  it('adds the gateway column and table to a version-1 database without touching its data', async () => {
    const env = await makeEnv();
    const { migrate, SCHEMA_VERSION } = await import('../db/schema.js');
    run(env.db, 'DROP TABLE gateway_requests');
    run(env.db, 'DROP INDEX idx_payments_gateway');
    run(env.db, 'ALTER TABLE payments DROP COLUMN gateway_id');
    run(
      env.db,
      `INSERT INTO payments (method, source, tx_code, amount_kes, received_at, status, created_at)
                 VALUES ('mpesa','sms','OLDCODE001',100,1,'pending',1)`,
    );
    env.db.exec('PRAGMA user_version = 1');
    migrate(env.db);
    assert.equal(
      (env.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
      SCHEMA_VERSION,
    );
    const row = env.db
      .prepare("SELECT tx_code, gateway_id FROM payments WHERE tx_code = 'OLDCODE001'")
      .get() as { tx_code: string; gateway_id: string | null };
    assert.equal(row.gateway_id, null);
    run(env.db, "UPDATE payments SET gateway_id = 'pay_x1234567' WHERE tx_code = 'OLDCODE001'");
    assert.throws(
      () =>
        run(
          env.db,
          "INSERT INTO payments (method, source, tx_code, amount_kes, received_at, status, created_at, gateway_id) VALUES ('mpesa','sms','OLDCODE002',1,1,'pending',1,'pay_x1234567')",
        ),
      'gateway ids are unique',
    );
    const cashier = await env.login('cashier');
    const o = await cashier.json(
      await cashier.post('/api/orders', {
        customer: { name: 'A', phone: '0700 000 012' },
        channel: 'walkin',
        deliveryMethod: 'pickup',
        items: [{ variantId: env.variants['SOAP-1'], qty: 1 }],
      }),
    );
    run(
      env.db,
      "INSERT INTO gateway_requests (gateway_id, order_id, idempotency_key, amount_kes, created_at) VALUES ('pay_x1234567', ?, 'key-12345678', 5, 1)",
      o.id,
    );
    assert.throws(() => run(env.db, 'DELETE FROM gateway_requests'), /append-only/);
  });
});
