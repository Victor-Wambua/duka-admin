import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Role } from '../../shared/constants.js';
import { can, PERMISSIONS, ROLE_PERMISSIONS } from '../../shared/permissions.js';
import type { TestEnv } from './helpers.js';
import { makeEnv, sms } from './helpers.js';

const ROLES: Role[] = ['owner', 'cashier', 'packer'];

interface Row {
  name: string;
  method: 'GET' | 'POST' | 'PATCH';
  path: (e: TestEnv) => string;
  body?: (e: TestEnv) => unknown;
  allowed: Role[];
}

const v = (sku: string) => (e: TestEnv) => e.variants[sku] as number;

const MATRIX: Row[] = [
  { name: 'dashboard', method: 'GET', path: () => '/api/dashboard', allowed: ['owner', 'cashier'] },
  { name: 'list orders', method: 'GET', path: () => '/api/orders', allowed: ['owner', 'cashier'] },
  {
    name: 'order board',
    method: 'GET',
    path: () => '/api/orders/board',
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'order detail',
    method: 'GET',
    path: () => '/api/orders/1',
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'create order',
    method: 'POST',
    path: () => '/api/orders',
    body: (e) => ({
      customer: { name: 'Matrix Buyer' },
      channel: 'walkin',
      deliveryMethod: 'pickup',
      items: [{ variantId: v('SOAP-1')(e), qty: 1 }],
    }),
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'cancel unpaid order',
    method: 'POST',
    path: () => '/api/orders/1/transition',
    body: () => ({ to: 'cancelled', reason: 'matrix test' }),
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'record cash payment',
    method: 'POST',
    path: () => '/api/orders/1/payments',
    body: () => ({ method: 'cash' }),
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'packing queue',
    method: 'GET',
    path: () => '/api/packing',
    allowed: ['owner', 'cashier', 'packer'],
  },
  {
    name: 'list products',
    method: 'GET',
    path: () => '/api/products',
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'create product',
    method: 'POST',
    path: () => '/api/products',
    body: () => ({
      name: 'Matrix item',
      category: 'Test',
      variants: [{ sku: 'MX-1', label: '', priceKes: 10, costKes: 5, reorderLevel: 1 }],
    }),
    allowed: ['owner'],
  },
  {
    name: 'stock ledger',
    method: 'GET',
    path: (e) => `/api/variants/${v('SUG-1')(e)}/ledger`,
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'edit variant',
    method: 'PATCH',
    path: (e) => `/api/variants/${v('SUG-1')(e)}`,
    body: () => ({ priceKes: 210 }),
    allowed: ['owner'],
  },
  {
    name: 'receive stock',
    method: 'POST',
    path: (e) => `/api/variants/${v('SUG-1')(e)}/receive`,
    body: () => ({ qty: 5 }),
    allowed: ['owner'],
  },
  {
    name: 'adjust stock',
    method: 'POST',
    path: (e) => `/api/variants/${v('SUG-1')(e)}/adjust`,
    body: () => ({ delta: -1, reason: 'matrix test' }),
    allowed: ['owner'],
  },
  {
    name: 'stock-take',
    method: 'POST',
    path: (e) => `/api/variants/${v('SUG-1')(e)}/stocktake`,
    body: () => ({ counted: 10 }),
    allowed: ['owner'],
  },
  {
    name: 'payments inbox',
    method: 'GET',
    path: () => '/api/payments',
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'paste SMS',
    method: 'POST',
    path: () => '/api/payments/sms',
    body: () => ({ text: sms({ code: 'MATRIX0001', amount: 123 }) }),
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'import CSV',
    method: 'POST',
    path: () => '/api/payments/csv',
    body: () => ({ text: 'code,time,amount\nMATRIX0002,2026-03-10 08:00,50' }),
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'confirm payment',
    method: 'POST',
    path: () => '/api/payments/1/confirm',
    body: () => ({ orderId: 1 }),
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'dismiss payment',
    method: 'POST',
    path: () => '/api/payments/1/dismiss',
    body: () => ({ reason: 'matrix test' }),
    allowed: ['owner'],
  },
  {
    name: 'refund excess',
    method: 'POST',
    path: () => '/api/payments/1/refund',
    body: () => ({ note: 'matrix test' }),
    allowed: ['owner'],
  },
  {
    name: 'list customers',
    method: 'GET',
    path: () => '/api/customers',
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'customer detail',
    method: 'GET',
    path: () => '/api/customers/1',
    allowed: ['owner', 'cashier'],
  },
  {
    name: 'create customer',
    method: 'POST',
    path: () => '/api/customers',
    body: () => ({ name: 'Matrix Person' }),
    allowed: ['owner', 'cashier'],
  },
  { name: 'daily close view', method: 'GET', path: () => '/api/reports/close', allowed: ['owner'] },
  { name: 'close history', method: 'GET', path: () => '/api/reports/closes', allowed: ['owner'] },
  {
    name: 'export orders',
    method: 'GET',
    path: () => '/api/reports/export/orders',
    allowed: ['owner'],
  },
  {
    name: 'export payments',
    method: 'GET',
    path: () => '/api/reports/export/payments',
    allowed: ['owner'],
  },
  {
    name: 'export stock ledger',
    method: 'GET',
    path: () => '/api/reports/export/ledger',
    allowed: ['owner'],
  },
  {
    name: 'perform daily close',
    method: 'POST',
    path: () => '/api/reports/close',
    body: () => ({ day: '2026-03-10', openingFloatKes: 0, countedCashKes: 0, countedMpesaKes: 0 }),
    allowed: ['owner'],
  },
];

/** A fresh world per request so one row's side effects never change another row's answer. */
async function world() {
  const env = await makeEnv();
  const cashier = await env.login('cashier');
  await cashier.post('/api/orders', {
    customer: { name: 'Seed Customer', phone: '0700 000 020' },
    channel: 'whatsapp',
    deliveryMethod: 'pickup',
    items: [{ variantId: env.variants['UNGA-2'], qty: 2 }],
  });
  await cashier.post('/api/payments/sms', {
    text: sms({ code: 'SEEDPAY001', amount: 300, ref: 'D-0001' }),
  });
  return env;
}

describe('role permission matrix (enforced on the server)', () => {
  for (const row of MATRIX) {
    for (const role of ROLES) {
      const allowed = row.allowed.includes(role);
      it(`${role} ${allowed ? 'may' : 'may not'} ${row.name}`, async () => {
        const env = await world();
        const client = await env.login(role);
        const res = await client.call(row.method, row.path(env), row.body?.(env));
        if (allowed) {
          assert.notEqual(res.status, 403, `${role} was wrongly blocked (${res.status})`);
          assert.notEqual(res.status, 401);
        } else {
          assert.equal(res.status, 403, `${role} should be blocked, got ${res.status}`);
        }
      });
    }
  }

  it('the matrix matches the declared permission table', () => {
    for (const role of ROLES) {
      const granted = PERMISSIONS.filter((p) => can(role, p));
      assert.deepEqual([...granted].sort(), [...ROLE_PERMISSIONS[role]].sort());
    }
    assert.equal(can('cashier', 'inventory:write'), false);
    assert.equal(can('cashier', 'reports:read'), false);
    assert.deepEqual([...ROLE_PERMISSIONS.packer].sort(), ['orders:fulfil', 'packing:view']);
  });
});

describe('role rules that depend on the move, not just the endpoint', () => {
  async function paidOrder() {
    const env = await makeEnv();
    const owner = await env.login('owner');
    const o = await owner.json(
      await owner.post('/api/orders', {
        customer: { name: 'Paid Customer' },
        channel: 'walkin',
        deliveryMethod: 'pickup',
        items: [{ variantId: env.variants['UNGA-2'], qty: 1 }],
        payNow: { method: 'cash' },
      }),
    );
    return { env, owner, id: o.id as number };
  }

  it('only the owner can cancel an order that has been paid', async () => {
    const { env, owner, id } = await paidOrder();
    const cashier = await env.login('cashier');
    const packer = await env.login('packer');
    assert.equal(
      (await cashier.post(`/api/orders/${id}/transition`, { to: 'cancelled', reason: 'no' }))
        .status,
      403,
    );
    assert.equal(
      (await packer.post(`/api/orders/${id}/transition`, { to: 'cancelled', reason: 'no' })).status,
      403,
    );
    assert.equal(
      (
        await owner.post(`/api/orders/${id}/transition`, {
          to: 'cancelled',
          reason: 'Customer refunded',
        })
      ).status,
      200,
    );
  });

  it('a packer can pack and dispatch but cannot take money or mark an order paid', async () => {
    const { env, id } = await paidOrder();
    const packer = await env.login('packer');
    assert.equal((await packer.post(`/api/orders/${id}/payments`, { method: 'cash' })).status, 403);
    assert.equal((await packer.post(`/api/orders/${id}/transition`, { to: 'paid' })).status, 403);
    assert.equal((await packer.post(`/api/orders/${id}/transition`, { to: 'packed' })).status, 200);
  });

  it('what a packer sees contains no prices, payments or phone numbers', async () => {
    const { env, id } = await paidOrder();
    const packer = await env.login('packer');
    const { orders } = await packer.json(await packer.get('/api/packing'));
    assert.equal(orders.length, 1);
    const text = JSON.stringify(orders[0]);
    for (const leaked of [
      'totalKes',
      'priceKes',
      'unitPriceKes',
      'paidKes',
      'phone',
      'txCode',
      'balanceKes',
    ]) {
      assert.ok(!text.includes(leaked), `packer payload leaks ${leaked}`);
    }
    assert.equal(orders[0].id, id);
    // And the packer cannot reach the order detail that does have them.
    assert.equal((await packer.get(`/api/orders/${id}`)).status, 403);
    const moved = await packer.json(
      await packer.post(`/api/orders/${id}/transition`, { to: 'packed' }),
    );
    assert.deepEqual(Object.keys(moved).sort(), ['id', 'status']);
  });
});

describe('request protections', () => {
  it('rejects every protected route without a session', async () => {
    const env = await world();
    for (const row of MATRIX) {
      const res = await env.anon(row.method, row.path(env), row.body?.(env));
      assert.equal(res.status, 401, row.name);
    }
  });

  it('requires the CSRF token on state-changing requests', async () => {
    const env = await world();
    const owner = await env.login('owner');
    const url = `/api/variants/${env.variants['SUG-1']}/receive`;
    const noToken = await env.anon('POST', url, { qty: 1 }, { cookie: owner.cookie });
    assert.equal(noToken.status, 403);
    const wrong = await env.anon(
      'POST',
      url,
      { qty: 1 },
      { cookie: owner.cookie, 'x-csrf-token': 'nope' },
    );
    assert.equal(wrong.status, 403);
    const ok = await owner.post(url, { qty: 1 });
    assert.equal(ok.status, 201);
    // Reads need no token.
    assert.equal(
      (await env.anon('GET', '/api/products', undefined, { cookie: owner.cookie })).status,
      200,
    );
  });

  it('blocks cross-origin writes even with a valid token', async () => {
    const env = await world();
    const owner = await env.login('owner');
    const res = await owner.call(
      'POST',
      `/api/variants/${env.variants['SUG-1']}/receive`,
      { qty: 1 },
      {
        origin: 'https://evil.example',
        host: 'duka.local',
      },
    );
    assert.equal(res.status, 403);
    const same = await owner.call(
      'POST',
      `/api/variants/${env.variants['SUG-1']}/receive`,
      { qty: 1 },
      {
        origin: 'http://duka.local',
        host: 'duka.local',
      },
    );
    assert.equal(same.status, 201);
  });

  it('sends security headers and never caches API responses', async () => {
    const env = await world();
    const res = await env.anon('GET', '/api/health');
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.match(res.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });
});
