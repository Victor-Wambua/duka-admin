import { Hono } from 'hono';
import type { AppEnv } from '../app.js';
import { requirePerm } from '../app.js';
import { dashboard } from '../domain/dashboard.js';

export function dashboardRoutes() {
  const r = new Hono<AppEnv>();
  r.get('/', requirePerm('dashboard:view'), (c) => c.json(dashboard(c.get('ctx'))));
  return r;
}
