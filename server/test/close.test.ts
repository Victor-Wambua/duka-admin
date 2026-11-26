import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeClose } from '../../shared/close.js';
import { toCsv, parseCsv } from '../lib/csv.js';
import { addDays, dayBounds, dayKey, isDay } from '../lib/time.js';
import { makeEnv, sms, T0 } from './helpers.js';

describe('end-of-day arithmetic', () => {
  const base = {
    openingFloatKes: 5000,
    cashTakingsKes: 12_300,
    mpesaConfirmedKes: 40_000,
    mpesaPendingKes: 1500,
    mpesaDismissedKes: 500,
    countedCashKes: 17_300,
    countedMpesaKes: 42_000,
  };

  it('expected cash is float plus cash takings; expected M-Pesa is everything that arrived', () => {
    const r = computeClose(base);
    assert.equal(r.expectedCashKes, 17_300);
    assert.equal(r.expectedMpesaKes, 42_000);
    assert.equal(r.cashVarianceKes, 0);
    assert.equal(r.mpesaVarianceKes, 0);
  });

  it('variance is counted minus expected, so a shortfall is negative', () => {
    const short = computeClose({ ...base, countedCashKes: 17_150 });
    assert.equal(short.cashVarianceKes, -150);
    const over = computeClose({ ...base, countedMpesaKes: 42_040 });
    assert.equal(over.mpesaVarianceKes, 40);
  });

  it('handles an empty day', () => {
    const r = computeClose({
      openingFloatKes: 0,
      cashTakingsKes: 0,
      mpesaConfirmedKes: 0,
      mpesaPendingKes: 0,
      mpesaDismissedKes: 0,
      countedCashKes: 0,
      countedMpesaKes: 0,
    });
    assert.deepEqual(r, {
      expectedCashKes: 0,
      expectedMpesaKes: 0,
      cashVarianceKes: 0,
      mpesaVarianceKes: 0,
    });
  });
});

describe('daily close (API)', () => {
  async function day() {
    const env = await makeEnv();
    const owner = await env.login('owner');
    const cashier = await env.login('cashier');
    // KES 600 cash sale, KES 300 M-Pesa sale confirmed, KES 450 M-Pesa still pending.
    await cashier.post('/api/orders', {
      customer: { name: 'Cash Buyer' },
      channel: 'walkin',
      deliveryMethod: 'pickup',
      items: [{ variantId: env.variants['UNGA-2'], qty: 4 }],
      payNow: { method: 'cash' },
    });
    const o2 = await cashier.json(
      await cashier.post('/api/orders', {
        customer: { name: 'Mpesa Buyer', phone: '0700000031' },
        channel: 'whatsapp',
        deliveryMethod: 'pickup',
        items: [{ variantId: env.variants['UNGA-2'], qty: 2 }],
      }),
    );
    await cashier.post('/api/payments/sms', {
      text: [
        sms({ code: 'CLOSE00001', amount: 300, ref: `D-000${o2.id}`, phone: '0700000031' }),
        sms({ code: 'CLOSE00002', amount: 450, phone: '0700000032' }),
      ].join('\n'),
    });
    const inbox = (await cashier.json(await cashier.get('/api/payments?bucket=inbox'))).payments;
    await cashier.post(
      `/api/payments/${inbox.find((p: { txCode: string }) => p.txCode === 'CLOSE00001').id}/confirm`,
      { orderId: o2.id },
    );
    return { env, owner, cashier };
  }

  it('summarises the day by method and counts what is still unmatched', async () => {
    const { owner } = await day();
    const view = await owner.json(await owner.get('/api/reports/close?day=2026-03-10'));
    assert.equal(view.figures.cashKes, 600);
    assert.equal(view.figures.mpesaConfirmedKes, 300);
    assert.equal(view.figures.mpesaPendingKes, 450);
    assert.equal(view.figures.pendingPayments, 1);
    assert.equal(view.figures.salesKes, 900);
    assert.equal(view.close, null);
  });

  it('closes with zero variance and no note, and the close is final', async () => {
    const { owner } = await day();
    const res = await owner.post('/api/reports/close', {
      day: '2026-03-10',
      openingFloatKes: 5000,
      countedCashKes: 5600,
      countedMpesaKes: 750,
    });
    assert.equal(res.status, 201);
    const body = await owner.json(res);
    assert.equal(body.close.cashVarianceKes, 0);
    assert.equal(body.close.mpesaVarianceKes, 0);
    assert.equal(body.close.pendingPayments, 1);
    const again = await owner.post('/api/reports/close', {
      day: '2026-03-10',
      openingFloatKes: 5000,
      countedCashKes: 1,
      countedMpesaKes: 1,
      note: 'redo',
    });
    assert.equal(again.status, 409);
    assert.equal((await owner.json(again)).error.code, 'already_closed');
  });

  it('demands an explanation when counted and expected differ', async () => {
    const { owner } = await day();
    const noNote = await owner.post('/api/reports/close', {
      day: '2026-03-10',
      openingFloatKes: 5000,
      countedCashKes: 5550,
      countedMpesaKes: 750,
    });
    assert.equal(noNote.status, 400);
    const ok = await owner.post('/api/reports/close', {
      day: '2026-03-10',
      openingFloatKes: 5000,
      countedCashKes: 5550,
      countedMpesaKes: 750,
      note: 'Change given wrongly at lunch',
    });
    assert.equal(ok.status, 201);
    assert.equal((await owner.json(ok)).close.cashVarianceKes, -50);
  });

  it('refuses to close a day that has not happened, and rejects malformed days', async () => {
    const { owner } = await day();
    const future = await owner.post('/api/reports/close', {
      day: '2026-03-11',
      openingFloatKes: 0,
      countedCashKes: 0,
      countedMpesaKes: 0,
    });
    assert.equal(future.status, 400);
    assert.equal(
      (
        await owner.post('/api/reports/close', {
          day: 'tomorrow',
          openingFloatKes: 0,
          countedCashKes: 0,
          countedMpesaKes: 0,
        })
      ).status,
      400,
    );
  });

  it('shows drift when money moves after the close', async () => {
    const { env, owner, cashier } = await day();
    await owner.post('/api/reports/close', {
      day: '2026-03-10',
      openingFloatKes: 5000,
      countedCashKes: 5600,
      countedMpesaKes: 750,
    });
    env.clock.t += 60 * 60_000; // still 10 March
    await cashier.post('/api/orders', {
      customer: { name: 'Late Buyer' },
      channel: 'walkin',
      deliveryMethod: 'pickup',
      items: [{ variantId: env.variants['SOAP-1'], qty: 1 }],
      payNow: { method: 'cash' },
    });
    const view = await owner.json(await owner.get('/api/reports/close?day=2026-03-10'));
    assert.deepEqual(view.drift, { cashKes: 90, mpesaKes: 0 });
    assert.equal(view.close.expectedCashKes, 5600, 'the snapshot itself never changes');
  });

  it('exports CSV with the right shape and refuses a bad range', async () => {
    const { owner } = await day();
    const res = await owner.get('/api/reports/export/sales?from=2026-03-09&to=2026-03-10');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/csv/);
    assert.match(
      res.headers.get('content-disposition') ?? '',
      /duka-sales-2026-03-09_to_2026-03-10\.csv/,
    );
    const rows = parseCsv(await res.text());
    assert.deepEqual(rows[0], ['day', 'orders', 'sales_kes', 'cash_kes', 'mpesa_kes']);
    assert.deepEqual(rows[2], ['2026-03-10', '2', '900', '600', '300']);
    assert.equal(
      (await owner.get('/api/reports/export/sales?from=2026-03-10&to=2026-03-01')).status,
      400,
    );
    assert.equal((await owner.get('/api/reports/export/nope')).status, 400);
  });
});

describe('csv and time helpers', () => {
  it('neutralises spreadsheet formulas in text cells but leaves numbers alone', () => {
    const out = toCsv(
      ['name', 'amount'],
      [
        ['=HYPERLINK("http://x")', -5],
        ['+254700', 10],
        ['@SUM(A1)', 1],
        ['Plain, with comma', 2],
      ],
    );
    const rows = parseCsv(out);
    assert.equal(rows[1]?.[0], `'=HYPERLINK("http://x")`);
    assert.equal(rows[1]?.[1], '-5');
    assert.equal(rows[2]?.[0], "'+254700");
    assert.equal(rows[3]?.[0], "'@SUM(A1)");
    assert.equal(rows[4]?.[0], 'Plain, with comma');
  });

  it('round-trips quotes, commas and newlines', () => {
    const rows = [['a "quoted" b', 'line1\nline2', 'x,y']];
    assert.deepEqual(parseCsv(toCsv(['1', '2', '3'], rows))[1], rows[0]);
  });

  it('computes Nairobi days at a fixed UTC+3 offset', () => {
    assert.equal(dayKey(Date.parse('2026-03-10T21:30:00Z'), 180), '2026-03-11');
    assert.equal(dayKey(T0, 180), '2026-03-10');
    const [s, e] = dayBounds('2026-03-10', 180);
    assert.equal(s, Date.parse('2026-03-09T21:00:00Z'));
    assert.equal(e - s, 86_400_000);
    assert.equal(addDays('2026-02-28', 1), '2026-03-01');
    assert.equal(isDay('2026-02-30'), false);
  });
});
