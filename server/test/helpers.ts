import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { hashPassword } from '../auth/password.js';
import { openDb } from '../db/connection.js';
import type { Db } from '../db/connection.js';
import { openSqlJsDb } from '../db/sqljs.js';
import { run } from '../db/connection.js';
import type { Gateway } from '../gateway/client.js';
import type { Role } from '../../shared/constants.js';
import type { Ctx } from '../domain/context.js';
import { receiveStock, createProduct } from '../domain/stock.js';

/**
 * `DUKA_TEST_DB=sqljs npm run test:api` runs this whole suite against SQLite compiled to WebAssembly
 * (the database the in-browser demo uses) instead of node:sqlite. Same tests, same assertions.
 */
const sqlJs =
  process.env.DUKA_TEST_DB === 'sqljs' ? await (await import('sql.js')).default() : null;
const openTestDb = (): Db => (sqlJs ? openSqlJsDb(sqlJs) : openDb(':memory:'));

/** 10 March 2026, 09:00 in Nairobi (UTC+3). Tests drive the clock explicitly. */
export const T0 = Date.parse('2026-03-10T09:00:00+03:00');
export const PASSWORD = 'test-password-123';
const CHEAP = { N: 1024, r: 8, p: 1 };

export interface Client {
  username: string;
  role: Role;
  csrf: string;
  cookie: string;
  call: (
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => Promise<Response>;
  get: (path: string) => Promise<Response>;
  post: (path: string, body?: unknown) => Promise<Response>;
  patch: (path: string, body?: unknown) => Promise<Response>;
  json: <T = any>(res: Response) => Promise<T>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface TestEnv {
  db: Db;
  clock: { t: number };
  app: ReturnType<typeof createApp>;
  staffId: Record<Role, number>;
  login: (role: Role) => Promise<Client>;
  anon: (
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => Promise<Response>;
  ctx: (role?: Role) => Ctx;
  /** Variant ids by sku. */
  variants: Record<string, number>;
}

export async function makeEnv(
  opts: { gateway?: Gateway | null; demoMode?: boolean } = {},
): Promise<TestEnv> {
  const db = openTestDb();
  const clock = { t: T0 };
  const config = loadConfig({ DEMO_MODE: opts.demoMode ? 'true' : 'false' });
  const app = createApp({ db, config, now: () => clock.t, gateway: opts.gateway ?? null });
  const staffId = {} as Record<Role, number>;
  for (const [role, name] of [
    ['owner', 'Olivia Owner'],
    ['cashier', 'Caleb Cashier'],
    ['packer', 'Pita Packer'],
  ] as const) {
    const res = run(
      db,
      'INSERT INTO staff (username, name, role, password_hash, created_at) VALUES (?,?,?,?,?)',
      role,
      name,
      role,
      hashPassword(PASSWORD, CHEAP),
      T0,
    );
    staffId[role] = Number(res.lastInsertRowid);
  }
  const ctx = (role: Role = 'owner'): Ctx => ({
    db,
    now: () => clock.t,
    tzOffsetMinutes: 180,
    actor: { id: staffId[role], name: role, role },
  });

  // A tiny catalogue with stock.
  const variants: Record<string, number> = {};
  const seed = [
    {
      name: 'Maize flour',
      category: 'Staples',
      sku: 'UNGA-2',
      label: '2 kg',
      price: 150,
      cost: 120,
      reorder: 10,
      qty: 50,
    },
    {
      name: 'Sugar',
      category: 'Staples',
      sku: 'SUG-1',
      label: '1 kg',
      price: 200,
      cost: 170,
      reorder: 10,
      qty: 30,
    },
    {
      name: 'Cooking oil',
      category: 'Staples',
      sku: 'OIL-1',
      label: '1 L',
      price: 320,
      cost: 270,
      reorder: 5,
      qty: 8,
    },
    {
      name: 'Bar soap',
      category: 'Home',
      sku: 'SOAP-1',
      label: '',
      price: 90,
      cost: 60,
      reorder: 5,
      qty: 100,
    },
  ];
  for (const s of seed) {
    createProduct(ctx(), {
      name: s.name,
      category: s.category,
      variants: [
        { sku: s.sku, label: s.label, priceKes: s.price, costKes: s.cost, reorderLevel: s.reorder },
      ],
    });
  }
  for (const row of db.prepare('SELECT id, sku FROM variants').all() as {
    id: number;
    sku: string;
  }[]) {
    variants[row.sku] = row.id;
    const qty = seed.find((s) => s.sku === row.sku)?.qty ?? 0;
    receiveStock(ctx(), row.id, qty, undefined, 'Opening stock');
  }

  const anon: TestEnv['anon'] = (method, path, body, headers = {}) =>
    Promise.resolve(
      app.request(path, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );

  const login = async (role: Role): Promise<Client> => {
    const res = await anon('POST', '/api/auth/login', { username: role, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed for ${role}: ${res.status}`);
    const { csrfToken } = (await res.json()) as { csrfToken: string };
    const cookie = (res.headers.getSetCookie()[0] ?? '').split(';')[0] as string;
    const call: Client['call'] = (method, path, body, headers = {}) =>
      anon(method, path, body, { cookie, 'x-csrf-token': csrfToken, ...headers });
    return {
      username: role,
      role,
      csrf: csrfToken,
      cookie,
      call,
      get: (p) => call('GET', p),
      post: (p, b) => call('POST', p, b ?? {}),
      patch: (p, b) => call('PATCH', p, b ?? {}),
      json: async (r) => (await r.json()) as never,
    };
  };

  return { db, clock, app, staffId, login, anon, ctx, variants };
}

/** Local-time SMS for a given tx code, used across payment tests. */
export function sms(opts: {
  code: string;
  amount: number;
  phone?: string;
  name?: string;
  ref?: string;
  date?: string;
}): string {
  const date = opts.date ?? '10/3/26 at 9:30 AM';
  return (
    `${opts.code} Confirmed. You have received Ksh${opts.amount.toLocaleString('en-US')}.00 from ` +
    `${opts.name ?? 'WANJIKU TEST'} ${opts.phone ?? '0700000001'} on ${date}.` +
    (opts.ref ? ` Account Number ${opts.ref}.` : '') +
    ' New business balance is Ksh12,345.00.'
  );
}
