import { useState } from 'react';
import type { ReactNode } from 'react';
import type { GatewayRecordResult, GatewayStatusDto, GatewayTriageItem } from '@shared/gateway.js';
import { GATEWAY_STATUS_LABEL } from '@shared/gateway.js';
import { useAuth } from '../auth';
import { errorMessage, post } from '../lib/api';
import { formatDateTime, formatKes, formatTime } from '../lib/format';
import type { GatewayFeed } from '../lib/gateway';
import { Empty } from '../ui/States';
import { useToast } from '../ui/Toast';
import { ReasonDialog } from './Payments';

const SHOW = 12;

/** How many items on the Gateway tab are waiting for a person, for the tab label. */
export const needsAttention = (items: GatewayTriageItem[] | null): number =>
  (items ?? []).filter((i) => ['ready', 'exception', 'unmatched', 'order_closed'].includes(i.kind))
    .length;

function Section({
  id,
  title,
  hint,
  items,
  render,
}: {
  id: string;
  title: string;
  hint?: string;
  items: GatewayTriageItem[];
  render: (i: GatewayTriageItem) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, SHOW);
  return (
    <section className="gw-sec" aria-labelledby={id}>
      <h2 id={id}>
        {title} <span className="muted">({items.length})</span>
      </h2>
      {hint ? <p className="muted">{hint}</p> : null}
      <ul className="pcards">{shown.map(render)}</ul>
      {items.length > SHOW && !all ? (
        <button type="button" className="btn btn-sm" onClick={() => setAll(true)}>
          Show all {items.length}
        </button>
      ) : null}
    </section>
  );
}

function Facts({ i }: { i: GatewayTriageItem }) {
  return (
    <>
      <div>
        <div className="pcard-amount">{formatKes(i.amountKes)}</div>
        <div className="muted">{formatDateTime(i.createdAt)}</div>
      </div>
      <div className="pcard-who">
        <strong>
          Ref <span className="mono">{i.reference}</span>
        </strong>
        <span className="muted">{i.phoneMasked}</span>
        <span className="mono muted">{i.receipt ?? 'no receipt yet'}</span>
        <span className="muted">
          {GATEWAY_STATUS_LABEL[i.status]}
          {i.requestedHere ? ' · requested from this shop' : ''}
        </span>
      </div>
    </>
  );
}

export function GatewayTab({
  feed,
  status,
  onChanged,
}: {
  feed: GatewayFeed;
  status: GatewayStatusDto;
  onChanged: () => void;
}) {
  const { can } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState<GatewayTriageItem | null>(null);
  const items = feed.items ?? [];
  const by = (k: GatewayTriageItem['kind']) => items.filter((i) => i.kind === k);

  const record = async (i: GatewayTriageItem, orderId: number | null) => {
    setBusy(i.paymentId);
    try {
      const res = await post<{ result: GatewayRecordResult }>(
        `/gateway/payments/${i.paymentId}/record`,
        orderId === null ? {} : { orderId },
      );
      const r = res.result;
      toast(
        orderId === null
          ? 'Moved to the Payments inbox'
          : `${formatKes(r.allocatedKes)} recorded${r.excessKes > 0 ? `, ${formatKes(r.excessKes)} left over` : ''}${r.orderStatus === 'paid' ? '. Order is paid.' : ''}`,
        'ok',
      );
      await feed.refresh();
      onChanged();
    } catch (e) {
      toast(errorMessage(e), 'error');
      await feed.refresh();
    } finally {
      setBusy(null);
    }
  };

  const dismissButton = (i: GatewayTriageItem) =>
    can('payments:resolve') ? (
      <button type="button" className="btn" onClick={() => setDismissing(i)}>
        Dismiss
      </button>
    ) : (
      <span className="muted">Only the owner can dismiss.</span>
    );

  const stateText =
    feed.state === 'offline'
      ? 'The gateway could not be reached. Showing what was last seen; trying again.'
      : feed.state === 'paused'
        ? 'Checking is paused while this tab is hidden.'
        : feed.state === 'starting'
          ? 'Connecting to the gateway…'
          : 'Connected to the gateway.';

  return (
    <div className="gw-tab">
      <div className="gw-note" role="note">
        <strong>
          {status.mode === 'mock'
            ? 'Mock Daraja. No real money moves.'
            : 'Payments from the gateway.'}
        </strong>{' '}
        {status.mode === 'mock'
          ? 'This demo is wired to the live gateway’s mock Daraja: the gateway, its ledger and its checks are real, M-Pesa’s side is simulated. '
          : ''}
        {status.publishableKey
          ? 'The key in a static page is a publishable read-and-create key and phone numbers come back masked; a production back office would hold a secret key on its server. '
          : ''}
        This demo merchant is shared by everyone trying the demos, so you may see other people’s
        test payments. Only a payment whose reference is an order number in this shop can be applied
        here. Showing the last 24 hours.
      </div>

      <p className="gw-state">
        <span role="status">{stateText}</span>
        {feed.lastCheckedAt ? (
          <span className="muted"> Last checked {formatTime(feed.lastCheckedAt)}.</span>
        ) : null}{' '}
        <button type="button" className="btn btn-sm" onClick={feed.checkNow}>
          Check now
        </button>
      </p>

      {feed.items === null && feed.state !== 'offline' ? (
        <p className="muted" role="status">
          Loading the gateway’s payments…
        </p>
      ) : null}
      {feed.items === null && feed.state === 'offline' ? (
        <Empty icon="alert" title="The gateway cannot be reached">
          The rest of the app works as normal. Payments you enter by hand or paste from SMS are not
          affected.
        </Empty>
      ) : null}
      {feed.items && feed.items.length === 0 ? (
        <Empty icon="payments" title="No gateway payments in the last 24 hours">
          Request an M-Pesa payment from an order and it will show up here.
        </Empty>
      ) : null}

      <Section
        id="gw-exc"
        title="Needs a person"
        hint="These were not recorded and will not be recorded automatically. The gateway is not sure the money arrived as described."
        items={by('exception')}
        render={(i) => (
          <li key={i.paymentId} className="pcard">
            <div className="pcard-main">
              <Facts i={i} />
              <div className="pcard-badges">
                <span className="badge warn">Needs review</span>
                {i.flags.map((f) => (
                  <span key={f} className="badge plain">
                    {f.replace(/_/g, ' ')}
                  </span>
                ))}
              </div>
            </div>
            <p>{i.message}</p>
            {i.nextSteps.length ? (
              <>
                <strong>What to do</strong>
                <ol className="gw-steps">
                  {i.nextSteps.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
              </>
            ) : null}
            <div className="pcard-actions">{dismissButton(i)}</div>
          </li>
        )}
      />

      <Section
        id="gw-ready"
        title="Ready to record"
        hint="The reference names an order in this shop. Recording applies the payment exactly as confirming one from the inbox does."
        items={by('ready')}
        render={(i) => (
          <li key={i.paymentId} className="pcard">
            <div className="pcard-main">
              <Facts i={i} />
              <div className="pcard-badges">
                <span className="badge paid">{i.match?.label}</span>
                <span className="badge high">High confidence</span>
              </div>
            </div>
            <p>
              {i.order?.number} · {i.order?.customerName} · balance{' '}
              {formatKes(i.order?.balanceKes ?? 0)}
            </p>
            <ul className="reasons">
              {i.match?.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            {can('payments:confirm') && i.order ? (
              <div className="pcard-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy === i.paymentId}
                  onClick={() => void record(i, i.order?.id ?? null)}
                >
                  Record on {i.order.number}
                </button>
              </div>
            ) : null}
          </li>
        )}
      />

      <Section
        id="gw-closed"
        title="Order cannot take it"
        items={by('order_closed')}
        render={(i) => (
          <li key={i.paymentId} className="pcard">
            <div className="pcard-main">
              <Facts i={i} />
              <div className="pcard-badges">
                <span className="badge bad">{i.order?.number} is closed to payment</span>
              </div>
            </div>
            <p>{i.message}</p>
            <div className="pcard-actions">
              {can('payments:confirm') ? (
                <button
                  type="button"
                  className="btn"
                  disabled={busy === i.paymentId}
                  onClick={() => void record(i, null)}
                >
                  Move to the Payments inbox
                </button>
              ) : null}
              {dismissButton(i)}
            </div>
          </li>
        )}
      />

      <Section
        id="gw-unmatched"
        title="Not for this shop"
        items={by('unmatched')}
        render={(i) => (
          <li key={i.paymentId} className="pcard">
            <div className="pcard-main">
              <Facts i={i} />
              <div className="pcard-badges">
                <span className="badge cancelled">No matching order</span>
              </div>
            </div>
            <p>{i.message}</p>
            <div className="pcard-actions">{dismissButton(i)}</div>
          </li>
        )}
      />

      <Section
        id="gw-progress"
        title="Waiting for the customer"
        items={by('in_progress')}
        render={(i) => (
          <li key={i.paymentId} className="pcard">
            <div className="pcard-main">
              <Facts i={i} />
              <div className="pcard-badges">
                <span className="badge packed">Pending</span>
              </div>
            </div>
            <p>{i.message}</p>
          </li>
        )}
      />

      {by('recorded').length + by('dismissed').length + by('ended').length > 0 ? (
        <details className="gw-more">
          <summary>
            Already dealt with or did not complete (
            {by('recorded').length + by('dismissed').length + by('ended').length})
          </summary>
          <div
            className="table-wrap"
            tabIndex={0}
            role="region"
            aria-label="Table, scrolls sideways on narrow screens"
          >
            <table className="t">
              <caption className="sr-only">
                Gateway payments already dealt with or not completed
              </caption>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Reference</th>
                  <th>What happened</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {[...by('recorded'), ...by('dismissed'), ...by('ended')]
                  .sort((a, b) => b.createdAt - a.createdAt)
                  .map((i) => (
                    <tr key={i.paymentId}>
                      <td className="muted">{formatDateTime(i.createdAt)}</td>
                      <td className="mono">{i.reference}</td>
                      <td>{i.message}</td>
                      <td className="num">{formatKes(i.amountKes)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}

      {dismissing ? (
        <ReasonDialog
          title={`Dismiss ${formatKes(dismissing.amountKes)} (${dismissing.reference})?`}
          help="Use this for a payment that is not for this shop, or one you dealt with by hand. It stays on record, left out of takings."
          chips={['Made on another demo', 'Not a shop payment', 'Dealt with by hand']}
          confirmLabel="Dismiss"
          onClose={() => setDismissing(null)}
          onSubmit={async (reason) => {
            await post(`/gateway/payments/${dismissing.paymentId}/dismiss`, { reason });
            toast('Dismissed', 'ok');
            setDismissing(null);
            await feed.refresh();
            onChanged();
          }}
        />
      ) : null}
    </div>
  );
}
