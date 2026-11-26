import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db/connection.js';
import { get, run } from '../db/connection.js';
import type { Actor } from '../domain/context.js';
import type { Role } from '../../shared/constants.js';

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const COOKIE_NAME = 'duka_sid';

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export interface Session {
  actor: Actor;
  csrfToken: string;
}

/** Only a SHA-256 of the session token is stored, so a leaked database cannot be replayed as cookies. */
export function createSession(db: Db, staffId: number, now: number) {
  const token = randomBytes(32).toString('base64url');
  const csrf = randomBytes(24).toString('base64url');
  run(
    db,
    'INSERT INTO sessions (token_hash, staff_id, csrf_token, created_at, expires_at) VALUES (?,?,?,?,?)',
    hashToken(token),
    staffId,
    csrf,
    now,
    now + SESSION_TTL_MS,
  );
  return { token, csrf, expiresAt: now + SESSION_TTL_MS };
}

export function loadSession(db: Db, token: string | undefined, now: number): Session | null {
  if (!token) return null;
  const row = get<{
    staff_id: number;
    name: string;
    role: Role;
    csrf_token: string;
    expires_at: number;
    active: number;
  }>(
    db,
    `SELECT s.staff_id, st.name, st.role, st.active, s.csrf_token, s.expires_at
       FROM sessions s JOIN staff st ON st.id = s.staff_id WHERE s.token_hash = ?`,
    hashToken(token),
  );
  if (!row || row.expires_at <= now || !row.active) return null;
  return {
    actor: { id: row.staff_id, name: row.name, role: row.role },
    csrfToken: row.csrf_token,
  };
}

export function destroySession(db: Db, token: string | undefined) {
  if (token) run(db, 'DELETE FROM sessions WHERE token_hash = ?', hashToken(token));
}

export function purgeExpired(db: Db, now: number) {
  run(db, 'DELETE FROM sessions WHERE expires_at <= ?', now);
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
