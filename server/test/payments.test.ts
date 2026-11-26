import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { matchPayment, orderIdFromReference, scoreCandidate } from '../domain/matching.js';
import type { MatchablePayment, OpenOrder } from '../domain/matching.js';
import { parseCsvPayments, parseSms, parseSmsBatch } from '../domain/mpesaParser.js';
import { makeEnv, sms, T0 } from './helpers.js';

const order = (over: Partial<OpenOrder> = {}): OpenOrder => ({
  id: 12,
  totalKes: 1500,
  balanceKes: 1500,
  paidKes: 0,
  customerName: 'Wanjiku Test',
  customerPhone: '254700000001',
  createdAt: T0 - 3_600_000,
  ...over,
});
const pay = (over: Partial<MatchablePayment> = {}): MatchablePayment => ({
  amountKes: 1500,
  payerPhone: '254700000001',
  payerName: 'WANJIKU TEST',
  accountRef: 'D-0012',
  receivedAt: T0,
  ...over,
});

describe('M-Pesa SMS parser (synthetic format)', () => {
  it('parses the "you have received" shape', () => {
    const r = parseSms(sms({ code: 'SHK3A9X2PQ', amount: 1500, ref: 'D-0123' }));
    assert.ok('txCode' in r);
    if ('txCode' in r) {
      assert.equal(r.txCode, 'SHK3A9X2PQ');
      assert.equal(r.amountKes, 1500);
      assert.equal(r.payerPhone, '254700000001');
      assert.equal(r.payerName, 'WANJIKU TEST');
      assert.equal(r.accountRef, 'D-0123');
      assert.equal(r.receivedAt, Date.parse('2026-03-10T09:30:00+03:00'));
    }
  });

  it('parses the pay-bill shape with the phone before the name', () => {
    const r = parseSms(
      'QWE1RTY2UI Confirmed. Ksh2,350.00 received from 254700000002 JOHN KAMAU. Account Number D-0042 New Utility balance is Ksh9,000.00.',
    );
    assert.ok('txCode' in r);
    if ('txCode' in r) {
      assert.equal(r.amountKes, 2350);
      assert.equal(r.payerPhone, '254700000002');
      assert.equal(r.payerName, 'JOHN KAMAU');
      assert.equal(r.accountRef, 'D-0042');
      assert.equal(r.receivedAt, null, 'no timestamp in the message');
    }
  });

  it('converts 12-hour times, including noon and midnight', () => {
    const at = (t: string) => {
      const r = parseSms(sms({ code: 'AAAAAAAAAA', amount: 100, date: `1/3/26 at ${t}` }));
      return 'receivedAt' in r ? r.receivedAt : null;
    };
    assert.equal(at('12:05 AM'), Date.parse('2026-03-01T00:05:00+03:00'));
    assert.equal(at('12:05 PM'), Date.parse('2026-03-01T12:05:00+03:00'));
    assert.equal(at('11:59 PM'), Date.parse('2026-03-01T23:59:00+03:00'));
  });

  it('rejects things that are not a received payment, with a reason', () => {
    for (const bad of [
      'Hello, your parcel is ready',
      'SHK3A9X2PQ Confirmed. Ksh500.00 paid to SHOP. New balance is Ksh1.00.',
      'SHK3A9X2PQ Confirmed. You have received from JOHN 0700000001.',
      'SHK3A9X2PQ Confirmed. You have received Ksh10.50 from JOHN 0700000001.',
    ]) {
      const r = parseSms(bad);
      assert.ok('reason' in r, bad);
    }
  });

  it('splits a pasted blob into messages and reports the bad ones', () => {
    const blob = [
      sms({ code: 'AAAAAAAAA1', amount: 100 }),
      sms({ code: 'AAAAAAAAA2', amount: 200 }),
      'random text with no code',
    ].join('\n\n');
    const { parsed, failures } = parseSmsBatch(blob);
    assert.deepEqual(
      parsed.map((p) => p.txCode),
      ['AAAAAAAAA1', 'AAAAAAAAA2'],
    );
    assert.equal(failures.length, 0, 'unrelated text with no code is dropped, not parsed');
  });

  it('parses CSV with flexible headers and reports bad rows', () => {
    const csv = [
      'Receipt No,Completion Time,Paid In,Phone,Name,Account Number',
      'AAAAAAAAA1,2026-03-10 08:15,"1,500",0700 000 003,"ODHIAMBO, TEST",D-0007',
      'BAD,2026-03-10 08:15,100,,,',
      'AAAAAAAAA3,not a time,100,,,',
      'AAAAAAAAA4,2026-03-10 08:15,12.5,,,',
    ].join('\r\n');
    const { parsed, failures } = parseCsvPayments(csv);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]?.amountKes, 1500);
    assert.equal(parsed[0]?.payerName, 'ODHIAMBO, TEST');
    assert.equal(parsed[0]?.payerPhone, '254700000003');
    assert.equal(failures.length, 3);
    assert.equal(parseCsvPayments('foo,bar\n1,2').failures[0]?.reason, 'Missing a "code" column');
  });
});

describe('payment matching heuristics', () => {
  it('reads order references loosely but not arbitrary numbers', () => {
    for (const ref of ['D-0012', 'd0012', 'ORD 12', '#12', '12'])
      assert.equal(orderIdFromReference(ref), 12, ref);
    for (const ref of ['0700000001-ABC', 'THANKS', null, ''])
      assert.equal(orderIdFromReference(ref), null, String(ref));
  });

  it('exact: reference + phone + amount is high confidence', () => {
    const m = matchPayment(pay(), [order()]);
    assert.equal(m.kind, 'exact');
    assert.equal(m.best?.confidence, 'high');
    assert.equal(m.best?.score, 100);
  });

  it('exact amount alone is only a low-confidence suggestion', () => {
    const m = matchPayment(pay({ accountRef: null, payerPhone: null, payerName: null }), [order()]);
    assert.equal(m.kind, 'exact');
    assert.equal(m.best?.confidence, 'low');
  });

  it('partial: a smaller amount with the right reference matches but is flagged partial', () => {
    const m = matchPayment(pay({ amountKes: 500 }), [order()]);
    assert.equal(m.kind, 'partial');
    assert.equal(m.best?.orderId, 12);
    assert.ok((m.best?.score ?? 0) >= 55);
  });

  it('overpay: a larger amount is flagged overpay', () => {
    const m = matchPayment(pay({ amountKes: 1700 }), [order()]);
    assert.equal(m.kind, 'overpay');
  });

  it('wrong reference but right phone and amount still lands on the right order', () => {
    const m = matchPayment(pay({ accountRef: 'THANKS' }), [
      order(),
      order({ id: 13, customerPhone: '254700000009', customerName: 'Other Person' }),
    ]);
    assert.equal(m.best?.orderId, 12);
  });

  it('ambiguous: two equally plausible orders are never offered for one-click', () => {
    const twin = order({ id: 13 });
    const m = matchPayment(pay({ accountRef: null }), [order(), twin]);
    assert.equal(m.kind, 'ambiguous');
    assert.equal(m.best, null);
    assert.equal(m.candidates.length, 2);
  });

  it('unmatched: nothing plausible means no suggestion', () => {
    const m = matchPayment(
      pay({
        amountKes: 77,
        accountRef: null,
        payerPhone: '254700000099',
        payerName: 'NOBODY KNOWN',
      }),
      [order()],
    );
    assert.equal(m.kind, 'unmatched');
    assert.deepEqual(m.candidates, []);
  });

  it('penalises an order created after the payment arrived', () => {
    const weak = pay({ accountRef: null, payerPhone: null, payerName: null });
    const late = scoreCandidate(weak, order({ createdAt: T0 + 3_600_000 }));
    const normal = scoreCandidate(weak, order());
    assert.equal(late, null, 'below the minimum score, so not even suggested');
    assert.ok((normal?.score ?? 0) >= 30);
  });
});

describe('payments inbox (API)', () => {
  async function setup() {
    const env = await makeEnv();
    const cashier = await env.login('cashier');
    const owner = await env.login('owner');
    const mkOrder = async (qty = 2, phone = '0700 000 001', name = 'Wanjiku Test') =>
      cashier.json(
        await cashier.post('/api/orders', {
          customer: { name, phone },
          channel: 'whatsapp',
          deliveryMethod: 'pickup',
          items: [{ variantId: env.variants['UNGA-2'], qty }],
        }),
      );
    const ingest = async (...messages: string[]) =>
      cashier.json(await cashier.post('/api/payments/sms', { text: messages.join('\n') }));
    const inbox = async () =>
      (await cashier.json(await cashier.get('/api/payments?bucket=inbox'))).payments;
    return { env, cashier, owner, mkOrder, ingest, inbox };
  }

  it('exact payment: suggested with high confidence, one click marks the order paid', async () => {
    const { cashier, mkOrder, ingest, inbox } = await setup();
    const o = await mkOrder(); // 300
    const r = await ingest(
      sms({ code: 'EXACT00001', amount: 300, ref: `D-${String(o.id).padStart(4, '0')}` }),
    );
    assert.equal(r.created.length, 1);
    const [p] = await inbox();
    assert.equal(p.match.kind, 'exact');
    assert.equal(p.match.best.orderId, o.id);
    assert.equal(p.match.best.confidence, 'high');
    assert.equal(p.status, 'pending', 'nothing is applied automatically');
    assert.equal((await cashier.json(await cashier.get(`/api/orders/${o.id}`))).status, 'new');

    const res = await cashier.json(
      await cashier.post(`/api/payments/${p.id}/confirm`, { orderId: o.id }),
    );
    assert.equal(res.result.allocatedKes, 300);
    assert.equal(res.result.orderStatus, 'paid');
    assert.equal((await cashier.json(await cashier.get(`/api/orders/${o.id}`))).status, 'paid');
    assert.equal((await inbox()).length, 0);
  });

  it('partial payment: allocates what was paid, order stays open with the balance', async () => {
    const { cashier, mkOrder, ingest, inbox } = await setup();
    const o = await mkOrder(); // 300
    await ingest(
      sms({ code: 'PART000001', amount: 100, ref: `D-${String(o.id).padStart(4, '0')}` }),
    );
    const [p] = await inbox();
    assert.equal(p.match.kind, 'partial');
    const res = await cashier.json(
      await cashier.post(`/api/payments/${p.id}/confirm`, { orderId: o.id }),
    );
    assert.equal(res.result.allocatedKes, 100);
    assert.equal(res.result.balanceKes, 200);
    assert.equal(res.result.orderStatus, 'new');

    // The remainder arrives later and completes it.
    await ingest(
      sms({
        code: 'PART000002',
        amount: 200,
        ref: `D-${String(o.id).padStart(4, '0')}`,
        date: '10/3/26 at 11:00 AM',
      }),
    );
    const [p2] = await inbox();
    const res2 = await cashier.json(
      await cashier.post(`/api/payments/${p2.id}/confirm`, { orderId: o.id }),
    );
    assert.equal(res2.result.orderStatus, 'paid');
    const detail = await cashier.json(await cashier.get(`/api/orders/${o.id}`));
    assert.equal(detail.paidKes, 300);
    assert.equal(detail.payments.length, 2);
  });

  it('overpayment: pays the order off and leaves the excess visible until it is refunded', async () => {
    const { cashier, owner, mkOrder, ingest, inbox } = await setup();
    const o = await mkOrder();
    await ingest(
      sms({ code: 'OVER000001', amount: 350, ref: `D-${String(o.id).padStart(4, '0')}` }),
    );
    const [p] = await inbox();
    assert.equal(p.match.kind, 'overpay');
    const res = await cashier.json(
      await cashier.post(`/api/payments/${p.id}/confirm`, { orderId: o.id }),
    );
    assert.equal(res.result.allocatedKes, 300);
    assert.equal(res.result.excessKes, 50);

    const excess = (await cashier.json(await cashier.get('/api/payments?bucket=excess'))).payments;
    assert.equal(excess[0].unallocatedKes, 50);
    assert.equal(
      (await cashier.post(`/api/payments/${p.id}/refund`, { note: 'reversed' })).status,
      403,
      'only the owner refunds',
    );
    const refund = await owner.post(`/api/payments/${p.id}/refund`, {
      note: 'M-Pesa reversal QWE123',
    });
    assert.equal(refund.status, 201);
    assert.equal(
      (await cashier.json(await cashier.get('/api/payments?bucket=excess'))).payments.length,
      0,
    );
    const dash = await owner.json(await owner.get('/api/dashboard'));
    assert.equal(dash.takings.mpesaKes, 300, 'refunded money is not takings');
  });

  it('duplicate: the same transaction code is ignored on re-import', async () => {
    const { ingest, inbox } = await setup();
    const msg = sms({ code: 'DUPE000001', amount: 300 });
    assert.equal((await ingest(msg)).created.length, 1);
    const again = await ingest(msg);
    assert.equal(again.created.length, 0);
    assert.deepEqual(again.duplicates, ['DUPE000001']);
    assert.equal((await inbox()).length, 1);
  });

  it('double payment: same payer, same amount, minutes apart is flagged and needs an explicit yes', async () => {
    const { cashier, mkOrder, ingest, inbox } = await setup();
    const o = await mkOrder(1); // 150
    const ref = `D-${String(o.id).padStart(4, '0')}`;
    await ingest(
      sms({ code: 'TWICE00001', amount: 150, ref, date: '10/3/26 at 9:30 AM' }),
      sms({ code: 'TWICE00002', amount: 150, ref, date: '10/3/26 at 9:33 AM' }),
    );
    const items = await inbox();
    const second = items.find((p: { txCode: string }) => p.txCode === 'TWICE00002');
    const first = items.find((p: { txCode: string }) => p.txCode === 'TWICE00001');
    assert.equal(first.duplicateOfId, null);
    assert.equal(second.duplicateOfCode, 'TWICE00001');

    await cashier.post(`/api/payments/${first.id}/confirm`, { orderId: o.id });
    const blocked = await cashier.post(`/api/payments/${second.id}/confirm`, { orderId: o.id });
    assert.equal(blocked.status, 409);
    assert.equal((await cashier.json(blocked)).error.code, 'duplicate_unacknowledged');
    // The order is already paid, so even an acknowledged confirm has nowhere to go.
    const ack = await cashier.post(`/api/payments/${second.id}/confirm`, {
      orderId: o.id,
      acknowledgeDuplicate: true,
    });
    assert.equal(ack.status, 409);
    assert.equal((await cashier.json(ack)).error.code, 'order_already_paid');
    const after = (await inbox()).find((p: { txCode: string }) => p.txCode === 'TWICE00002');
    assert.equal(after.alreadyPaidOrderNumber, `D-${String(o.id).padStart(4, '0')}`);
  });

  it('unmatched payments wait in the inbox and only an owner can dismiss them', async () => {
    const { cashier, owner, ingest, inbox } = await setup();
    await ingest(
      sms({ code: 'LOST000001', amount: 777, phone: '0700000088', name: 'UNKNOWN PERSON' }),
    );
    const [p] = await inbox();
    assert.equal(p.match.kind, 'unmatched');
    assert.equal(
      (await cashier.post(`/api/payments/${p.id}/dismiss`, { reason: 'personal transfer' })).status,
      403,
    );
    assert.equal(
      (await owner.post(`/api/payments/${p.id}/dismiss`, { reason: 'personal transfer' })).status,
      200,
    );
    assert.equal((await inbox()).length, 0);
    assert.equal(
      (await owner.post(`/api/payments/${p.id}/dismiss`, { reason: 'again please' })).status,
      409,
    );
  });

  it('refuses to confirm money onto a cancelled or fully paid order, or for more than the payment holds', async () => {
    const { cashier, mkOrder, ingest, inbox } = await setup();
    const o = await mkOrder();
    await ingest(sms({ code: 'GUARD00001', amount: 300 }));
    const [p] = await inbox();
    assert.equal(
      (await cashier.post(`/api/payments/${p.id}/confirm`, { orderId: o.id, amountKes: 999 }))
        .status,
      400,
    );
    await cashier.post(`/api/orders/${o.id}/transition`, {
      to: 'cancelled',
      reason: 'Test cancel',
    });
    const res = await cashier.post(`/api/payments/${p.id}/confirm`, { orderId: o.id });
    assert.equal((await cashier.json(res)).error.code, 'order_cancelled');
  });

  it('imports a CSV statement idempotently and tells you what it could not read', async () => {
    const { cashier, inbox } = await setup();
    const csv = [
      'code,time,amount,phone,name,reference',
      'CSVAAAAAA1,2026-03-10 08:00,450,0700 000 004,TEST ONE,',
      'CSVAAAAAA2,2026-03-10 08:05,900,0700 000 005,TEST TWO,',
      'oops,x,y,,,',
    ].join('\n');
    const first = await cashier.json(await cashier.post('/api/payments/csv', { text: csv }));
    assert.equal(first.created.length, 2);
    assert.equal(first.failures.length, 1);
    const second = await cashier.json(await cashier.post('/api/payments/csv', { text: csv }));
    assert.equal(second.created.length, 0);
    assert.equal(second.duplicates.length, 2);
    assert.equal((await inbox()).length, 2);
  });

  it('a cashier recording an M-Pesa code that is already in the inbox reuses it instead of double counting', async () => {
    const { cashier, owner, mkOrder, ingest, inbox } = await setup();
    const o = await mkOrder();
    await ingest(sms({ code: 'REUSE00001', amount: 300 }));
    const res = await cashier.json(
      await cashier.post(`/api/orders/${o.id}/payments`, { method: 'mpesa', txCode: 'reuse00001' }),
    );
    assert.equal(res.status, 'paid');
    assert.equal(res.payments.length, 1);
    assert.equal((await inbox()).length, 0);
    const dash = await owner.json(await owner.get('/api/dashboard'));
    assert.equal(dash.takings.mpesaKes, 300);
  });

  it('refuses cash that exceeds the balance', async () => {
    const { cashier, mkOrder } = await setup();
    const o = await mkOrder();
    assert.equal(
      (await cashier.post(`/api/orders/${o.id}/payments`, { method: 'cash', amountKes: 500 }))
        .status,
      400,
    );
  });
});
