import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { getCookie } from 'hono/cookie';
import type { Config } from './config.js';
import type { Db } from './db/connection.js';
import { COOKIE_NAME, loadSession, safeEqual } from './auth/sessions.js';
import type { Session } from './auth/sessions.js';
import type { Ctx } from './domain/context.js';
import { HttpError, forbidden, unauthorized } from './lib/errors.js';
import { authRoutes } from './routes/auth.js';
import { customerRoutes } from './routes/customers.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { inventoryRoutes } from './routes/inventory.js';
import { orderRoutes, packingRoutes } from './routes/orders.js';
import { gatewayRoutes } from './routes/gateway.js';
import { paymentRoutes } from './routes/payments.js';
import type { Gateway } from './gateway/client.js';
import { reportRoutes } from './routes/reports.js';
import { can } from '../shared/permissions.js';
import type { Permission } from '../shared/permissions.js';

export interface AppDeps {
  db: Db;
  config: Config;
  now?: () => number;
  /** The payments gateway client; omit it and the gateway features are off. */
  gateway?: Gateway | null;
}

export type AppEnv = {
  Variables: { session: Session; ctx: Ctx };
  Bindings: Record<string, unknown>;
};

export interface AppServices {
  db: Db;
  config: Config;
  now: () => number;
  gateway: Gateway | null;
  clientIp: (c: Context) => string;
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

export function createApp({ db, config, now = Date.now, gateway = null }: AppDeps) {
  const app = new Hono<AppEnv>();
  const svc: AppServices = {
    db,
    config,
    now,
    gateway,
    clientIp: (c) => {
      try {
        return getConnInfo(c).remote.address ?? 'local';
      } catch {
        return 'local';
      }
    },
  };

  app.use('*', async (c, next) => {
    await next();
    c.header('Content-Security-Policy', CSP);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (c.req.path.startsWith('/api/')) c.header('Cache-Control', 'no-store');
  });

  // Defence in depth for cookie auth: a state-changing request must come from this origin...
  app.use('/api/*', async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const origin = c.req.header('origin');
      if (origin) {
        const host = c.req.header('host');
        let originHost = '';
        try {
          originHost = new URL(origin).host;
        } catch {
          /* falls through to rejection */
        }
        if (!host || originHost !== host) throw forbidden('Cross-origin request blocked');
      }
    }
    await next();
  });

  // ...and, once signed in, must echo the per-session CSRF token.
  app.use('/api/*', async (c, next) => {
    const token = getCookie(c, COOKIE_NAME);
    const session = loadSession(db, token, now());
    if (session) {
      c.set('session', session);
      c.set('ctx', { db, now, tzOffsetMinutes: config.tzOffsetMinutes, actor: session.actor });
      if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
        const sent = c.req.header('x-csrf-token') ?? '';
        if (!safeEqual(sent, session.csrfToken)) throw forbidden('Missing or invalid CSRF token');
      }
    }
    await next();
  });

  app.get('/api/health', (c) => c.json({ ok: true }));
  app.route('/api/auth', authRoutes(svc));

  // Everything below needs a session.
  app.use('/api/*', async (c, next) => {
    if (!c.get('session')) throw unauthorized();
    await next();
  });
  app.route('/api/dashboard', dashboardRoutes());
  app.route('/api/orders', orderRoutes());
  app.route('/api/packing', packingRoutes());
  app.route('/api', inventoryRoutes());
  app.route('/api/gateway', gatewayRoutes(svc));
  app.route('/api/payments', paymentRoutes(svc));
  app.route('/api/customers', customerRoutes());
  app.route('/api/reports', reportRoutes(svc));

  app.notFound((c) => {
    if (c.req.path.startsWith('/api/')) {
      return c.json({ error: { code: 'not_found', message: 'No such endpoint' } }, 404);
    }
    const dir = config.webDir;
    if (!dir || c.req.method !== 'GET') return c.text('Not found', 404);
    const root = path.resolve(dir);
    const requested = path.resolve(root, '.' + decodeURIComponent(c.req.path));
    const inside = requested === root || requested.startsWith(root + path.sep);
    if (inside && fs.existsSync(requested) && fs.statSync(requested).isFile()) {
      const ext = path.extname(requested);
      return new Response(fs.readFileSync(requested), {
        headers: {
          'Content-Type': MIME[ext] ?? 'application/octet-stream',
          'Cache-Control': c.req.path.startsWith('/assets/')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        },
      });
    }
    const index = path.join(root, 'index.html');
    if (!fs.existsSync(index)) return c.text('Web app not built. Run: npm run build', 404);
    return new Response(fs.readFileSync(index), {
      headers: { 'Content-Type': MIME['.html'] as string, 'Cache-Control': 'no-cache' },
    });
  });

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json(
        { error: { code: err.code, message: err.message, details: err.details } },
        err.status as 400,
      );
    }
    console.error(err);
    return c.json(
      { error: { code: 'internal', message: 'Something went wrong on our side' } },
      500,
    );
  });

  return app;
}

/** Route guard: 403 unless the signed-in role holds the permission. This is the real enforcement; the UI only mirrors it. */
export function requirePerm(permission: Permission) {
  return async (c: Context<AppEnv>, next: () => Promise<void>) => {
    const { actor } = c.get('session');
    if (!can(actor.role, permission)) throw forbidden(`Your role (${actor.role}) cannot do that`);
    await next();
  };
}
