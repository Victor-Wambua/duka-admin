import type { GatewayFeedItem, GatewayPayment } from '@shared/gateway.js';

/**
 * Polls the gateway feed through the app's API. It keeps the cursor, backs off while nothing
 * changes or while the gateway is unreachable, and pauses while the tab is hidden. It knows
 * nothing about React or fetch: the caller passes in how to read a page and how to schedule.
 */

export const POLL = {
  baseMs: 4_000,
  maxIdleMs: 30_000,
  maxErrorMs: 60_000,
  pageSize: 200,
  maxPages: 10,
};

export type PollState = 'starting' | 'live' | 'offline' | 'paused';

/** The next wait. A change resets to the base; quiet doubles up to a ceiling; an error doubles to a higher one. */
export function nextDelay(
  previousMs: number,
  outcome: { changed: boolean } | { error: true; retryAfterMs?: number },
): number {
  if ('error' in outcome) {
    const doubled = Math.min(previousMs * 2, POLL.maxErrorMs);
    return Math.max(doubled, outcome.retryAfterMs ?? 0);
  }
  return outcome.changed
    ? POLL.baseMs
    : Math.min(Math.max(previousMs, POLL.baseMs) * 2, POLL.maxIdleMs);
}

export interface FeedPage {
  items: GatewayFeedItem[];
  nextCursor: string;
}

export interface PollerDeps {
  fetchPage: (since: string | undefined, limit: number) => Promise<FeedPage>;
  /** Called with the latest snapshot of every payment seen so far, whenever it changes (and once at the start). */
  onPayments: (payments: GatewayPayment[]) => void;
  onState: (state: PollState, info: { lastCheckedAt: number | null; error: unknown }) => void;
  hidden: () => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  retryAfterMs?: (error: unknown) => number | undefined;
}

export interface FeedPoller {
  start(): void;
  stop(): void;
  /** Check straight away, and keep the schedule going afterwards. */
  pollNow(): Promise<void>;
  /** For tests and the page: the delay that will apply after the current wait. */
  readonly delay: number;
}

export function createFeedPoller(deps: PollerDeps): FeedPoller {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const payments = new Map<string, GatewayPayment>();
  let cursor: string | undefined;
  let delay: number = POLL.baseMs;
  let timer: unknown;
  let running = false;
  let inFlight: Promise<void> | null = null;
  let lastCheckedAt: number | null = null;
  let first = true;

  const emit = () => deps.onPayments([...payments.values()]);

  async function once(): Promise<void> {
    let changed = false;
    try {
      // The first call catches up on everything the gateway has; later ones fetch only what is new.
      for (let page = 0; page < POLL.maxPages; page++) {
        const res = await deps.fetchPage(cursor, POLL.pageSize);
        for (const item of res.items) {
          const prev = payments.get(item.payment.id);
          if (
            !prev ||
            prev.updated_at !== item.payment.updated_at ||
            prev.status !== item.payment.status
          ) {
            payments.set(item.payment.id, item.payment);
            changed = true;
          }
        }
        cursor = res.nextCursor;
        if (res.items.length < POLL.pageSize) break;
      }
      lastCheckedAt = now();
      delay = nextDelay(delay, { changed });
      if (changed || first) emit();
      first = false;
      deps.onState('live', { lastCheckedAt, error: null });
    } catch (error) {
      const retryAfterMs = deps.retryAfterMs?.(error);
      delay = nextDelay(
        delay,
        retryAfterMs === undefined ? { error: true } : { error: true, retryAfterMs },
      );
      deps.onState('offline', { lastCheckedAt, error });
    }
  }

  function schedule() {
    if (!running) return;
    clearTimer(timer);
    timer = setTimer(() => void tick(), delay);
  }

  async function tick(): Promise<void> {
    if (!running) return;
    if (deps.hidden()) {
      // Nothing runs while the tab is hidden; `pollNow` on becoming visible picks it back up.
      deps.onState('paused', { lastCheckedAt, error: null });
      return;
    }
    inFlight ??= once().finally(() => {
      inFlight = null;
    });
    await inFlight;
    schedule();
  }

  return {
    get delay() {
      return delay;
    },
    start() {
      if (running) return;
      running = true;
      first = true;
      deps.onState('starting', { lastCheckedAt, error: null });
      void tick();
    },
    stop() {
      running = false;
      clearTimer(timer);
    },
    async pollNow() {
      if (!running) return;
      clearTimer(timer);
      delay = POLL.baseMs;
      await tick();
    },
  };
}
