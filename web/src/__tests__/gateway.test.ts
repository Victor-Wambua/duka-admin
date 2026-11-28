import { describe, expect, it } from 'vitest';
import type { GatewayFeedItem, GatewayPayment, GatewayRequestDto } from '@shared/gateway.js';
import { POLL, createFeedPoller, nextDelay } from '../lib/feedPoller';
import type { FeedPage, PollState } from '../lib/feedPoller';
import { describeRequest } from '../pages/GatewayRequests';

const pay = (id: string, over: Partial<GatewayPayment> = {}): GatewayPayment => ({
  id,
  reference: 'D-0001',
  amount: 100,
  currency: 'KES',
  phone_masked: '2547****001',
  status: 'pending',
  created_at: '2026-03-10T06:00:00.000Z',
  updated_at: '2026-03-10T06:00:00.000Z',
  expires_at: '2026-03-10T06:01:30.000Z',
  flags: [],
  ...over,
});
const item = (cursor: number, p: GatewayPayment): GatewayFeedItem => ({
  cursor: String(cursor),
  at: p.updated_at,
  type: 'payment.created',
  from_state: null,
  to_state: p.status,
  status: p.status,
  payment: p,
});

describe('feed poll delay', () => {
  it('resets on a change, doubles while quiet up to a ceiling, and backs off harder on errors', () => {
    expect(nextDelay(30_000, { changed: true })).toBe(POLL.baseMs);
    expect(nextDelay(POLL.baseMs, { changed: false })).toBe(POLL.baseMs * 2);
    expect(nextDelay(20_000, { changed: false })).toBe(POLL.maxIdleMs);
    expect(nextDelay(POLL.maxIdleMs, { changed: false })).toBe(POLL.maxIdleMs);
    expect(nextDelay(POLL.baseMs, { error: true })).toBe(POLL.baseMs * 2);
    expect(nextDelay(45_000, { error: true })).toBe(POLL.maxErrorMs);
    expect(nextDelay(POLL.baseMs, { error: true, retryAfterMs: 40_000 })).toBe(40_000);
  });
});

describe('feed poller', () => {
  function setup(pages: (since: string | undefined) => FeedPage | Error, hidden = () => false) {
    const timers: { fn: () => void; ms: number }[] = [];
    const states: PollState[] = [];
    const snapshots: GatewayPayment[][] = [];
    const calls: (string | undefined)[] = [];
    const poller = createFeedPoller({
      fetchPage: async (since) => {
        calls.push(since);
        const r = pages(since);
        if (r instanceof Error) throw r;
        return r;
      },
      onPayments: (p) => snapshots.push(p),
      onState: (s) => states.push(s),
      hidden,
      setTimer: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      },
      clearTimer: () => undefined,
    });
    return { poller, timers, states, snapshots, calls };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('passes the cursor back, keeps the latest snapshot per payment, and backs off when quiet', async () => {
    let n = 0;
    const t = setup((since) => {
      n += 1;
      if (n === 1)
        return { items: [item(1, pay('pay_a')), item(2, pay('pay_b'))], nextCursor: '2' };
      if (n === 2)
        return {
          items: [
            item(3, pay('pay_a', { status: 'succeeded', updated_at: '2026-03-10T06:00:03.000Z' })),
          ],
          nextCursor: '3',
        };
      return { items: [], nextCursor: since ?? '3' };
    });
    t.poller.start();
    await flush();
    expect(t.calls).toEqual([undefined]);
    expect(
      t.snapshots
        .at(-1)
        ?.map((p) => p.id)
        .sort(),
    ).toEqual(['pay_a', 'pay_b']);
    expect(t.timers.at(-1)?.ms).toBe(POLL.baseMs);

    t.timers.at(-1)?.fn();
    await flush();
    expect(t.calls).toEqual([undefined, '2']);
    expect(t.snapshots.at(-1)?.find((p) => p.id === 'pay_a')?.status).toBe('succeeded');
    expect(t.timers.at(-1)?.ms).toBe(POLL.baseMs);

    t.timers.at(-1)?.fn();
    await flush();
    const quiet = t.timers.at(-1)?.ms ?? 0;
    expect(quiet).toBeGreaterThan(POLL.baseMs);
    expect(t.snapshots).toHaveLength(2); // nothing changed, nothing re-emitted
    t.timers.at(-1)?.fn();
    await flush();
    expect(t.timers.at(-1)?.ms).toBeGreaterThan(quiet);
    t.poller.stop();
  });

  it('catches up through several full pages on the first poll', async () => {
    const full = Array.from({ length: POLL.pageSize }, (_, i) => item(i + 1, pay(`pay_${i}`)));
    const t = setup((since) =>
      since === undefined
        ? { items: full, nextCursor: String(POLL.pageSize) }
        : {
            items: [item(POLL.pageSize + 1, pay('pay_last'))],
            nextCursor: String(POLL.pageSize + 1),
          },
    );
    t.poller.start();
    await flush();
    expect(t.calls).toHaveLength(2);
    expect(t.snapshots.at(-1)).toHaveLength(POLL.pageSize + 1);
    t.poller.stop();
  });

  it('goes offline on an error, then recovers', async () => {
    let fail = true;
    const t = setup(() => (fail ? new Error('down') : { items: [], nextCursor: '0' }));
    t.poller.start();
    await flush();
    expect(t.states.at(-1)).toBe('offline');
    expect(t.timers.at(-1)?.ms).toBe(POLL.baseMs * 2);
    fail = false;
    t.timers.at(-1)?.fn();
    await flush();
    expect(t.states.at(-1)).toBe('live');
    t.poller.stop();
  });

  it('does not poll while the tab is hidden, and picks up again with pollNow', async () => {
    let hidden = true;
    const t = setup(
      () => ({ items: [], nextCursor: '0' }),
      () => hidden,
    );
    t.poller.start();
    await flush();
    expect(t.calls).toHaveLength(0);
    expect(t.states.at(-1)).toBe('paused');
    expect(t.timers).toHaveLength(0);
    hidden = false;
    await t.poller.pollNow();
    expect(t.calls).toHaveLength(1);
    expect(t.states.at(-1)).toBe('live');
    t.poller.stop();
  });

  it('stops scheduling after stop()', async () => {
    const t = setup(() => ({ items: [], nextCursor: '0' }));
    t.poller.start();
    await flush();
    t.poller.stop();
    const before = t.timers.length;
    t.timers.at(-1)?.fn();
    await flush();
    expect(t.timers.length).toBe(before);
  });
});

describe('request status copy', () => {
  const req = (p: GatewayPayment | null, recorded: number | null = null): GatewayRequestDto => ({
    gatewayId: 'pay_a',
    orderId: 1,
    orderNumber: 'D-0001',
    amountKes: 100,
    phoneMasked: '2547****001',
    scenario: null,
    requestedByName: null,
    createdAt: 0,
    payment: p,
    recordedPaymentId: recorded,
  });
  it('says each state in plain words, and never claims money moved when it did not', () => {
    expect(describeRequest(req(pay('a')), 'mock', false).text).toMatch(
      /Waiting for the customer .*simulated/,
    );
    expect(
      describeRequest(
        req(pay('a', { status: 'succeeded', mpesa_receipt: 'MOCKX' }), 4),
        'mock',
        false,
      ).text,
    ).toBe('Succeeded. Receipt MOCKX. Recorded on this order.');
    expect(
      describeRequest(req(pay('a', { status: 'failed', result_desc: 'Wrong PIN.' })), 'mock', false)
        .text,
    ).toBe('Failed: Wrong PIN. No money was taken.');
    expect(describeRequest(req(pay('a', { status: 'cancelled' })), 'mock', false).tone).toBe('bad');
    expect(describeRequest(req(pay('a', { status: 'timed_out' })), 'mock', false).text).toMatch(
      /Timed out/,
    );
    const review = describeRequest(
      req(pay('a', { status: 'needs_review', flags: ['late_success'] })),
      'mock',
      false,
    );
    expect(review.tone).toBe('warn');
    expect(review.text).toMatch(/not recorded/);
    // Succeeded but doubted by the gateway: not shown as a success.
    expect(
      describeRequest(
        req(pay('a', { status: 'succeeded', flags: ['unverified_success'] })),
        'mock',
        false,
      ).text,
    ).toMatch(/^Needs review/);
    expect(describeRequest(req(null), 'mock', false).text).toMatch(/could not be reached/);
  });
});
