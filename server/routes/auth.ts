import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import type { AppEnv, AppServices } from '../app.js';
import { DUMMY_HASH, verifyPassword } from '../auth/password.js';
import {
  COOKIE_NAME,
  SESSION_TTL_MS,
  createSession,
  destroySession,
  purgeExpired,
} from '../auth/sessions.js';
import { all, get } from '../db/connection.js';
import { HttpError, unauthorized } from '../lib/errors.js';
import { body } from '../lib/validate.js';
import { ROLE_PERMISSIONS } from '../../shared/permissions.js';
import type { Role } from '../../shared/constants.js';

const loginSchema = z.object({
  username: z.string().trim().min(1).max(60),
  password: z.string().min(1).max(200),
});

const MAX_ATTEMPTS = 5;
const WINDOW_MS = 10 * 60_000;

export function authRoutes(svc: AppServices) {
  const r = new Hono<AppEnv>();
  const attempts = new Map<string, { count: number; first: number }>();

  const userView = (actor: { id: number; name: string; role: Role }) => ({
    id: actor.id,
    name: actor.name,
    role: actor.role,
    permissions: ROLE_PERMISSIONS[actor.role],
  });

  r.get('/config', (c) => {
    const { config, db } = svc;
    const demoAccounts = config.demoMode
      ? all<{ username: string; name: string; role: string }>(
          db,
          'SELECT username, name, role FROM staff WHERE active = 1 ORDER BY id',
        )
      : [];
    return c.json({
      shopName: config.shopName,
      demo: config.demoMode ? { accounts: demoAccounts, password: config.seedPassword } : null,
    });
  });

  r.post('/login', async (c) => {
    const { username, password } = await body(c, loginSchema);
    const key = `${svc.clientIp(c)}|${username.toLowerCase()}`;
    const now = svc.now();
    const rec = attempts.get(key);
    if (rec && now - rec.first < WINDOW_MS && rec.count >= MAX_ATTEMPTS) {
      throw new HttpError(
        429,
        'too_many_attempts',
        'Too many failed sign-ins. Wait a few minutes and try again.',
      );
    }
    const staff = get<{
      id: number;
      name: string;
      role: Role;
      password_hash: string;
      active: number;
    }>(
      svc.db,
      'SELECT id, name, role, password_hash, active FROM staff WHERE username = ?',
      username,
    );
    // Always run one scrypt so an unknown username costs the same as a wrong password.
    const ok = await verifyPassword(password, staff?.password_hash ?? DUMMY_HASH);
    if (!staff || !staff.active || !ok) {
      const fresh = rec && now - rec.first < WINDOW_MS ? rec : { count: 0, first: now };
      fresh.count += 1;
      attempts.set(key, fresh);
      throw unauthorized('Wrong username or password');
    }
    attempts.delete(key);
    purgeExpired(svc.db, now);
    const session = createSession(svc.db, staff.id, now);
    setCookie(c, COOKIE_NAME, session.token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: svc.config.cookieSecure,
      path: '/',
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });
    return c.json({ user: userView(staff), csrfToken: session.csrf });
  });

  r.post('/logout', (c) => {
    destroySession(svc.db, getCookie(c, COOKIE_NAME));
    deleteCookie(c, COOKIE_NAME, { path: '/' });
    return c.json({ ok: true });
  });

  r.get('/me', (c) => {
    const session = c.get('session');
    if (!session) throw unauthorized();
    return c.json({ user: userView(session.actor), csrfToken: session.csrfToken });
  });

  return r;
}
