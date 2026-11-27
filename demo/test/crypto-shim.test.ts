import assert from 'node:assert/strict';
import * as nodeCrypto from 'node:crypto';
import { describe, it } from 'node:test';
import * as shim from '../src/shims/crypto.js';

// The demo swaps node:crypto for these implementations. They must agree with Node byte for byte,
// otherwise a password hash written by one side would not verify on the other.
describe('crypto shim agrees with node:crypto', () => {
  const salt = Buffer.from('0123456789abcdef');

  it('scrypt gives the same key as the server uses (N=16384, r=8, p=1)', () => {
    const opts = { N: 16384, r: 8, p: 1 };
    const a = nodeCrypto.scryptSync('duka-demo', salt, 32, opts);
    const b = shim.scryptSync('duka-demo', salt, 32, opts);
    assert.equal(Buffer.from(b).toString('hex'), a.toString('hex'));
  });

  it('async scrypt matches too', async () => {
    const opts = { N: 1024, r: 8, p: 1 };
    const expected = nodeCrypto.scryptSync('pw', salt, 32, opts);
    const got = await new Promise<Uint8Array>((resolve, reject) =>
      shim.scrypt('pw', salt, 32, opts, (err, key) => (err ? reject(err) : resolve(key))),
    );
    assert.equal(Buffer.from(got).toString('hex'), expected.toString('hex'));
  });

  it('sha256 hex digests match, including chained updates', () => {
    const a = nodeCrypto.createHash('sha256').update('session').update('-token').digest('hex');
    const b = shim.createHash('sha256').update('session').update('-token').digest('hex');
    assert.equal(b, a);
  });

  it('timingSafeEqual compares like Node and rejects different lengths', () => {
    assert.equal(shim.timingSafeEqual(Buffer.from('abc'), Buffer.from('abc')), true);
    assert.equal(shim.timingSafeEqual(Buffer.from('abc'), Buffer.from('abd')), false);
    assert.throws(() => shim.timingSafeEqual(Buffer.from('a'), Buffer.from('ab')), RangeError);
  });

  it('randomBytes returns the requested length and differs between calls', () => {
    const a = shim.randomBytes(32);
    const b = shim.randomBytes(32);
    assert.equal(a.length, 32);
    assert.notEqual(a.toString('hex'), b.toString('hex'));
  });
});
