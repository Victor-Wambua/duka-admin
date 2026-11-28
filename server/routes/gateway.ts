import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, AppServices } from '../app.js';
import { requirePerm } from '../app.js';
import {
  dismissGatewayPayment,
  gatewayReconciliation,
  gatewayStatus,
  listGatewayRequests,
  pollGatewayRequest,
  recordGatewayPayment,
  requestGatewayPayment,
  triageGatewayPayments,
  viaGateway,
} from '../domain/gateway.js';
import { badRequest } from '../lib/errors.js';
import { dayKey } from '../lib/time.js';
import { body, parse } from '../lib/validate.js';
import { GATEWAY_STATUSES } from '../../shared/gateway.js';

const gatewayId = z.string().regex(/^pay_[A-Za-z0-9]{6,64}$/, 'Not a gateway payment id');

const requestSchema = z.object({
  orderId: z.number().int().positive(),
  amountKes: z.number().int().positive().optional(),
  phone: z.string().trim().min(6).max(24),
  scenario: z
    .string()
    .regex(/^[a-z_]{1,40}$/)
    .optional(),
  idempotencyKey: z.string().min(8).max(128),
});

// What the web client hands back from the feed so the server can say where each payment stands.
// It only influences what is displayed: recording asks the gateway for the payment again.
const snapshot = z.object({
  id: gatewayId,
  reference: z.string().max(80),
  amount: z.number().int().nonnegative(),
  currency: z.string().max(8),
  phone_masked: z.string().max(24),
  status: z.enum(GATEWAY_STATUSES),
  result_code: z.number().optional(),
  result_desc: z.string().max(300).optional(),
  mpesa_receipt: z.string().max(40).optional(),
  checkout_request_id: z.string().max(80).optional(),
  created_at: z.string().max(40),
  updated_at: z.string().max(40),
  expires_at: z.string().max(40),
  flags: z.array(z.string().max(60)).max(20),
});

export function gatewayRoutes(svc: AppServices) {
  const r = new Hono<AppEnv>();
  const gw = svc.gateway;

  r.get('/status', requirePerm('payments:read'), async (c) =>
    c.json(await gatewayStatus(gw, { demoMode: svc.config.demoMode })),
  );

  // Ask for a payment on an order. The reference is the order number.
  r.post('/requests', requirePerm('orders:record_payment'), async (c) => {
    const b = await body(c, requestSchema);
    const request = await requestGatewayPayment(c.get('ctx'), gw, {
      orderId: b.orderId,
      amountKes: b.amountKes,
      phone: b.phone,
      scenario: b.scenario,
      idempotencyKey: b.idempotencyKey,
    });
    return c.json({ request }, 201);
  });

  r.get('/requests', requirePerm('payments:read'), async (c) => {
    const orderId = Number(c.req.query('orderId'));
    if (!Number.isInteger(orderId) || orderId <= 0) throw badRequest('orderId is required');
    return c.json(await listGatewayRequests(c.get('ctx'), gw, orderId));
  });

  r.get('/requests/:id', requirePerm('payments:read'), async (c) => {
    const id = parse(gatewayId, c.req.param('id'));
    return c.json({ request: await pollGatewayRequest(c.get('ctx'), gw, id) });
  });

  // "Check again now": the gateway asks M-Pesa itself. It limits this to once per 5 seconds per payment.
  r.post('/requests/:id/refresh', requirePerm('payments:read'), async (c) => {
    const id = parse(gatewayId, c.req.param('id'));
    return c.json({ request: await pollGatewayRequest(c.get('ctx'), gw, id, { refresh: true }) });
  });

  // Record a payment that succeeded. Safe to call again: it never records the same payment twice.
  r.post('/payments/:id/record', requirePerm('payments:confirm'), async (c) => {
    const id = parse(gatewayId, c.req.param('id'));
    const b = await body(c, z.object({ orderId: z.number().int().positive().optional() }));
    const result = await recordGatewayPayment(c.get('ctx'), gw, id, {
      ...(b.orderId !== undefined ? { orderId: b.orderId } : {}),
    });
    return c.json({ result }, result.alreadyRecorded ? 200 : 201);
  });

  r.post('/payments/:id/dismiss', requirePerm('payments:resolve'), async (c) => {
    const id = parse(gatewayId, c.req.param('id'));
    const b = await body(c, z.object({ reason: z.string().trim().min(3).max(200) }));
    return c.json(await dismissGatewayPayment(c.get('ctx'), gw, id, b.reason));
  });

  // The feed, a page at a time. The client keeps the cursor.
  r.get('/feed', requirePerm('payments:read'), async (c) => {
    const since = c.req.query('since');
    if (since !== undefined && !/^[A-Za-z0-9_=-]{1,200}$/.test(since))
      throw badRequest('since is not a feed cursor');
    const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 100) || 100, 1), 200);
    const page = await viaGateway(gw, (g) => g.feed(since, limit));
    return c.json({ items: page.items, nextCursor: page.next_cursor });
  });

  r.post('/triage', requirePerm('payments:read'), async (c) => {
    const b = await body(c, z.object({ payments: z.array(snapshot).max(500) }));
    return c.json({ items: triageGatewayPayments(c.get('ctx'), b.payments) });
  });

  r.get('/reconciliation', requirePerm('reports:read'), async (c) => {
    const ctx = c.get('ctx');
    const day = c.req.query('day') ?? dayKey(ctx.now(), ctx.tzOffsetMinutes);
    return c.json(await gatewayReconciliation(ctx, gw, day));
  });

  return r;
}
