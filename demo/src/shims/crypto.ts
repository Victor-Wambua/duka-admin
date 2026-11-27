/**
 * Browser stand-in for the few node:crypto functions the server uses. Nothing is faked:
 * scrypt and SHA-256 are real implementations (@noble/hashes), so a hash written by the Node
 * server verifies here and the other way round (see demo/test/crypto-shim.test.ts).
 */
import { Buffer } from 'node:buffer';
import { scrypt as nobleScrypt, scryptAsync } from '@noble/hashes/scrypt.js';
import { sha256 } from '@noble/hashes/sha2.js';

type Bytes = Uint8Array;
interface ScryptOptions {
  N: number;
  r: number;
  p: number;
  maxmem?: number;
}

export function randomBytes(size: number): Buffer {
  return Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(size)));
}

export function createHash(algorithm: string) {
  if (algorithm !== 'sha256') throw new Error(`Unsupported hash: ${algorithm}`);
  const chunks: Bytes[] = [];
  const api = {
    update(data: string | Bytes) {
      chunks.push(typeof data === 'string' ? new TextEncoder().encode(data) : data);
      return api;
    },
    digest(encoding: 'hex') {
      const all = Buffer.concat(chunks);
      return Buffer.from(sha256(all)).toString(encoding);
    },
  };
  return api;
}

export function timingSafeEqual(a: Bytes, b: Bytes): boolean {
  if (a.length !== b.length) throw new RangeError('Input buffers must have the same byte length');
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] as number) ^ (b[i] as number);
  return diff === 0;
}

export function scryptSync(
  password: string,
  salt: Bytes,
  keylen: number,
  { N, r, p }: ScryptOptions,
): Buffer {
  return Buffer.from(nobleScrypt(password, salt, { N, r, p, dkLen: keylen }));
}

export function scrypt(
  password: string,
  salt: Bytes,
  keylen: number,
  { N, r, p }: ScryptOptions,
  cb: (err: Error | null, key: Buffer) => void,
): void {
  scryptAsync(password, salt, { N, r, p, dkLen: keylen }).then(
    (key) => cb(null, Buffer.from(key)),
    (err: Error) => cb(err, Buffer.alloc(0)),
  );
}
