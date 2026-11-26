import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { all } from '../db/connection.js';
import {
  adjustStock,
  appendLedger,
  ledgerFor,
  onHand,
  receiveStock,
  stockTake,
} from '../domain/stock.js';
import { makeEnv } from './helpers.js';

/** Small deterministic PRNG so the property-style test is repeatable. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

describe('stock ledger', () => {
  it('derives on-hand from the ledger and nothing else', async () => {
    const env = await makeEnv();
    const ctx = env.ctx();
    const v = env.variants['SUG-1'] as number;
    assert.equal(onHand(env.db, v), 30);
    receiveStock(ctx, v, 20, 175, 'Delivery');
    adjustStock(ctx, v, -3, 'Damaged in storage');
    assert.equal(onHand(env.db, v), 47);
    const entries = ledgerFor(ctx, v);
    assert.deepEqual(entries.map((e) => e.kind).reverse(), ['receive', 'receive', 'adjustment']);
    assert.equal(entries[0]?.balance, 47);
    assert.equal(
      entries.reduce((s, e) => s + e.qtyDelta, 0),
      47,
    );
  });

  it('is append-only: updates and deletes are refused by the database itself', async () => {
    const env = await makeEnv();
    const owner = await env.login('owner');
    await owner.post('/api/orders', {
      customer: { name: 'Test Buyer' },
      channel: 'walkin',
      deliveryMethod: 'pickup',
      items: [{ variantId: env.variants['SOAP-1'], qty: 1 }],
      payNow: { method: 'cash' },
    });
    assert.throws(() => env.db.exec('UPDATE stock_ledger SET qty_delta = 999'), /append-only/);
    assert.throws(() => env.db.exec('DELETE FROM stock_ledger'), /append-only/);
    assert.throws(() => env.db.exec("UPDATE audit_log SET action = 'x'"), /append-only/);
    assert.throws(() => env.db.exec('DELETE FROM payment_allocations'), /append-only/);
  });

  it('keeps movement signs honest: a sale cannot add stock, a receipt cannot remove it', async () => {
    const env = await makeEnv();
    const v = env.variants['SUG-1'] as number;
    assert.throws(
      () =>
        env.db
          .prepare(
            "INSERT INTO stock_ledger (variant_id, kind, qty_delta, created_at) VALUES (?, 'sale', 5, 0)",
          )
          .run(v),
      /CHECK/,
    );
    assert.throws(
      () =>
        env.db
          .prepare(
            "INSERT INTO stock_ledger (variant_id, kind, qty_delta, created_at) VALUES (?, 'receive', -5, 0)",
          )
          .run(v),
      /CHECK/,
    );
    assert.throws(
      () => appendLedger(env.ctx(), { variantId: v, kind: 'adjustment', qtyDelta: 0 }),
      /non-zero/,
    );
  });

  it('never goes negative unless the variant allows back-orders', async () => {
    const env = await makeEnv();
    const ctx = env.ctx();
    const v = env.variants['OIL-1'] as number; // 8 on hand
    assert.throws(
      () => adjustStock(ctx, v, -9, 'Count was wrong'),
      (e: { code?: string }) => e.code === 'insufficient_stock',
    );
    assert.equal(onHand(env.db, v), 8);

    const owner = await env.login('owner');
    await owner.patch(`/api/variants/${v}`, { allowNegative: true });
    adjustStock(ctx, v, -9, 'Sold ahead of delivery');
    assert.equal(onHand(env.db, v), -1);
  });

  it('refuses an order that would oversell and reports every short line', async () => {
    const env = await makeEnv();
    const owner = await env.login('owner');
    const res = await owner.post('/api/orders', {
      customer: { name: 'Test Buyer' },
      channel: 'walkin',
      deliveryMethod: 'pickup',
      items: [
        { variantId: env.variants['OIL-1'], qty: 9 },
        { variantId: env.variants['UNGA-2'], qty: 1 },
      ],
    });
    assert.equal(res.status, 409);
    const body = await owner.json(res);
    assert.equal(body.error.code, 'insufficient_stock');
    assert.equal(body.error.details.length, 1);
    assert.equal(onHand(env.db, env.variants['OIL-1'] as number), 8, 'nothing was reserved');
    assert.equal(
      onHand(env.db, env.variants['UNGA-2'] as number),
      50,
      'the whole order rolled back',
    );
  });

  it('requires a reason for every adjustment', async () => {
    const env = await makeEnv();
    const owner = await env.login('owner');
    const v = env.variants['SOAP-1'];
    assert.equal((await owner.post(`/api/variants/${v}/adjust`, { delta: -2 })).status, 400);
    assert.equal(
      (await owner.post(`/api/variants/${v}/adjust`, { delta: -2, reason: '  ' })).status,
      400,
    );
    assert.equal(
      (await owner.post(`/api/variants/${v}/adjust`, { delta: 0, reason: 'nothing' })).status,
      400,
    );
    assert.equal(
      (await owner.post(`/api/variants/${v}/adjust`, { delta: -2, reason: 'Shop-soiled' })).status,
      201,
    );
  });

  it('stock-take records only the difference, and nothing when the count matches', async () => {
    const env = await makeEnv();
    const ctx = env.ctx();
    const v = env.variants['SOAP-1'] as number; // 100
    const same = stockTake(ctx, v, 100, undefined);
    assert.equal(same.delta, 0);
    assert.equal(same.ledgerId, null);
    const short = stockTake(ctx, v, 96, undefined);
    assert.equal(short.delta, -4);
    assert.equal(onHand(env.db, v), 96);
    const last = ledgerFor(ctx, v, 1)[0];
    assert.equal(last?.kind, 'stocktake');
    assert.match(last?.reason ?? '', /counted 96, ledger said 100/);
  });

  it('holds the invariant under a long random mix of movements', async () => {
    const env = await makeEnv();
    const ctx = env.ctx();
    const v = env.variants['UNGA-2'] as number;
    const rand = rng(42);
    let model = onHand(env.db, v);
    let applied = 0;
    for (let i = 0; i < 400; i++) {
      const roll = rand();
      try {
        if (roll < 0.3) {
          const q = 1 + Math.floor(rand() * 20);
          receiveStock(ctx, v, q, undefined, undefined);
          model += q;
        } else if (roll < 0.8) {
          const q = 1 + Math.floor(rand() * 15);
          appendLedger(ctx, { variantId: v, kind: 'sale', qtyDelta: -q });
          model -= q;
        } else if (roll < 0.9) {
          const d = Math.floor(rand() * 11) - 5 || 1;
          adjustStock(ctx, v, d, 'Random correction');
          model += d;
        } else {
          const counted = Math.floor(rand() * 60);
          stockTake(ctx, v, counted, undefined);
          model = counted;
        }
        applied++;
      } catch (e) {
        assert.equal((e as { code?: string }).code, 'insufficient_stock');
      }
      assert.ok(onHand(env.db, v) >= 0, 'never negative');
      assert.equal(onHand(env.db, v), model, `after step ${i}`);
    }
    assert.ok(applied > 200);
    const rows = all<{ s: number }>(
      env.db,
      'SELECT SUM(qty_delta) AS s FROM stock_ledger WHERE variant_id = ?',
      v,
    );
    assert.equal(rows[0]?.s, model);
    assert.equal(ledgerFor(ctx, v, 1)[0]?.balance, model);
  });

  it('cashiers can read stock but cost prices stay hidden from them', async () => {
    const env = await makeEnv();
    const owner = await env.login('owner');
    const cashier = await env.login('cashier');
    const o = (await owner.json(await owner.get('/api/products'))).products[0].variants[0];
    const c = (await cashier.json(await cashier.get('/api/products'))).products[0].variants[0];
    assert.equal(typeof o.costKes, 'number');
    assert.equal(c.costKes, null);
  });
});
