import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import initSqlJs from 'sql.js';
import { createApp } from '../../server/app.js';
import { loadConfig } from '../../server/config.js';
import { openSqlJsDb } from '../../server/db/sqljs.js';
import { seedDemo } from '../../server/seed/seed.js';
import { CookieJar } from '../src/cookies.js';
import { buildSamples } from '../src/samples.js';
import { installResponseCookieCapture, makeApiFetch } from '../src/transport.js';

// The same wiring runtime.ts does in the browser, minus IndexedDB: seeded sql.js database, the
// real Hono app, and the in-page fetch that talks to it with a cookie jar.
async function boot() {
  installResponseCookieCapture();
  const SQL = await initSqlJs();
  const db = openSqlJsDb(SQL);
  seedDemo(db, { password: 'duka-demo', now: Date.parse('2026-03-10T12:00:00+03:00') });
  const app = createApp({ db, config: loadConfig({ DEMO_MODE: 'true' }) });
  const jar = new CookieJar();
  let writes = 0;
  const realFetch: typeof fetch = () => Promise.reject(new Error('network is not allowed'));
  const api = makeApiFetch({
    app,
    jar,
    realFetch,
    onWrite: () => writes++,
    origin: 'http://demo.local',
  });
  return { db, api, jar, writes: () => writes };
}

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('the real app answering fetch() inside the page', () => {
  it('rejects anonymous calls, then signs in with the real scrypt check and keeps the session', async () => {
    const { api, jar } = await boot();
    assert.equal((await api('/api/orders')).status, 401);

    const bad = await api('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'amina', password: 'wrong' }),
    });
    assert.equal(bad.status, 401);
    assert.equal(jar.header(), '');

    const ok = await api('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'amina', password: 'duka-demo' }),
    });
    assert.equal(ok.status, 200);
    const { csrfToken } = await json(ok);
    assert.match(jar.header(), /^duka_sid=/);

    const me = await json(await api('/api/auth/me'));
    assert.equal(me.user.role, 'owner');

    // CSRF is enforced: a write without the token is refused, with it the same call works.
    const body = JSON.stringify({ username: 'x' });
    assert.equal((await api('/api/auth/logout', { method: 'POST', body })).status, 403);
    const out = await api('/api/auth/logout', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrfToken },
    });
    assert.equal(out.status, 200);
    assert.equal(jar.header(), '');
    assert.equal((await api('/api/auth/me')).status, 401);
  });

  it('throttles repeated wrong passwords', async () => {
    const { api } = await boot();
    const attempt = () =>
      api('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'brian', password: 'nope' }),
      });
    for (let i = 0; i < 5; i++) assert.equal((await attempt()).status, 401);
    assert.equal((await attempt()).status, 429);
  });

  it('does not touch the network for /api, and passes other URLs through', async () => {
    const { api } = await boot();
    await assert.rejects(api('http://demo.local/app.js'), /network is not allowed/);
  });

  it('generated sample messages are labelled truthfully and import as described', async () => {
    const { api, db } = await boot();
    const samples = buildSamples(db, Date.parse('2026-03-10T12:00:00+03:00'));
    assert.deepEqual(samples.map((s) => s.kind).sort(), ['ambiguous', 'matched', 'unmatched']);

    const login = await json(
      await api('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'amina', password: 'duka-demo' }),
      }),
    );
    const res = await api('/api/payments/sms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': login.csrfToken },
      body: JSON.stringify({ text: samples.map((s) => s.sms).join('\n') }),
    });
    assert.equal(res.status, 201, await res.clone().text());
    const inbox = await json(await api('/api/payments?bucket=inbox'));
    const byCode = new Map<string, any>(inbox.payments.map((p: any) => [p.txCode, p])); // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const s of samples) {
      const code = s.sms.slice(0, 10);
      const kind = byCode.get(code)?.match.kind;
      assert.ok(
        s.kind === 'matched' ? kind === 'exact' : kind === s.kind,
        `${s.kind} sample came back as ${kind}`,
      );
    }
  });
});
