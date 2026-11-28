/**
 * Boots the demo: SQLite (WebAssembly) -> the repo's own schema, seed and Hono app -> a fetch
 * handler for /api/*. Which database file is used, where it is kept and how a request reaches the
 * app are the only things that differ from the Node server; the app and domain code are the same files.
 */
import initSqlJs from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import { createApp } from '../../server/app.js';
import { loadConfig } from '../../server/config.js';
import { openSqlJsDb } from '../../server/db/sqljs.js';
import { createHttpGateway } from '../../server/gateway/client.js';
import type { SqlJsDb } from '../../server/db/sqljs.js';
import { SCHEMA_VERSION } from '../../server/db/schema.js';
import { dayKey } from '../../server/lib/time.js';
import { seedDemo } from '../../server/seed/seed.js';
import { CookieJar } from './cookies.js';
import { GATEWAY_ENABLED, GATEWAY_KEY, GATEWAY_URL } from './gatewayConfig.js';
import { buildSamples } from './samples.js';
import type { Sample } from './samples.js';
import { clearSnapshot, loadSnapshot, saveSnapshot } from './storage.js';
import { installResponseCookieCapture, makeApiFetch } from './transport.js';

export const DEMO_PASSWORD = 'duka-demo';
const JAR_KEY = 'duka-admin-demo:cookies';
const OFFSET = 180;

export interface Demo {
  /** Whether the shop is being written to IndexedDB (false in private windows or with storage blocked). */
  persistence: () => 'saved' | 'memory';
  samples: () => Sample[];
  reset: () => Promise<void>;
  seededDay: string;
}

function loadJar(): CookieJar {
  try {
    const raw = localStorage.getItem(JAR_KEY);
    if (raw) return new CookieJar(Date.now, JSON.parse(raw));
  } catch {
    /* blocked or corrupt: start empty */
  }
  return new CookieJar();
}

function saveJar(jar: CookieJar) {
  try {
    localStorage.setItem(JAR_KEY, JSON.stringify(jar));
  } catch {
    /* the session then lasts until the tab closes */
  }
}

export async function startDemo(): Promise<Demo> {
  installResponseCookieCapture();
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });

  const today = dayKey(Date.now(), OFFSET);
  const stored = await loadSnapshot();
  const reuse = stored && stored.day === today && stored.schema === SCHEMA_VERSION;
  let db: SqlJsDb;
  let seededDay = today;
  try {
    if (!reuse) throw new Error('seed');
    db = openSqlJsDb(SQL, stored.bytes);
    seededDay = stored.day;
  } catch {
    // First visit, a new day (the seed is relative to today), or an unreadable snapshot.
    db = openSqlJsDb(SQL);
    seedDemo(db, { password: DEMO_PASSWORD, tzOffsetMinutes: OFFSET, defaultFloatKes: 5000 });
    try {
      localStorage.removeItem(JAR_KEY);
    } catch {
      /* ignore */
    }
  }

  const config = loadConfig({ DEMO_MODE: 'true', SEED_PASSWORD: DEMO_PASSWORD });
  // The gateway client uses the page's fetch, which the transport below leaves alone for other origins.
  const gateway = GATEWAY_ENABLED
    ? createHttpGateway({ baseUrl: GATEWAY_URL, key: GATEWAY_KEY })
    : null;
  const app = createApp({ db, config, gateway });
  const jar = loadJar();

  let saved = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const persist = async () => {
    timer = undefined;
    if (db.isTransaction) return schedule();
    saved = await saveSnapshot({ bytes: db.export(), day: seededDay, schema: SCHEMA_VERSION });
  };
  const schedule = () => {
    saveJar(jar);
    timer ??= setTimeout(() => void persist(), 500);
  };
  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      void persist();
    }
  };
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
  if (!reuse) await persist();

  window.fetch = makeApiFetch({
    app,
    jar,
    realFetch: window.fetch.bind(window),
    onWrite: schedule,
  });

  return {
    persistence: () => (saved ? 'saved' : 'memory'),
    samples: () => buildSamples(db),
    seededDay,
    reset: async () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      removeEventListener('pagehide', flush);
      await clearSnapshot();
      try {
        localStorage.removeItem(JAR_KEY);
      } catch {
        /* ignore */
      }
      window.location.hash = '';
      window.location.reload();
    },
  };
}
