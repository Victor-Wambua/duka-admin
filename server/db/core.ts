/**
 * The small slice of a SQLite handle the app depends on. `node:sqlite`'s DatabaseSync satisfies it
 * as is, and so does the sql.js adapter in `sqljs.ts` (used by the in-browser demo). Nothing here
 * imports a Node module, so it can be bundled for the browser.
 */
export type SqlValue = string | number | null;

export interface RunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export interface Statement {
  all(...params: SqlValue[]): unknown[];
  get(...params: SqlValue[]): unknown;
  run(...params: SqlValue[]): RunResult;
}

export interface Db {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  readonly isTransaction: boolean;
}

/** Run `fn` in a transaction. Nested calls join the outer one. */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Typed helpers over SQLite rows (the drivers return plain objects of unknown shape). */
export function all<T>(db: Db, sql: string, ...params: SqlValue[]): T[] {
  return db.prepare(sql).all(...params) as unknown as T[];
}
export function get<T>(db: Db, sql: string, ...params: SqlValue[]): T | undefined {
  return db.prepare(sql).get(...params) as unknown as T | undefined;
}
export function run(db: Db, sql: string, ...params: SqlValue[]) {
  return db.prepare(sql).run(...params);
}
