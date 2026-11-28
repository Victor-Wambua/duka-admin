/**
 * The one place this app talks to the payments gateway. Everything else depends on the
 * `Gateway` interface, so tests and the offline demo can swap the HTTP client for a stub
 * (`stub.ts`). It uses only `fetch`, so it runs unchanged on Node and in the browser demo.
 *
 * A static browser app cannot keep a secret: in the demo the key below is the gateway's
 * publishable demo key, public by design. A deployment with a real server would put a secret key
 * in `GATEWAY_KEY` on that server and nowhere else.
 */
import type {
  GatewayConfig,
  GatewayFeedPage,
  GatewayPayment,
  GatewayReconciliation,
} from '../../shared/gateway.js';

export interface GatewaySettings {
  baseUrl: string;
  key: string;
}

export interface CreatePaymentInput {
  amount: number;
  /** Any form the gateway accepts; the app sends 2547XXXXXXXX. */
  phone: string;
  reference: string;
  description?: string;
  /** Mock mode only. */
  scenario?: string;
}

export interface Gateway {
  /** Public, unauthenticated: mode, limits, scenarios. */
  config(): Promise<GatewayConfig>;
  /** A repeat of the same key and body returns the same payment with `replayed: true`. */
  createPayment(
    input: CreatePaymentInput,
    idempotencyKey: string,
  ): Promise<{ payment: GatewayPayment; replayed: boolean }>;
  getPayment(id: string): Promise<GatewayPayment>;
  refreshPayment(id: string): Promise<GatewayPayment>;
  feed(since?: string, limit?: number): Promise<GatewayFeedPage>;
  reconciliation(date: string): Promise<GatewayReconciliation>;
  readonly settings: { baseUrl: string; publishableKey: boolean };
}

/** Something went wrong talking to the gateway. `status` is 0 when no response arrived at all. */
export class GatewayError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly field?: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 15_000;

export function createHttpGateway(
  settings: GatewaySettings,
  fetchImpl: () => typeof fetch = () => globalThis.fetch,
): Gateway {
  const base = settings.baseUrl.replace(/\/+$/, '');

  async function call<T>(
    method: 'GET' | 'POST',
    path: string,
    opts: { body?: unknown; headers?: Record<string, string>; auth?: boolean } = {},
  ): Promise<{ data: T; status: number }> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetchImpl()(`${base}${path}`, {
        method,
        signal: ctl.signal,
        headers: {
          Accept: 'application/json',
          ...(opts.auth === false ? {} : { Authorization: `Bearer ${settings.key}` }),
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...opts.headers,
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
    } catch (e) {
      const aborted = e instanceof Error && e.name === 'AbortError';
      throw new GatewayError(
        0,
        aborted ? 'gateway_timeout' : 'gateway_unreachable',
        aborted
          ? 'The payment gateway took too long to answer.'
          : 'The payment gateway could not be reached. Check the connection and try again.',
      );
    } finally {
      clearTimeout(timer);
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const err = (json as { error?: { code?: string; message?: string; field?: string } } | null)
        ?.error;
      const retry = Number(res.headers.get('Retry-After'));
      throw new GatewayError(
        res.status,
        err?.code ?? 'gateway_error',
        err?.message ?? `The payment gateway answered ${res.status}.`,
        err?.field,
        Number.isFinite(retry) && retry > 0 ? retry : undefined,
      );
    }
    const data = (json as { data?: T } | null)?.data;
    if (data === undefined || data === null)
      throw new GatewayError(
        res.status,
        'gateway_bad_response',
        'The gateway sent an empty answer.',
      );
    return { data, status: res.status };
  }

  return {
    settings: { baseUrl: base, publishableKey: settings.key.startsWith('pk_') },
    config: async () => (await call<GatewayConfig>('GET', '/v1/config', { auth: false })).data,
    createPayment: async (input, idempotencyKey) => {
      const { data, status } = await call<GatewayPayment>('POST', '/v1/payments', {
        body: input,
        headers: { 'Idempotency-Key': idempotencyKey },
      });
      return { payment: data, replayed: status === 200 };
    },
    getPayment: async (id) =>
      (await call<GatewayPayment>('GET', `/v1/payments/${encodeURIComponent(id)}`)).data,
    refreshPayment: async (id) =>
      (await call<GatewayPayment>('POST', `/v1/payments/${encodeURIComponent(id)}/refresh`, {}))
        .data,
    feed: async (since, limit = 100) => {
      const q = new URLSearchParams({ limit: String(limit) });
      if (since) q.set('since', since);
      return (await call<GatewayFeedPage>('GET', `/v1/feed?${q}`)).data;
    },
    reconciliation: async (date) =>
      (
        await call<GatewayReconciliation>(
          'GET',
          `/v1/reconciliation?date=${encodeURIComponent(date)}`,
        )
      ).data,
  };
}
