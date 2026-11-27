/**
 * Buffer for the browser: the `buffer` package, plus the one encoding it lacks that the server
 * uses ('base64url', for session tokens).
 */
import { Buffer as Base } from 'buffer/';

type ToString = (encoding?: string, start?: number, end?: number) => string;
const original = Base.prototype.toString as ToString;
Base.prototype.toString = function (this: InstanceType<typeof Base>, encoding, start, end) {
  if (encoding === 'base64url') {
    return original
      .call(this, 'base64', start, end)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }
  return original.call(this, encoding, start, end);
} as typeof Base.prototype.toString;

export const Buffer = Base;
