import fs from 'node:fs';
import { loadConfig } from '../config.js';
import { openDb } from '../db/connection.js';
import { seedDemo } from './seed.js';

const config = loadConfig();
const reset = process.argv.includes('--reset');

if (reset && config.dbPath !== ':memory:') {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(config.dbPath + suffix, { force: true });
}
const db = openDb(config.dbPath);
const existing = (db.prepare('SELECT COUNT(*) AS n FROM staff').get() as { n: number }).n;
if (existing > 0) {
  console.error(`${config.dbPath} already has data. Run "npm run seed -- --reset" to start over.`);
  process.exit(1);
}

const started = Date.now();
const summary = seedDemo(db, {
  password: config.seedPassword,
  tzOffsetMinutes: config.tzOffsetMinutes,
  defaultFloatKes: config.defaultFloatKes,
});
console.log(`Seeded synthetic demo shop in ${Date.now() - started} ms:`);
console.table(summary);
console.log('Sign in as amina (owner), brian or faith (cashier) or chege (packer).');
console.log(`Password: ${config.seedPassword}  (demo data only)`);
