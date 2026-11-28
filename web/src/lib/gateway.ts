import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  GatewayPayment,
  GatewayRequestDto,
  GatewayStatusDto,
  GatewayTriageItem,
} from '@shared/gateway.js';
import { ApiError, api, post } from './api';
import { createFeedPoller } from './feedPoller';
import type { FeedPage, FeedPoller, PollState } from './feedPoller';
import { nowMs } from './now';

/** Everything the web app knows about the gateway comes through the app's own /api/gateway routes. */

let statusCache: { at: number; value: Promise<GatewayStatusDto> } | null = null;

export function loadGatewayStatus(force = false): Promise<GatewayStatusDto> {
  if (!force && statusCache && Date.now() - statusCache.at < 60_000) return statusCache.value;
  const value = api<GatewayStatusDto>('/gateway/status');
  statusCache = { at: Date.now(), value };
  value.catch(() => {
    if (statusCache?.value === value) statusCache = null;
  });
  return value;
}

export function useGatewayStatus(): GatewayStatusDto | null {
  const [status, setStatus] = useState<GatewayStatusDto | null>(null);
  useEffect(() => {
    let live = true;
    loadGatewayStatus().then(
      (s) => live && setStatus(s),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return status;
}

/** Newest payments first, and only the recent past: the demo merchant is shared, so the feed can be long. */
export const FEED_WINDOW_MS = 24 * 3_600_000;

export interface GatewayFeed {
  state: PollState;
  lastCheckedAt: number | null;
  items: GatewayTriageItem[] | null;
  /** Re-read where each payment stands (after something was recorded or dismissed). */
  refresh: () => Promise<void>;
  checkNow: () => void;
}

export function useGatewayFeed(enabled: boolean): GatewayFeed {
  const [state, setState] = useState<PollState>('starting');
  const [lastCheckedAt, setLast] = useState<number | null>(null);
  const [items, setItems] = useState<GatewayTriageItem[] | null>(null);
  const payments = useRef<GatewayPayment[]>([]);
  const poller = useRef<FeedPoller | null>(null);

  const triage = useCallback(async (list: GatewayPayment[]) => {
    const cutoff = nowMs() - FEED_WINDOW_MS;
    const recent = list
      .filter((p) => Date.parse(p.created_at) >= cutoff)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 300);
    const res = await post<{ items: GatewayTriageItem[] }>('/gateway/triage', { payments: recent });
    setItems(res.items);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const p = createFeedPoller({
      fetchPage: async (since, limit) => {
        const q = new URLSearchParams({ limit: String(limit) });
        if (since) q.set('since', since);
        return api<FeedPage>(`/gateway/feed?${q}`);
      },
      onPayments: (list) => {
        payments.current = list;
        void triage(list).catch(() => undefined);
      },
      onState: (s, info) => {
        setState(s);
        setLast(info.lastCheckedAt);
      },
      hidden: () => document.visibilityState === 'hidden',
      retryAfterMs: (e) => {
        const secs =
          e instanceof ApiError
            ? (e.details as { retryAfterSeconds?: number | null } | undefined)?.retryAfterSeconds
            : undefined;
        return secs ? secs * 1000 : undefined;
      },
    });
    poller.current = p;
    p.start();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void p.pollNow();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      p.stop();
      poller.current = null;
    };
  }, [enabled, triage]);

  const refresh = useCallback(() => triage(payments.current).catch(() => undefined), [triage]);
  const checkNow = useCallback(() => void poller.current?.pollNow(), []);
  return { state, lastCheckedAt, items, refresh, checkNow };
}

export type { GatewayRequestDto };
