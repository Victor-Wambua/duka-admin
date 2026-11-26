import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../app.js';
import { requirePerm } from '../app.js';
import { can } from '../../shared/permissions.js';
import {
  adjustStock,
  createProduct,
  ledgerFor,
  listProducts,
  receiveStock,
  stockTake,
  updateVariant,
} from '../domain/stock.js';
import { body, intParam } from '../lib/validate.js';

const qty = z.number().int().min(1).max(100_000);
const kes = z.number().int().min(0).max(100_000_000);

const productSchema = z.object({
  name: z.string().trim().min(2).max(80),
  category: z.string().trim().min(2).max(40),
  variants: z
    .array(
      z.object({
        sku: z.string().trim().min(2).max(30),
        label: z.string().trim().max(40),
        priceKes: kes,
        costKes: kes,
        reorderLevel: z.number().int().min(0).max(100_000),
      }),
    )
    .min(1)
    .max(12),
});

export function inventoryRoutes() {
  const r = new Hono<AppEnv>();

  r.get('/products', requirePerm('inventory:read'), (c) => {
    const ctx = c.get('ctx');
    return c.json({ products: listProducts(ctx, can(ctx.actor.role, 'inventory:cost')) });
  });

  r.post('/products', requirePerm('inventory:write'), async (c) => {
    const id = createProduct(c.get('ctx'), await body(c, productSchema));
    return c.json({ id }, 201);
  });

  r.get('/variants/:id/ledger', requirePerm('inventory:read'), (c) => {
    const limit = Math.min(Number(c.req.query('limit') ?? 100) || 100, 500);
    const offset = Number(c.req.query('offset') ?? 0) || 0;
    return c.json({ entries: ledgerFor(c.get('ctx'), intParam(c, 'id'), limit, offset) });
  });

  r.patch('/variants/:id', requirePerm('inventory:write'), async (c) => {
    const patch = await body(
      c,
      z.object({
        priceKes: kes.optional(),
        reorderLevel: z.number().int().min(0).max(100_000).optional(),
        allowNegative: z.boolean().optional(),
      }),
    );
    updateVariant(c.get('ctx'), intParam(c, 'id'), patch);
    return c.json({ ok: true });
  });

  r.post('/variants/:id/receive', requirePerm('inventory:write'), async (c) => {
    const b = await body(
      c,
      z.object({ qty, unitCostKes: kes.optional(), note: z.string().trim().max(200).optional() }),
    );
    return c.json(receiveStock(c.get('ctx'), intParam(c, 'id'), b.qty, b.unitCostKes, b.note), 201);
  });

  r.post('/variants/:id/adjust', requirePerm('inventory:write'), async (c) => {
    const b = await body(
      c,
      z.object({
        delta: z
          .number()
          .int()
          .min(-100_000)
          .max(100_000)
          .refine((n) => n !== 0, 'Change cannot be zero'),
        reason: z.string().trim().min(3, 'A reason is required').max(200),
      }),
    );
    return c.json(adjustStock(c.get('ctx'), intParam(c, 'id'), b.delta, b.reason), 201);
  });

  r.post('/variants/:id/stocktake', requirePerm('inventory:write'), async (c) => {
    const b = await body(
      c,
      z.object({
        counted: z.number().int().min(0).max(1_000_000),
        note: z.string().trim().max(200).optional(),
      }),
    );
    return c.json(stockTake(c.get('ctx'), intParam(c, 'id'), b.counted, b.note), 201);
  });

  return r;
}
