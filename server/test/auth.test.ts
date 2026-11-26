import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { SESSION_TTL_MS } from '../auth/sessions.js';
import { get } from '../db/connection.js';
import { makeEnv, PASSWORD } from './helpers.js';

describe('passwords', () => {
  it('hashes with scrypt, salts every hash, and verifies', async () => {
    const a = hashPassword('correct horse', { N: 1024, r: 8, p: 1 });
    const b = hashPassword('correct horse', { N: 1024, r: 8, p: 1 });
    assert.match(a, /^scrypt\$1024\$8\$1\$/);
    assert.notEqual(a, b);
    assert.equal(await verifyPassword('correct horse', a), true);
    assert.equal(await verifyPassword('wrong horse', a), false);
    assert.equal(await verifyPassword('x', 'not-a-hash'), false);
  });
});

describe('sessions and login', () => {
  it('sets an httpOnly, SameSite=Lax cookie and stores only a hash of the token', async () => {
    const env = await makeEnv();
    const res = await env.anon('POST', '/api/auth/login', {
      username: 'owner',
      password: PASSWORD,
    });
    assert.equal(res.status, 200);
    const setCookie = res.headers.getSetCookie()[0] ?? '';
    assert.match(setCookie, /^duka_sid=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    assert.doesNotMatch(setCookie, /Secure/i, 'Secure is opt-in for HTTPS deployments');
    const token = /duka_sid=([^;]+)/.exec(setCookie)?.[1] as string;
    const stored = get<{ token_hash: string }>(env.db, 'SELECT token_hash FROM sessions');
    assert.ok(stored && stored.token_hash !== token && !stored.token_hash.includes(token));
    const body = (await res.json()) as {
      user: { role: string; permissions: string[] };
      csrfToken: string;
    };
    assert.equal(body.user.role, 'owner');
    assert.ok(body.csrfToken.length > 20);
    assert.ok(!JSON.stringify(body).includes('password'));
  });

  it('gives the same answer for an unknown user and a wrong password', async () => {
    const env = await makeEnv();
    const a = await env.anon('POST', '/api/auth/login', { username: 'nobody', password: 'x' });
    const b = await env.anon('POST', '/api/auth/login', { username: 'owner', password: 'x' });
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.deepEqual(await a.json(), await b.json());
  });

  it('locks out after repeated failures, then recovers on the next window', async () => {
    const env = await makeEnv();
    for (let i = 0; i < 5; i++) {
      assert.equal(
        (await env.anon('POST', '/api/auth/login', { username: 'cashier', password: 'bad' }))
          .status,
        401,
      );
    }
    assert.equal(
      (await env.anon('POST', '/api/auth/login', { username: 'cashier', password: PASSWORD }))
        .status,
      429,
    );
    // Another account is unaffected.
    assert.equal(
      (await env.anon('POST', '/api/auth/login', { username: 'owner', password: PASSWORD })).status,
      200,
    );
    env.clock.t += 11 * 60_000;
    assert.equal(
      (await env.anon('POST', '/api/auth/login', { username: 'cashier', password: PASSWORD }))
        .status,
      200,
    );
  });

  it('expires sessions and ends them on logout', async () => {
    const env = await makeEnv();
    const owner = await env.login('owner');
    assert.equal((await owner.get('/api/auth/me')).status, 200);
    assert.equal((await owner.post('/api/auth/logout')).status, 200);
    assert.equal((await owner.get('/api/auth/me')).status, 401);

    const second = await env.login('owner');
    env.clock.t += SESSION_TTL_MS + 1000;
    assert.equal((await second.get('/api/auth/me')).status, 401);
  });

  it('cuts off a deactivated account immediately', async () => {
    const env = await makeEnv();
    const cashier = await env.login('cashier');
    env.db.prepare("UPDATE staff SET active = 0 WHERE role = 'cashier'").run();
    assert.equal((await cashier.get('/api/orders')).status, 401);
  });

  it('exposes demo accounts only when demo mode is on', async () => {
    const env = await makeEnv(); // DEMO_MODE=false in the harness
    const res = await env.anon('GET', '/api/auth/config');
    assert.equal(((await res.json()) as { demo: unknown }).demo, null);
  });
});
