import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db/connection.js';
import { createHttpGateway } from './gateway/client.js';

const config = loadConfig();
if (!config.webDir) {
  // dist/node/server/index.js -> dist/web ; in dev (tsx) there is no built web app and Vite serves it.
  const built = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web');
  if (fs.existsSync(path.join(built, 'index.html'))) config.webDir = built;
}
const db = openDb(config.dbPath);
const app = createApp({
  db,
  config,
  gateway: config.gateway ? createHttpGateway(config.gateway) : null,
});

const hasStaff = (db.prepare('SELECT COUNT(*) AS n FROM staff').get() as { n: number }).n > 0;
serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`Duka Admin API on http://${info.address}:${info.port}`);
  if (!hasStaff) console.log('The database is empty. Load the demo shop with: npm run seed');
});
