/**
 * Stands in for the live gateway in browser tests, through `page.route`: the tests never reach
 * the network. It reuses the server tests' in-memory stub and adds the little bit of timing a
 * browser test needs (a mock scenario settles a moment after the payment is created).
 */
import type { Page, Route } from '@playwright/test';
import { GatewayError } from '../../server/gateway/client';
import { createStubGateway } from '../../server/gateway/stub';
import type { StubGateway } from '../../server/gateway/stub';

export const GATEWAY_ORIGIN = 'https://mpesa-gateway.victorwambua004.workers.dev';

export interface Seen {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface FakeGateway {
  stub: StubGateway;
  seen: Seen[];
  /** How long a scenario takes to settle. */
  settleMs: number;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'Authorization, Content-Type, Idempotency-Key',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-expose-headers': 'Retry-After',
};

let receiptSeq = 0;

export async function installFakeGateway(page: Page, settleMs = 1200): Promise<FakeGateway> {
  const stub = createStubGateway({
    scenarios: [
      'success',
      'insufficient_funds',
      'wrong_pin',
      'cancelled_by_user',
      'timeout_no_callback',
      'late_success',
    ],
  });
  const fake: FakeGateway = { stub, seen: [], settleMs };

  const settle = (id: string, scenario: string) => {
    setTimeout(() => {
      try {
        switch (scenario) {
          case 'insufficient_funds':
            stub.setStatus(id, 'failed', {
              result_code: 1,
              result_desc: 'The balance is insufficient for the transaction.',
            });
            break;
          case 'wrong_pin':
            stub.setStatus(id, 'failed', {
              result_code: 2001,
              result_desc: 'The initiator information is invalid.',
            });
            break;
          case 'cancelled_by_user':
            stub.setStatus(id, 'cancelled', {
              result_code: 1032,
              result_desc: 'Request cancelled by user.',
            });
            break;
          case 'late_success':
            stub.setStatus(id, 'needs_review', {
              flags: ['late_success'],
              mpesa_receipt: `MOCKLT${String(++receiptSeq).padStart(4, '0')}`,
            });
            break;
          case 'timeout_no_callback':
            break;
          default:
            stub.setStatus(id, 'succeeded', {
              mpesa_receipt: `MOCKOK${String(++receiptSeq).padStart(4, '0')}`,
            });
        }
      } catch {
        /* the test ended */
      }
    }, fake.settleMs);
  };

  const json = (
    route: Route,
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    route.fulfill({
      status,
      headers: { ...CORS, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  await page.route(`${GATEWAY_ORIGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    let body: unknown = null;
    try {
      body = req.postDataJSON();
    } catch {
      /* no body */
    }
    fake.seen.push({
      method: req.method(),
      path: url.pathname + url.search,
      headers: await req.allHeaders(),
      body,
    });
    const path = url.pathname;
    try {
      if (path === '/v1/config') return json(route, 200, { data: await stub.config() });
      if (path === '/v1/payments' && req.method() === 'POST') {
        const input = body as { scenario?: string } & Parameters<StubGateway['createPayment']>[0];
        const { payment, replayed } = await stub.createPayment(
          input,
          req.headers()['idempotency-key'] ?? '',
        );
        if (!replayed) settle(payment.id, input.scenario ?? 'success');
        return json(route, replayed ? 200 : 202, { data: payment });
      }
      const one = /^\/v1\/payments\/([^/]+)(\/refresh)?$/.exec(path);
      if (one) {
        const id = decodeURIComponent(one[1] as string);
        return json(route, 200, {
          data: one[2] ? await stub.refreshPayment(id) : await stub.getPayment(id),
        });
      }
      if (path === '/v1/feed')
        return json(route, 200, {
          data: await stub.feed(
            url.searchParams.get('since') ?? undefined,
            Number(url.searchParams.get('limit') ?? 100),
          ),
        });
      if (path === '/v1/reconciliation')
        return json(route, 200, {
          data: await stub.reconciliation(url.searchParams.get('date') ?? ''),
        });
      return json(route, 404, { error: { code: 'not_found', message: 'No such route' } });
    } catch (e) {
      if (e instanceof GatewayError) {
        if (e.status === 0) return route.abort('connectionrefused');
        return json(route, e.status, {
          error: { code: e.code, message: e.message, field: e.field },
        });
      }
      throw e;
    }
  });
  return fake;
}
