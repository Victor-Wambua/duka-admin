import { useState } from 'react';
import type {
  GatewayReconciliationException,
  GatewayReconciliationView,
  GatewayStatusDto,
} from '@shared/gateway.js';
import { GATEWAY_STATUSES, GATEWAY_STATUS_LABEL } from '@shared/gateway.js';
import { useAuth } from '../auth';
import { post } from '../lib/api';
import { formatDay, formatKes } from '../lib/format';
import type { Resource } from '../lib/useResource';
import { Icon } from '../ui/Icon';
import { Skeleton } from '../ui/States';
import { useToast } from '../ui/Toast';
import { ReasonDialog } from './Payments';

const TYPE_LABEL: Record<string, string> = {
  late_success: 'Paid after the deadline',
  callback_query_mismatch: 'Message and check disagree',
  callback_field_mismatch: 'Message did not match the request',
  unverified_success: 'Success not verified',
  push_outcome_unknown: 'Prompt outcome unknown',
  stuck_pending: 'Still waiting past the deadline',
  duplicate_callbacks_ignored: 'Repeated messages ignored',
  ledger_unbalanced: 'Gateway books do not balance',
};

/** Unresolved gateway exceptions for the day, or null while unknown. */
export const unresolvedCount = (rec: Resource<GatewayReconciliationView>): number | null =>
  rec.data ? rec.data.unresolvedExceptions : null;

export function GatewayClose({
  day,
  status,
  rec,
  closed,
}: {
  day: string;
  status: GatewayStatusDto;
  rec: Resource<GatewayReconciliationView>;
  closed: boolean;
}) {
  const { can } = useAuth();
  const toast = useToast();
  const [dismissing, setDismissing] = useState<GatewayReconciliationException | null>(null);
  const v = rec.data;
  const r = v?.reconciliation;

  return (
    <section className="card" aria-labelledby="r-gw" style={{ marginTop: 'var(--s-4)' }}>
      <div className="card-head">
        <h2 id="r-gw">Payments gateway, {formatDay(day)}</h2>
        {v ? (
          v.reconciliation.ledger.balanced ? (
            <span className="badge paid">Ledger balanced</span>
          ) : (
            <span className="badge bad">Ledger not balanced</span>
          )
        ) : null}
      </div>
      <div className="card-pad" style={{ display: 'grid', gap: 'var(--s-3)' }}>
        <p className="muted">
          What the gateway recorded for this Nairobi day, from its own books.{' '}
          {status.mode === 'mock' ? 'It is the mock Daraja, so no real money moved. ' : ''}
          {status.publishableKey
            ? 'The demo merchant is shared by everyone trying the demos, so these totals include other people’s test payments.'
            : ''}
        </p>

        {!v && !rec.error ? <Skeleton rows={3} height={32} /> : null}
        {rec.error && !v ? (
          <div className="notice" role="alert">
            The gateway could not be checked ({rec.error.message}). Its totals are not part of this
            close; the cash and M-Pesa figures above come from this shop’s own records.{' '}
            <button type="button" className="btn btn-sm" onClick={() => void rec.reload()}>
              <Icon name="refresh" size={14} /> Try again
            </button>
          </div>
        ) : null}

        {v && r ? (
          <>
            <div
              className="table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Table, scrolls sideways on narrow screens"
            >
              <table className="t">
                <caption className="sr-only">Gateway payments by status</caption>
                <thead>
                  <tr>
                    <th>Status</th>
                    <th className="num">Payments</th>
                    <th className="num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {GATEWAY_STATUSES.filter((s) => r.by_status[s]?.count).map((s) => (
                    <tr key={s}>
                      <td>{GATEWAY_STATUS_LABEL[s]}</td>
                      <td className="num">{r.by_status[s].count}</td>
                      <td className="num">{formatKes(r.by_status[s].amount_kes)}</td>
                    </tr>
                  ))}
                  <tr>
                    <td>
                      <strong>All payments</strong>
                    </td>
                    <td className="num">
                      <strong>{r.totals.count}</strong>
                    </td>
                    <td className="num">
                      <strong>{formatKes(r.totals.amount_kes)}</strong>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <dl className="ledger-list">
              <div>
                <dt>Gateway books for the day</dt>
                <dd className={r.ledger.day.balanced ? 'pos' : 'neg'}>
                  {r.ledger.day.balanced ? 'Debits equal credits' : 'Debits do not equal credits'}
                </dd>
              </div>
              <div>
                <dt>Recorded in this shop from the gateway</dt>
                <dd>
                  {v.recordedHere.count} payment{v.recordedHere.count === 1 ? '' : 's'},{' '}
                  {formatKes(v.recordedHere.amountKes)}
                </dd>
              </div>
              {r.unmatched_callbacks > 0 ? (
                <div>
                  <dt>Callbacks that matched no payment</dt>
                  <dd className="neg">{r.unmatched_callbacks}</dd>
                </div>
              ) : null}
            </dl>
            {r.by_status.succeeded.amount_kes > v.recordedHere.amountKes ? (
              <p className="muted">
                {formatKes(r.by_status.succeeded.amount_kes - v.recordedHere.amountKes)} that
                succeeded at the gateway is not recorded in this shop: payments made elsewhere, not
                matched to an order here, or not recorded yet.
              </p>
            ) : null}

            <h3 className="od-h">Exceptions</h3>
            {v.exceptions.length === 0 ? (
              <p>No exceptions. Nothing at the gateway needs a person for this day.</p>
            ) : (
              <ul className="gw-list">
                {v.exceptions.map((e, i) => (
                  <li
                    key={`${e.type}-${e.payment_id ?? i}`}
                    className={`gw-req ${e.resolved ? 'ok' : e.needsAction ? 'warn' : 'info'}`}
                  >
                    <div className="gw-req-head">
                      <strong>{TYPE_LABEL[e.type] ?? e.type.replace(/_/g, ' ')}</strong>
                      <span className="muted">
                        {e.reference ? ` · ref ${e.reference}` : ''}
                        {e.amount ? ` · ${formatKes(e.amount)}` : ''}
                        {e.count ? ` · ${e.count} times` : ''}
                        {e.orderNumber
                          ? ` · order ${e.orderNumber}`
                          : e.reference
                            ? ' · not an order in this shop'
                            : ''}
                      </span>{' '}
                      {e.resolved && e.needsAction ? (
                        <span className="badge paid">Dealt with</span>
                      ) : !e.needsAction ? (
                        <span className="badge plain">For information</span>
                      ) : (
                        <span className="badge warn">Unresolved</span>
                      )}
                    </div>
                    <p>{e.why}</p>
                    {!e.resolved && e.nextSteps.length ? (
                      <ol className="gw-steps">
                        {e.nextSteps.map((s) => (
                          <li key={s}>{s}</li>
                        ))}
                      </ol>
                    ) : null}
                    {!e.resolved && e.needsAction && e.payment_id && can('payments:resolve') ? (
                      <button type="button" className="btn btn-sm" onClick={() => setDismissing(e)}>
                        Dismiss
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {v.unresolvedExceptions > 0 && !closed ? (
              <p className="notice">
                {v.unresolvedExceptions} unresolved gateway exception
                {v.unresolvedExceptions === 1 ? '' : 's'}. Deal with{' '}
                {v.unresolvedExceptions === 1 ? 'it' : 'them'} here or in{' '}
                <a href="#/payments">Payments, Gateway</a>, or close with an acknowledgement.
              </p>
            ) : null}
          </>
        ) : null}
      </div>
      {dismissing ? (
        <ReasonDialog
          title={`Dismiss this exception (${dismissing.reference ?? dismissing.payment_id})?`}
          help="Use this once you have checked the M-Pesa statement and dealt with it, or when it is not a payment for this shop. It stays on record."
          chips={[
            'Checked the statement: no money arrived',
            'Recorded by hand',
            'Made on another demo',
          ]}
          confirmLabel="Dismiss"
          onClose={() => setDismissing(null)}
          onSubmit={async (reason) => {
            await post(`/gateway/payments/${dismissing.payment_id}/dismiss`, { reason });
            toast('Dismissed', 'ok');
            setDismissing(null);
            await rec.reload();
          }}
        />
      ) : null}
    </section>
  );
}
