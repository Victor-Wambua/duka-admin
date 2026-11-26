import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ORDER_STATUSES } from '../../shared/constants.js';
import { allowedTransitions, canTransition, dispatchStatus } from '../../shared/transitions.js';
import { makeEnv } from './helpers.js';

const newOrder = (
  env: Awaited<ReturnType<typeof makeEnv>>,
  over: Record<string, unknown> = {},
) => ({
  customer: { name: 'Achieng Test', phone: '0700 000 010' },
  channel: 'whatsapp',
  deliveryMethod: 'delivery',
  address: 'Gate 4, Test Estate',
  deliveryFeeKes: 100,
  items: [{ variantId: env.variants['UNGA-2'], qty: 2 }],
  ...over,
});

describe('order state machine (pure)', () => {
  it('offers exactly the documented moves', () => {
    assert.deepEqual(allowedTransitions('new', 'delivery'), ['paid', 'cancelled']);
    assert.deepEqual(allowedTransitions('paid', 'pickup'), ['packed', 'cancelled']);
    assert.deepEqual(allowedTransitions('packed', 'delivery'), ['out_for_delivery', 'cancelled']);
    assert.deepEqual(allowedTransitions('packed', 'pickup'), ['ready_for_pickup', 'cancelled']);
    assert.deepEqual(allowedTransitions('completed', 'delivery'), []);
    assert.deepEqual(allowedTransitions('cancelled', 'pickup'), []);
  });

  it('never allows skipping a stage or leaving a terminal state', () => {
    for (const from of ORDER_STATUSES) {
      for (const to of ORDER_STATUSES) {
        const ok = canTransition(from, to, 'delivery');
        if (from === 'completed' || from === 'cancelled')
          assert.equal(ok, false, `${from} -> ${to}`);
        if (from === to) assert.equal(ok, false, `${from} -> ${to}`);
      }
    }
    assert.equal(canTransition('new', 'packed', 'delivery'), false);
    assert.equal(canTransition('paid', 'completed', 'delivery'), false);
    assert.equal(canTransition('packed', 'ready_for_pickup', 'delivery'), false);
    assert.equal(canTransition('packed', 'out_for_delivery', 'pickup'), false);
    assert.equal(dispatchStatus('pickup'), 'ready_for_pickup');
  });
});

describe('order state machine (API)', () => {
  it('walks a delivery order from new to completed, recording who did each step', async () => {
    const env = await makeEnv();
    const owner = await env.login('owner');
    const cashier = await env.login('cashier');
    const packer = await env.login('packer');

    const created = await cashier.json(await cashier.post('/api/orders', newOrder(env)));
    assert.equal(created.status, 'new');
    assert.equal(created.totalKes, 2 * 150 + 100);
    assert.equal(created.balanceKes, 400);

    // Paying in full moves it to paid on its own.
    const paid = await cashier.json(
      await cashier.post(`/api/orders/${created.id}/payments`, { method: 'cash' }),
    );
    assert.equal(paid.status, 'paid');
    assert.equal(paid.balanceKes, 0);

    const steps: [typeof packer, string][] = [
      [packer, 'packed'],
      [packer, 'out_for_delivery'],
      [packer, 'completed'],
    ];
    for (const [who, to] of steps) {
      const res = await who.post(`/api/orders/${created.id}/transition`, { to });
      assert.equal(res.status, 200, `to ${to}`);
    }
    const detail = await owner.json(await owner.get(`/api/orders/${created.id}`));
    assert.equal(detail.status, 'completed');
    const who = detail.timeline.map(
      (t: { action: string; staffName: string }) => `${t.action}:${t.staffName}`,
    );
    assert.ok(who.includes('order.created:Caleb Cashier'));
    assert.ok(who.includes('order.status:Pita Packer'));
    assert.equal(
      detail.timeline.filter((t: { action: string }) => t.action === 'order.status').length,
      4,
    );
  });

  it('rejects invalid transitions with 409 and leaves the order untouched', async () => {
    const env = await makeEnv();
    const cashier = await env.login('cashier');
    const o = await cashier.json(await cashier.post('/api/orders', newOrder(env)));

    for (const to of ['packed', 'out_for_delivery', 'completed', 'new']) {
      const res = await cashier.post(`/api/orders/${o.id}/transition`, { to });
      assert.equal(res.status, 409, `new -> ${to}`);
      assert.equal((await cashier.json(res)).error.code, 'invalid_transition');
    }
    assert.equal((await cashier.json(await cashier.get(`/api/orders/${o.id}`))).status, 'new');
  });

  it('will not mark an unpaid order as paid by hand', async () => {
    const env = await makeEnv();
    const cashier = await env.login('cashier');
    const o = await cashier.json(await cashier.post('/api/orders', newOrder(env)));
    const res = await cashier.post(`/api/orders/${o.id}/transition`, { to: 'paid' });
    assert.equal(res.status, 409);
    assert.equal((await cashier.json(res)).error.code, 'balance_outstanding');
  });

  it('keeps pickup and delivery paths apart', async () => {
    const env = await makeEnv();
    const owner = await env.login('owner');
    const o = await owner.json(
      await owner.post(
        '/api/orders',
        newOrder(env, { deliveryMethod: 'pickup', payNow: { method: 'cash' } }),
      ),
    );
    assert.equal(o.status, 'paid');
    assert.equal(o.totalKes, 300);
    await owner.post(`/api/orders/${o.id}/transition`, { to: 'packed' });
    assert.equal(
      (await owner.post(`/api/orders/${o.id}/transition`, { to: 'out_for_delivery' })).status,
      409,
    );
    assert.equal(
      (await owner.post(`/api/orders/${o.id}/transition`, { to: 'ready_for_pickup' })).status,
      200,
    );
  });

  it('rejects a stale board: the client says "from packed" but the order has moved on', async () => {
    const env = await makeEnv();
    const owner = await env.login('owner');
    const o = await owner.json(
      await owner.post('/api/orders', newOrder(env, { payNow: { method: 'cash' } })),
    );
    const res = await owner.post(`/api/orders/${o.id}/transition`, { to: 'packed', from: 'new' });
    assert.equal(res.status, 409);
    assert.equal((await owner.json(res)).error.code, 'stale_status');
  });

  it('requires a reason to cancel, then puts stock back and releases the money', async () => {
    const env = await makeEnv();
    const owner = await env.login('owner');
    const sku = env.variants['UNGA-2'];
    const stock = async () =>
      (await owner.json(await owner.get('/api/products'))).products
        .flatMap((p: { variants: { id: number; onHand: number }[] }) => p.variants)
        .find((v: { id: number }) => v.id === sku).onHand;
    const before = await stock();
    const o = await owner.json(
      await owner.post('/api/orders', newOrder(env, { payNow: { method: 'cash' } })),
    );
    assert.equal(await stock(), before - 2);

    assert.equal(
      (await owner.post(`/api/orders/${o.id}/transition`, { to: 'cancelled' })).status,
      400,
    );
    const res = await owner.post(`/api/orders/${o.id}/transition`, {
      to: 'cancelled',
      reason: 'Customer changed mind',
    });
    assert.equal(res.status, 200);
    assert.equal(await stock(), before);

    const excess = (await owner.json(await owner.get('/api/payments?bucket=excess'))).payments;
    assert.equal(excess.length, 1);
    assert.equal(excess[0].unallocatedKes, 400);
    assert.equal(excess[0].allocatedKes, 0);
  });

  it('snapshots prices: changing a price later does not rewrite old orders', async () => {
    const env = await makeEnv();
    const owner = await env.login('owner');
    const o = await owner.json(await owner.post('/api/orders', newOrder(env)));
    assert.equal(
      (await owner.patch(`/api/variants/${env.variants['UNGA-2']}`, { priceKes: 999 })).status,
      200,
    );
    const detail = await owner.json(await owner.get(`/api/orders/${o.id}`));
    assert.equal(detail.items[0].unitPriceKes, 150);
    assert.equal(detail.totalKes, 400);
    const next = await owner.json(await owner.post('/api/orders', newOrder(env)));
    assert.equal(next.items[0].unitPriceKes, 999);
  });

  it('validates input at the boundary', async () => {
    const env = await makeEnv();
    const owner = await env.login('owner');
    assert.equal((await owner.post('/api/orders', newOrder(env, { items: [] }))).status, 400);
    assert.equal(
      (await owner.post('/api/orders', newOrder(env, { items: [{ variantId: 1, qty: 1.5 }] })))
        .status,
      400,
    );
    assert.equal((await owner.post('/api/orders', newOrder(env, { address: '' }))).status, 400);
    assert.equal(
      (await owner.post('/api/orders', newOrder(env, { customer: { name: 'X', phone: '12' } })))
        .status,
      400,
    );
    assert.equal(
      (await owner.post('/api/orders', newOrder(env, { items: [{ variantId: 9999, qty: 1 }] })))
        .status,
      404,
    );
  });
});
