import path from 'node:path';

export interface Config {
  port: number;
  host: string;
  dbPath: string;
  cookieSecure: boolean;
  demoMode: boolean;
  seedPassword: string;
  shopName: string;
  defaultFloatKes: number;
  tzOffsetMinutes: number;
  webDir: string | null;
  /** The payments gateway this shop talks to. Null means the feature is off. */
  gateway: { baseUrl: string; key: string } | null;
}

function int(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: int(env.PORT, 4220),
    host: env.HOST ?? '127.0.0.1',
    dbPath: env.DB_PATH ?? path.resolve('data', 'duka.db'),
    cookieSecure: env.COOKIE_SECURE === 'true',
    demoMode: env.DEMO_MODE !== 'false',
    seedPassword: env.SEED_PASSWORD ?? 'duka-demo',
    shopName: env.SHOP_NAME ?? 'Mtaani Fresh Mart',
    defaultFloatKes: int(env.DEFAULT_FLOAT_KES, 5000),
    tzOffsetMinutes: int(env.TZ_OFFSET_MINUTES, 180),
    webDir: env.WEB_DIR ?? null,
    gateway:
      env.GATEWAY_URL && env.GATEWAY_KEY
        ? { baseUrl: env.GATEWAY_URL, key: env.GATEWAY_KEY }
        : null,
  };
}
