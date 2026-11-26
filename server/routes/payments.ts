import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, AppServices } from '../app.js';
import { requirePerm } from '../app.js';
import {
  confirmPayment,
  dismissPayment,
  getPayment,
  ingestPayments,
  listPayments,
  refundExcess,
} from '../domain/payments.js';
import type { Bucket } from '../domain/payments.js';
import { parseCsvPayments, parseSmsBatch } from '../domain/mpesaParser.js';
import { badRequest } from '../lib/errors.js';
import { body, intParam } from '../lib/validate.js';

const textSchema = z.object({ text: z.string().min(10).max(200_000) });

export function paymentRoutes(svc: AppServices) {
  const r = new Hono<AppEnv>();
  const offset = svc.config.tzOffsetMinutes;

  r.get('/', requirePerm('payments:read'), (c) => {
    const bucket = (c.req.query('bucket') ?? 'inbox') as Bucket;
    if (!['inbox', 'excess', 'history'].includes(bucket))
      throw badRequest('bucket must be inbox, excess or history');
    const limit = Math.min(Number(c.req.query('limit') ?? 100) || 100, 300);
    const skip = Number(c.req.query('offset') ?? 0) || 0;
    return c.json({ payments: listPayments(c.get('ctx'), bucket, limit, skip) });
  });

  r.post('/sms', requirePerm('payments:ingest'), async (c) => {
    const { text } = await body(c, textSchema);
    const { parsed, failures } = parseSmsBatch(text, offset);
    const result = ingestPayments(c.get('ctx'), parsed, 'sms');
    return c.json({ ...result, failures }, 201);
  });

  r.post('/csv', requirePerm('payments:ingest'), async (c) => {
    const { text } = await body(c, textSchema);
    const { parsed, failures } = parseCsvPayments(text, offset);
    const result = ingestPayments(c.get('ctx'), parsed, 'csv');
    return c.json({ ...result, failures }, 201);
  });

  r.post('/:id/confirm', requirePerm('payments:confirm'), async (c) => {
    const b = await body(
      c,
      z.object({
        orderId: z.number().int().positive(),
        amountKes: z.number().int().positive().optional(),
        acknowledgeDuplicate: z.boolean().optional(),
      }),
    );
    const ctx = c.get('ctx');
    const result = confirmPayment(ctx, intParam(c, 'id'), b.orderId, {
      ...(b.amountKes !== undefined ? { amountKes: b.amountKes } : {}),
      ...(b.acknowledgeDuplicate !== undefined
        ? { acknowledgeDuplicate: b.acknowledgeDuplicate }
        : {}),
    });
    return c.json({ result, payment: getPayment(ctx, result.paymentId) });
  });

  r.post('/:id/dismiss', requirePerm('payments:resolve'), async (c) => {
    const b = await body(c, z.object({ reason: z.string().trim().min(3).max(200) }));
    dismissPayment(c.get('ctx'), intParam(c, 'id'), b.reason);
    return c.json({ ok: true });
  });

  r.post('/:id/refund', requirePerm('payments:resolve'), async (c) => {
    const b = await body(c, z.object({ note: z.string().trim().min(3).max(200) }));
    return c.json(refundExcess(c.get('ctx'), intParam(c, 'id'), b.note), 201);
  });

  return r;
}
