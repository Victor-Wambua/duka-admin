/**
 * Adapter that lets the app run on sql.js (SQLite compiled to WebAssembly) instead of node:sqlite.
 * Used by the in-browser demo and by the parity run of the API tests (`npm run test:api:sqljs`).
 * It takes the sql.js module as an argument, so this file pulls in no runtime dependency.
 */
import type { Database, SqlJsStatic } from 'sql.js';
import { migrate } from './schema.js';
import type { Db, RunResult, SqlValue, Statement } from './core.js';

export interface SqlJsDb extends Db {
  /** Serialise the database file. SQLite drops per-connection settings when sql.js exports, so they are re-applied. */
  export(): Uint8Array;
  close(): void;
}

const TX_START = /^\s*(BEGIN|SAVEPOINT)\b/i;
const TX_END = /^\s*(COMMIT|END|ROLLBACK)\b(?!\s+TO\b)/i;

export function openSqlJsDb(SQL: SqlJsStatic, data?: Uint8Array): SqlJsDb {
  const raw: Database = data ? new SQL.Database(data) : new SQL.Database();
  let inTx = false;
  const settings = () => raw.exec('PRAGMA foreign_keys = ON');
  settings();

  const track = (sql: string) => {
    // The app only ever opens and closes transactions through exec('BEGIN ...') and friends.
    if (TX_START.test(sql)) inTx = true;
    else if (TX_END.test(sql)) inTx = false;
  };

  const statement = (sql: string): Statement => {
    const withRows = <T>(params: SqlValue[], fn: (s: ReturnType<Database['prepare']>) => T): T => {
      const stmt = raw.prepare(sql);
      try {
        if (params.length) stmt.bind(params);
        return fn(stmt);
      } finally {
        stmt.free();
      }
    };
    return {
      all: (...params) =>
        withRows(params, (s) => {
          const rows: unknown[] = [];
          while (s.step()) rows.push(s.getAsObject());
          return rows;
        }),
      get: (...params) => withRows(params, (s) => (s.step() ? s.getAsObject() : undefined)),
      run: (...params): RunResult => {
        withRows(params, (s) => {
          s.step();
        });
        const changes = raw.getRowsModified();
        const id = raw.exec('SELECT last_insert_rowid()')[0]?.values[0]?.[0];
        return { changes, lastInsertRowid: Number(id ?? 0) };
      },
    };
  };

  const db: SqlJsDb = {
    get isTransaction() {
      return inTx;
    },
    exec(sql) {
      // run() executes every statement in the string and discards result sets, like node:sqlite's exec().
      raw.run(sql);
      track(sql);
    },
    prepare: statement,
    export() {
      if (inTx) throw new Error('Cannot export while a transaction is open');
      const bytes = raw.export();
      settings();
      return bytes;
    },
    close() {
      raw.close();
    },
  };
  migrate(db);
  return db;
}
