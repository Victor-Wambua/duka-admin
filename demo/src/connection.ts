/**
 * Stands in for server/db/connection.ts in the browser bundle (see vite.config.ts). The Node file
 * opens node:sqlite and creates folders; here the database is opened by runtime.ts through
 * server/db/sqljs.ts. The query helpers are the same ones the server uses.
 */
export type { Db } from '../../server/db/core.js';
export { all, get, run, tx } from '../../server/db/core.js';
