import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../app.js';
import { requirePerm } from '../app.js';
import { CHANNELS, DELIVERY_METHODS, ORDER_STATUSES } from '../../shared/constants.js';
import type { OrderStatus } from '../../shared/constants.js';
import { can } from '../../shared/permissions.js';
import { transitionPermission } from '../../shared/transitions.js';
import {
  boardOrders,
  createOrder,
  listOrders,
  orderDetail,
  packingQueue,
  transitionOrder,
} from '../domain/orders.js';
import { getOrderRow } from '../domain/orderCore.js';
import { recordPayment } from '../domain/payments.js';
import { forbidden } from '../lib/errors.js';
import { dayBounds, isDay } from '../lib/time.js';
import { body, intParam, parse } from '../lib/validate.js';

const createSchema = z.object({
  customer: z.union([
    z.object({ id: z.number().int().positive() }),
    z.object({ name: z.string().trim().max(80), phone: z.string().trim().max(20).optional() }),
  ]),
  channel: z.enum(CHANNELS),
  deliveryMethod: z.enum(DELIVERY_METHODS),
  address: z.string().trim().max(200).optional(),
  deliveryFeeKes: z.number().int().min(0).max(100_000).optional(),
  note: z.string().trim().max(300).optional(),
  items: z
    .array(
      z.object({ variantId: z.number().int().positive(), qty: z.number().int().min(1).max(1000) }),
    )
    .min(1)
    .max(60),
  payNow: z
    .union([
      z.object({ method: z.literal('cash') }),
      z.object({ method: z.literal('mpesa'), txCode: z.string().trim().length(10) }),
    ])
    .optional(),
});

const transitionSchema = z.object({
  to: z.enum(ORDER_STATUSES),
  from: z.enum(ORDER_STATUSES).optional(),
  reason: z.string().trim().max(200).optional(),
});

const paymentSchema = z.object({
  method: z.enum(['cash', 'mpesa']),
  amountKes: z.number().int().positive().max(10_000_000).optional(),
  txCode: z.string().trim().length(10).optional(),
});

const listSchema = z.object({
  status: z.string().optional(),
  q: z.string().max(60).optional(),
  channel: z.enum(CHANNELS).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export function orderRoutes() {
  const r = new Hono<AppEnv>();

  r.get('/', requirePerm('orders:read'), (c) => {
    const ctx = c.get('ctx');
    const q = parse(listSchema, c.req.query());
    const status = q.status
      ?.split(',')
      .filter((s): s is OrderStatus => (ORDER_STATUSES as readonly string[]).includes(s));
    const range = {
      ...(q.from && isDay(q.from) ? { from: dayBounds(q.from, ctx.tzOffsetMinutes)[0] } : {}),
      ...(q.to && isDay(q.to) ? { to: dayBounds(q.to, ctx.tzOffsetMinutes)[1] } : {}),
    };
    return c.json(
      listOrders(ctx, {
        ...(status?.length ? { status } : {}),
        ...(q.q ? { q: q.q } : {}),
        ...(q.channel ? { channel: q.channel } : {}),
        ...range,
        limit: q.limit,
        offset: q.offset,
      }),
    );
  });

  r.get('/board', requirePerm('orders:read'), (c) => {
    const ctx = c.get('ctx');
    // Finished orders stay on the board for two days.
    return c.json({ orders: boardOrders(ctx, ctx.now() - 2 * 86_400_000) });
  });

  r.get('/:id', requirePerm('orders:read'), (c) =>
    c.json(orderDetail(c.get('ctx'), intParam(c, 'id'))),
  );

  r.post('/', requirePerm('orders:create'), async (c) => {
    const ctx = c.get('ctx');
    const input = await body(c, createSchema);
    const id = createOrder(ctx, input);
    return c.json(orderDetail(ctx, id), 201);
  });

  r.post('/:id/transition', async (c) => {
    const ctx = c.get('ctx');
    const id = intParam(c, 'id');
    const b = await body(c, transitionSchema);
    const current = getOrderRow(ctx.db, id);
    // Permission depends on the move: cancelling a paid order is owner-only, packing is open to packers.
    if (!can(ctx.actor.role, transitionPermission(current.status, b.to))) {
      throw forbidden(
        `Your role (${ctx.actor.role}) cannot move an order from "${current.status}" to "${b.to}"`,
      );
    }
    const result = transitionOrder(ctx, id, b.to, { reason: b.reason, expectedFrom: b.from });
    return c.json(ctx.actor.role === 'packer' ? result : orderDetail(ctx, id));
  });

  r.post('/:id/payments', requirePerm('orders:record_payment'), async (c) => {
    const ctx = c.get('ctx');
    const id = intParam(c, 'id');
    const b = await body(c, paymentSchema);
    recordPayment(ctx, id, {
      method: b.method,
      ...(b.amountKes !== undefined ? { amountKes: b.amountKes } : {}),
      ...(b.txCode ? { txCode: b.txCode } : {}),
    });
    return c.json(orderDetail(ctx, id), 201);
  });

  return r;
}

export function packingRoutes() {
  const r = new Hono<AppEnv>();
  r.get('/', requirePerm('packing:view'), (c) => c.json({ orders: packingQueue(c.get('ctx')) }));
  return r;
}
