import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CookieJar } from '../src/cookies.js';

describe('cookie jar', () => {
  it('stores a cookie and sends it back', () => {
    const jar = new CookieJar(() => 1000);
    jar.store(['duka_sid=abc; Max-Age=60; Path=/; HttpOnly; SameSite=Lax']);
    assert.equal(jar.header(), 'duka_sid=abc');
  });

  it('forgets a cookie the server deletes (Max-Age=0)', () => {
    const jar = new CookieJar(() => 1000);
    jar.store(['duka_sid=abc; Max-Age=60']);
    jar.store(['duka_sid=; Max-Age=0; Path=/']);
    assert.equal(jar.header(), '');
  });

  it('drops a cookie once its lifetime has passed', () => {
    let now = 0;
    const jar = new CookieJar(() => now);
    jar.store(['a=1; Max-Age=10']);
    now = 9_999;
    assert.equal(jar.header(), 'a=1');
    now = 10_000;
    assert.equal(jar.header(), '');
  });

  it('survives a round trip through JSON', () => {
    const jar = new CookieJar(() => 0);
    jar.store(['a=1; Max-Age=100', 'b=2']);
    const copy = new CookieJar(() => 0, JSON.parse(JSON.stringify(jar)));
    assert.equal(copy.header(), 'a=1; b=2');
  });
});
