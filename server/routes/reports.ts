import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, AppServices } from '../app.js';
import { requirePerm } from '../app.js';
import { closeDay, exportCsv, getClose, listCloses } from '../domain/reports.js';
import type { ExportKind } from '../domain/reports.js';
import { badRequest } from '../lib/errors.js';
import { addDays, dayKey } from '../lib/time.js';
import { body } from '../lib/validate.js';

const kes = z.number().int().min(0).max(100_000_000);
const closeSchema = z.object({
  day: z.string(),
  openingFloatKes: kes,
  countedCashKes: kes,
  countedMpesaKes: kes,
  note: z.string().trim().max(300).optional(),
});

export function reportRoutes(svc: AppServices) {
  const r = new Hono<AppEnv>();

  r.get('/close', requirePerm('reports:read'), (c) => {
    const ctx = c.get('ctx');
    const day = c.req.query('day') ?? dayKey(ctx.now(), ctx.tzOffsetMinutes);
    return c.json(getClose(ctx, day, svc.config.defaultFloatKes));
  });

  r.get('/closes', requirePerm('reports:read'), (c) =>
    c.json({ closes: listCloses(c.get('ctx')) }),
  );

  r.post('/close', requirePerm('reports:close'), async (c) => {
    const ctx = c.get('ctx');
    const { day, ...input } = await body(c, closeSchema);
    return c.json(closeDay(ctx, day, input), 201);
  });

  r.get('/export/:kind', requirePerm('reports:read'), (c) => {
    const ctx = c.get('ctx');
    const kind = c.req.param('kind') ?? '';
    if (!['orders', 'payments', 'ledger', 'sales'].includes(kind))
      throw badRequest('Unknown export');
    const today = dayKey(ctx.now(), ctx.tzOffsetMinutes);
    const from = c.req.query('from') ?? addDays(today, -29);
    const to = c.req.query('to') ?? today;
    const csv = exportCsv(ctx, kind as ExportKind, from, to);
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="duka-${kind}-${from}_to_${to}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  });

  return r;
}
