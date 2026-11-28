import { useEffect, useMemo, useRef, useState } from 'react';
import type { OrderDetail } from '@shared/dto.js';
import { exceptionAdvice, isDoubtful } from '@shared/gateway.js';
import type {
  GatewayPayment,
  GatewayRecordResult,
  GatewayRequestDto,
  GatewayStatusDto,
} from '@shared/gateway.js';
import { useAuth } from '../auth';
import { ApiError, api, errorMessage, post } from '../lib/api';
import { displayPhone, formatDateTime, formatKes } from '../lib/format';
import { useGatewayStatus } from '../lib/gateway';
import { useResource } from '../lib/useResource';
import { Dialog } from '../ui/Dialog';
import { Field, parseKes } from '../ui/Field';
import { useToast } from '../ui/Toast';

export const SCENARIO_LABEL: Record<string, string> = {
  success: 'Customer pays',
  insufficient_funds: 'Not enough money in the account',
  wrong_pin: 'Customer enters the wrong PIN',
  cancelled_by_user: 'Customer cancels the prompt',
  timeout_no_callback: 'No answer at all (times out)',
  duplicate_callback: 'Pays, and M-Pesa sends the message twice',
  late_success: 'Pays too late (ends up needing review)',
  callback_then_query_disagree: 'Message says paid, the check says not (needs review)',
};

const newKey = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/** One plain sentence for where a request stands. */
export function describeRequest(
  r: GatewayRequestDto,
  mode: string | null,
  recording: boolean,
): { text: string; tone: 'info' | 'ok' | 'bad' | 'warn' } {
  const p = r.payment;
  if (!p)
    return {
      text: 'Status unavailable: the gateway could not be reached. It will update when the connection is back.',
      tone: 'warn',
    };
  const sim = mode === 'mock' ? ' (simulated by the mock gateway)' : '';
  if (isDoubtful(p) && p.status !== 'needs_review')
    return {
      text: `Needs review: ${exceptionAdvice(p.flags).why} It was not recorded.`,
      tone: 'warn',
    };
  switch (p.status) {
    case 'pending':
      return {
        text: `Waiting for the customer to approve on their phone${sim}.`,
        tone: 'info',
      };
    case 'succeeded':
      return {
        text: r.recordedPaymentId
          ? `Succeeded. Receipt ${p.mpesa_receipt ?? ''}. Recorded on this order.`
          : recording
            ? `Succeeded. Receipt ${p.mpesa_receipt ?? ''}. Recording on this order…`
            : `Succeeded. Receipt ${p.mpesa_receipt ?? ''}. Not recorded yet.`,
        tone: 'ok',
      };
    case 'failed':
      return {
        text: `Failed${p.result_desc ? `: ${p.result_desc.replace(/\.+$/, '')}` : ''}. No money was taken.`,
        tone: 'bad',
      };
    case 'cancelled':
      return { text: 'Cancelled by the customer. No money was taken.', tone: 'bad' };
    case 'timed_out':
      return {
        text: 'Timed out: no answer arrived before the deadline. If M-Pesa answers later, it will show up under Payments, Gateway, for review.',
        tone: 'bad',
      };
    case 'needs_review':
      return {
        text: `Needs review: ${exceptionAdvice(p.flags).why} It was not recorded. See the next steps under Payments, Gateway.`,
        tone: 'warn',
      };
  }
}

export function GatewayRequests({
  order,
  onRecorded,
}: {
  order: Pick<OrderDetail, 'id' | 'number' | 'balanceKes' | 'status' | 'customerPhone'>;
  onRecorded: () => void;
}) {
  const status = useGatewayStatus();
  const { can } = useAuth();
  const toast = useToast();
  const list = useResource<{ requests: GatewayRequestDto[]; reachable: boolean }>(
    status?.configured ? `/gateway/requests?orderId=${order.id}` : null,
  );
  const [open, setOpen] = useState(false);
  const [recording, setRecording] = useState<Set<string>>(new Set());
  const [recordError, setRecordError] = useState<Record<string, string>>({});
  const tried = useRef(new Set<string>());
  const onRecordedRef = useRef(onRecorded);
  useEffect(() => {
    onRecordedRef.current = onRecorded;
  });
  const reloadList = list.reload;
  const requests = useMemo(() => list.data?.requests ?? [], [list.data]);

  const setRequest = (next: GatewayRequestDto) =>
    list.setData(
      (prev) =>
        prev && {
          ...prev,
          requests: prev.requests.map((r) => (r.gatewayId === next.gatewayId ? next : r)),
        },
    );

  const record = async (r: GatewayRequestDto) => {
    setRecording((s) => new Set(s).add(r.gatewayId));
    setRecordError(({ [r.gatewayId]: _drop, ...rest }) => rest);
    try {
      const res = await post<{ result: GatewayRecordResult }>(
        `/gateway/payments/${r.gatewayId}/record`,
        { orderId: order.id },
      );
      if (!res.result.alreadyRecorded)
        toast(
          `${formatKes(res.result.allocatedKes)} recorded${res.result.orderStatus === 'paid' ? '. Order is paid.' : ''}`,
          'ok',
        );
      await reloadList();
      onRecordedRef.current();
    } catch (e) {
      setRecordError((m) => ({ ...m, [r.gatewayId]: errorMessage(e) }));
    } finally {
      setRecording((s) => {
        const n = new Set(s);
        n.delete(r.gatewayId);
        return n;
      });
    }
  };

  // Watch what is still pending: about once a second at first, then more slowly, and never in a hidden tab.
  const pendingIds = requests
    .filter((r) => r.payment?.status === 'pending' || r.payment === null)
    .map((r) => r.gatewayId)
    .join(',');
  useEffect(() => {
    if (!pendingIds) return;
    const ids = pendingIds.split(',');
    let stopped = false;
    let waited = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState !== 'hidden') {
        await Promise.all(
          ids.map((id) =>
            api<{ request: GatewayRequestDto }>(`/gateway/requests/${id}`).then(
              (res) => !stopped && setRequest(res.request),
              () => undefined,
            ),
          ),
        );
      }
      waited += 1;
      if (!stopped) timer = setTimeout(() => void tick(), waited < 30 ? 1_000 : 4_000);
    };
    timer = setTimeout(() => void tick(), 1_000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingIds]);

  // A payment this shop asked for has succeeded: record it, once. The server is idempotent too.
  useEffect(() => {
    if (!can('payments:confirm')) return;
    for (const r of requests) {
      const p = r.payment;
      if (p?.status !== 'succeeded' || r.recordedPaymentId || isDoubtful(p)) continue;
      if (tried.current.has(r.gatewayId)) continue;
      tried.current.add(r.gatewayId);
      void record(r);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests]);

  if (!status?.configured) return null;
  const canRequest =
    can('orders:record_payment') && order.balanceKes > 0 && order.status !== 'cancelled';
  if (!canRequest && requests.length === 0) return null;

  const inFlight = requests.some((r) => r.payment?.status === 'pending');

  return (
    <section className="card card-pad od-gw" aria-labelledby="gw-h">
      <h3 id="gw-h">M-Pesa payment requests</h3>
      <p className="muted">
        {status.mode === 'mock'
          ? 'Wired to the gateway’s mock Daraja: no real money moves and no phone is prompted.'
          : 'Sent through the payments gateway.'}
      </p>
      {canRequest ? (
        <div>
          <button
            type="button"
            className="btn"
            disabled={inFlight}
            onClick={() => setOpen(true)}
            aria-describedby={inFlight ? 'gw-busy' : undefined}
          >
            Request M-Pesa payment
          </button>
          {inFlight ? (
            <span id="gw-busy" className="muted">
              {' '}
              A request is still waiting.
            </span>
          ) : null}
        </div>
      ) : null}
      {list.data && !list.data.reachable && requests.length > 0 ? (
        <p className="notice">
          The gateway could not be reached, so the statuses below may be out of date.
        </p>
      ) : null}
      {requests.length > 0 ? (
        <ul className="gw-list">
          {requests.map((r) => {
            const d = describeRequest(r, status.mode, recording.has(r.gatewayId));
            const failed = recordError[r.gatewayId];
            return (
              <li key={r.gatewayId} className={`gw-req ${d.tone}`}>
                <div className="gw-req-head">
                  <strong>{formatKes(r.amountKes)}</strong>
                  <span className="muted">
                    {r.phoneMasked ? ` to ${r.phoneMasked}` : ''} · {formatDateTime(r.createdAt)}
                    {r.requestedByName ? ` · ${r.requestedByName}` : ''}
                    {r.scenario
                      ? ` · mock scenario: ${SCENARIO_LABEL[r.scenario] ?? r.scenario}`
                      : ''}
                  </span>
                </div>
                <p className="gw-req-status" role="status">
                  {d.text}
                </p>
                {failed ? (
                  <p className="inline-error" role="alert">
                    {failed}{' '}
                    <button type="button" className="btn btn-sm" onClick={() => void record(r)}>
                      Try recording again
                    </button>
                  </p>
                ) : null}
                {r.payment?.status === 'pending' ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      void post<{ request: GatewayRequestDto }>(
                        `/gateway/requests/${r.gatewayId}/refresh`,
                      ).then(
                        (res) => setRequest(res.request),
                        (e: unknown) =>
                          toast(
                            e instanceof ApiError && e.status === 429
                              ? 'Checked a moment ago. Give it a few seconds.'
                              : errorMessage(e),
                            'error',
                          ),
                      )
                    }
                  >
                    Check now
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {open ? (
        <RequestDialog
          order={order}
          status={status}
          onClose={() => setOpen(false)}
          onCreated={() => {
            setOpen(false);
            void reloadList();
          }}
        />
      ) : null}
    </section>
  );
}

function RequestDialog({
  order,
  status,
  onClose,
  onCreated,
}: {
  order: Pick<OrderDetail, 'id' | 'number' | 'balanceKes' | 'customerPhone'>;
  status: GatewayStatusDto;
  onClose: () => void;
  onCreated: () => void;
}) {
  const cap = status.maxAmountKes;
  const initial = cap ? Math.min(order.balanceKes, cap) : order.balanceKes;
  const [phone, setPhone] = useState(order.customerPhone ? displayPhone(order.customerPhone) : '');
  const [amount, setAmount] = useState(String(initial));
  const [scenario, setScenario] = useState('success');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // One key per distinct request: a retry of the same form (a lost answer) reuses it, an edit gets a new one.
  const key = useRef<{ sig: string; value: string }>({ sig: '', value: newKey() });

  const amt = parseKes(amount);
  const amountError =
    amt === null || amt <= 0
      ? 'Enter the amount in whole shillings'
      : amt > order.balanceKes
        ? `The balance is ${formatKes(order.balanceKes)}`
        : cap && amt > cap
          ? `This demo key allows up to ${formatKes(cap)} per request`
          : undefined;

  const submit = async () => {
    if (amountError || amt === null) return;
    setBusy(true);
    setError('');
    const sig = JSON.stringify([phone.replace(/\D/g, ''), amt, status.scenarios ? scenario : '']);
    if (key.current.sig !== sig) key.current = { sig, value: newKey() };
    try {
      await post('/gateway/requests', {
        orderId: order.id,
        amountKes: amt,
        phone,
        ...(status.scenarios ? { scenario } : {}),
        idempotencyKey: key.current.value,
      });
      onCreated();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Request M-Pesa payment for ${order.number}`}
      onSubmit={() => void submit()}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy || !!amountError}>
            {busy ? 'Sending…' : 'Send request'}
          </button>
        </>
      }
    >
      <p className="muted">
        {status.mode === 'mock'
          ? 'This demo is wired to the gateway’s mock Daraja. Nothing is sent to a phone and no real money moves; the mock answers after a few seconds. Use a made-up number.'
          : 'The customer gets an M-Pesa prompt on this phone.'}
      </p>
      <div className="form-grid">
        <Field
          label="Customer phone"
          hint="Prefilled from the order. The gateway shows it back masked."
        >
          {(p) => (
            <input
              {...p}
              className="input"
              type="tel"
              inputMode="tel"
              autoComplete="off"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              required
              autoFocus
            />
          )}
        </Field>
        <Field
          label="Amount (KES)"
          error={amountError}
          hint={`Balance ${formatKes(order.balanceKes)}${cap && order.balanceKes > cap ? `. The demo key allows up to ${formatKes(cap)} per request, so the rest stays due` : ''}`}
        >
          {(p) => (
            <input
              {...p}
              className="input"
              inputMode="numeric"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
          )}
        </Field>
        {status.scenarios ? (
          <Field
            className="span-2"
            label="Mock scenario (demo only)"
            hint="Only the mock gateway has scenarios. They are how this demo shows every outcome, including the ones that need a person."
          >
            {(p) => (
              <select
                {...p}
                className="select"
                value={scenario}
                onChange={(e) => setScenario(e.target.value)}
              >
                {status.scenarios?.map((s) => (
                  <option key={s} value={s}>
                    {SCENARIO_LABEL[s] ?? s}
                  </option>
                ))}
              </select>
            )}
          </Field>
        ) : null}
      </div>
      {error ? (
        <div className="inline-error" role="alert">
          {error}
        </div>
      ) : null}
    </Dialog>
  );
}

export type { GatewayPayment };
