import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../app.js';
import { requirePerm } from '../app.js';
import { createCustomer, customerDetail, listCustomers } from '../domain/customers.js';
import { body, intParam } from '../lib/validate.js';

const createSchema = z.object({
  name: z.string().trim().min(2).max(80),
  phone: z.string().trim().max(20).optional(),
  note: z.string().trim().max(300).optional(),
});

export function customerRoutes() {
  const r = new Hono<AppEnv>();
  r.get('/', requirePerm('customers:read'), (c) => {
    const limit = Math.min(Number(c.req.query('limit') ?? 50) || 50, 200);
    const offset = Number(c.req.query('offset') ?? 0) || 0;
    return c.json(listCustomers(c.get('ctx'), c.req.query('q'), limit, offset));
  });
  r.get('/:id', requirePerm('customers:read'), (c) =>
    c.json(customerDetail(c.get('ctx'), intParam(c, 'id'))),
  );
  r.post('/', requirePerm('customers:write'), async (c) => {
    const id = createCustomer(c.get('ctx'), await body(c, createSchema));
    return c.json(customerDetail(c.get('ctx'), id), 201);
  });
  return r;
}
