import { randomBytes, scrypt as scryptCb, scryptSync, timingSafeEqual } from 'node:crypto';

const DEFAULT = { N: 16384, r: 8, p: 1, keylen: 32 };

export interface ScryptCost {
  N: number;
  r: number;
  p: number;
}

/** Stored format: scrypt$N$r$p$salt(b64)$hash(b64). Parameters travel with the hash so cost can rise later. */
export function hashPassword(password: string, cost: ScryptCost = DEFAULT): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, DEFAULT.keylen, { N: cost.N, r: cost.r, p: cost.p });
  return ['scrypt', cost.N, cost.r, cost.p, salt.toString('base64'), hash.toString('base64')].join(
    '$',
  );
}

function derive(password: string, salt: Buffer, N: number, r: number, p: number, keylen: number) {
  return new Promise<Buffer>((resolve, reject) => {
    scryptCb(password, salt, keylen, { N, r, p, maxmem: 128 * N * r * 2 }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await derive(
    password,
    Buffer.from(saltB64, 'base64'),
    +n,
    +r,
    +p,
    expected.length,
  );
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Verified against when the username does not exist, so response time does not reveal valid names. */
export const DUMMY_HASH = hashPassword('not-a-real-password');
