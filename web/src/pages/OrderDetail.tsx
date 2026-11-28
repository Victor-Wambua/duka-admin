import { useState } from 'react';
import type { OrderDetail as Detail } from '@shared/dto.js';
import type { OrderStatus } from '@shared/constants.js';
import { STATUS_LABEL } from '@shared/constants.js';
import { transitionPermission } from '@shared/transitions.js';
import { useAuth } from '../auth';
import { errorMessage, post } from '../lib/api';
import { describeAudit } from '../lib/audit';
import { displayPhone, formatDateTime, formatKes } from '../lib/format';
import { useResource } from '../lib/useResource';
import { ChannelTag, StatusBadge } from '../ui/Badges';
import { Dialog } from '../ui/Dialog';
import { Field, parseKes } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { ErrorBox, Skeleton } from '../ui/States';
import { GatewayRequests } from './GatewayRequests';
import { useToast } from '../ui/Toast';

const ACTION_LABEL: Partial<Record<OrderStatus, string>> = {
  packed: 'Mark packed',
  out_for_delivery: 'Send out for delivery',
  ready_for_pickup: 'Ready for pickup',
  completed: 'Mark completed',
};

export function OrderDrawer({
  id,
  onClose,
  onChanged,
}: {
  id: number;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { data, error, reload, setData } = useResource<Detail>(`/orders/${id}`);
  const { can } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [payMethod, setPayMethod] = useState<'cash' | 'mpesa'>('cash');
  const [amount, setAmount] = useState('');
  const [code, setCode] = useState('');
  const [formError, setFormError] = useState('');

  const run = async (fn: () => Promise<Detail>, ok: string) => {
    setBusy(true);
    setFormError('');
    try {
      const next = await fn();
      setData(() => next);
      toast(ok, 'ok');
      onChanged();
      return true;
    } catch (e) {
      setFormError(errorMessage(e));
      void reload();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const move = (to: OrderStatus, why?: string) =>
    run(
      () => post<Detail>(`/orders/${id}/transition`, { to, from: data?.status, reason: why }),
      `Order moved to ${STATUS_LABEL[to]}`,
    );

  return (
    <Dialog open onClose={onClose} variant="drawer" title={data ? `Order ${data.number}` : 'Order'}>
      {error && !data ? <ErrorBox error={error} onRetry={() => void reload()} /> : null}
      {!data && !error ? <Skeleton rows={6} /> : null}
      {data ? (
        <>
          <div className="od-head">
            <StatusBadge status={data.status} />
            <ChannelTag channel={data.channel} />
            <span className="muted">
              <Icon name={data.deliveryMethod === 'delivery' ? 'truck' : 'store'} size={14} />{' '}
              {data.deliveryMethod === 'delivery' ? 'Delivery' : 'Pickup'}
            </span>
          </div>
          <dl className="od-facts">
            <div>
              <dt>Customer</dt>
              <dd>
                {data.customerName}
                {data.customerPhone ? (
                  <span className="muted"> · {displayPhone(data.customerPhone)}</span>
                ) : null}
              </dd>
            </div>
            {data.address ? (
              <div>
                <dt>Deliver to</dt>
                <dd>{data.address}</dd>
              </div>
            ) : null}
            {data.note ? (
              <div>
                <dt>Note</dt>
                <dd>{data.note}</dd>
              </div>
            ) : null}
            <div>
              <dt>Created</dt>
              <dd>
                {formatDateTime(data.createdAt)} by {data.createdByName ?? 'unknown'}
              </dd>
            </div>
            {data.cancelReason ? (
              <div>
                <dt>Cancelled because</dt>
                <dd>{data.cancelReason}</dd>
              </div>
            ) : null}
          </dl>

          <div
            className="table-wrap"
            tabIndex={0}
            role="region"
            aria-label="Table, scrolls sideways on narrow screens"
          >
            <table className="t">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="num">Price</th>
                  <th className="num">Qty</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((i) => (
                  <tr key={i.id}>
                    <td>{i.name}</td>
                    <td className="num">{formatKes(i.unitPriceKes)}</td>
                    <td className="num">{i.qty}</td>
                    <td className="num">{formatKes(i.lineTotalKes)}</td>
                  </tr>
                ))}
                {data.deliveryFeeKes > 0 ? (
                  <tr>
                    <td colSpan={3} className="muted">
                      Delivery fee
                    </td>
                    <td className="num">{formatKes(data.deliveryFeeKes)}</td>
                  </tr>
                ) : null}
                <tr>
                  <td colSpan={3}>
                    <strong>Total</strong>
                  </td>
                  <td className="num">
                    <strong>{formatKes(data.totalKes)}</strong>
                  </td>
                </tr>
                <tr>
                  <td colSpan={3} className="muted">
                    Paid
                  </td>
                  <td className="num">{formatKes(data.paidKes)}</td>
                </tr>
                <tr>
                  <td colSpan={3}>Balance</td>
                  <td className={`num ${data.balanceKes > 0 ? 'neg' : 'pos'}`}>
                    <strong>{formatKes(data.balanceKes)}</strong>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {formError ? (
            <div className="inline-error" role="alert">
              {formError}
            </div>
          ) : null}

          {data.nextStatuses.filter((s) => s !== 'cancelled' && s !== 'paid').length > 0 ||
          data.balanceKes > 0 ||
          data.nextStatuses.includes('cancelled') ? (
            <div className="od-actions">
              {data.nextStatuses
                .filter(
                  (s) =>
                    s !== 'cancelled' && s !== 'paid' && can(transitionPermission(data.status, s)),
                )
                .map((s) => (
                  <button
                    key={s}
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => void move(s)}
                  >
                    {ACTION_LABEL[s] ?? STATUS_LABEL[s]}
                  </button>
                ))}
              {data.nextStatuses.includes('cancelled') &&
              can(transitionPermission(data.status, 'cancelled')) ? (
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busy}
                  onClick={() => setCancelOpen(true)}
                >
                  Cancel order
                </button>
              ) : null}
            </div>
          ) : null}

          {data.balanceKes > 0 && data.status !== 'cancelled' && can('orders:record_payment') ? (
            <form
              className="card card-pad od-pay"
              onSubmit={(e) => {
                e.preventDefault();
                const amt = amount ? parseKes(amount) : undefined;
                if (amount && amt === null)
                  return setFormError('Enter the amount in whole shillings');
                void run(
                  () =>
                    post<Detail>(`/orders/${id}/payments`, {
                      method: payMethod,
                      ...(amt ? { amountKes: amt } : {}),
                      ...(payMethod === 'mpesa' ? { txCode: code } : {}),
                    }),
                  'Payment recorded',
                ).then((ok) => {
                  if (ok) {
                    setAmount('');
                    setCode('');
                  }
                });
              }}
            >
              <h3>Record a payment</h3>
              <div className="form-grid">
                <Field label="How was it paid?">
                  {(p) => (
                    <select
                      {...p}
                      className="select"
                      value={payMethod}
                      onChange={(e) => setPayMethod(e.target.value as 'cash' | 'mpesa')}
                    >
                      <option value="cash">Cash at the counter</option>
                      <option value="mpesa">M-Pesa (enter the code)</option>
                    </select>
                  )}
                </Field>
                <Field
                  label="Amount (KES)"
                  hint={`Leave empty to take the full ${formatKes(data.balanceKes)}`}
                >
                  {(p) => (
                    <input
                      {...p}
                      className="input"
                      inputMode="numeric"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                    />
                  )}
                </Field>
                {payMethod === 'mpesa' ? (
                  <Field
                    label="M-Pesa code"
                    className="span-2"
                    hint="If this code is already in the Payments inbox, that payment is used."
                  >
                    {(p) => (
                      <input
                        {...p}
                        className="input mono"
                        maxLength={10}
                        value={code}
                        onChange={(e) => setCode(e.target.value.toUpperCase())}
                        required
                      />
                    )}
                  </Field>
                ) : null}
              </div>
              <button className="btn" disabled={busy}>
                Record payment
              </button>
            </form>
          ) : null}

          <GatewayRequests
            order={data}
            onRecorded={() => {
              void reload();
              onChanged();
            }}
          />

          {data.payments.length > 0 ? (
            <section>
              <h3 className="od-h">Payments applied</h3>
              <ul className="plain-list">
                {data.payments.map((p, i) => (
                  <li key={i}>
                    <span>
                      {p.method === 'cash' ? (
                        'Cash'
                      ) : (
                        <span className="mono">M-Pesa {p.txCode}</span>
                      )}
                      {p.amountKes < 0 ? (
                        <span className="muted"> · released ({p.reason})</span>
                      ) : null}
                    </span>
                    <strong className={p.amountKes < 0 ? 'neg' : ''}>
                      {formatKes(p.amountKes)}
                    </strong>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section>
            <h3 className="od-h">Who changed what</h3>
            <ol className="timeline">
              {data.timeline.map((t) => (
                <li key={t.id}>
                  <div>{describeAudit(t)}</div>
                  <div className="muted">
                    {t.staffName ?? 'System'} · {formatDateTime(t.at)}
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <Dialog
            open={cancelOpen}
            onClose={() => setCancelOpen(false)}
            title={`Cancel ${data.number}?`}
            onSubmit={() => {
              void move('cancelled', reason).then((ok) => {
                if (ok) {
                  setCancelOpen(false);
                  setReason('');
                }
              });
            }}
            footer={
              <>
                <button type="button" className="btn" onClick={() => setCancelOpen(false)}>
                  Keep order
                </button>
                <button className="btn btn-danger" disabled={busy || reason.trim().length < 3}>
                  Cancel order
                </button>
              </>
            }
          >
            <p>
              Stock goes back on the shelf.
              {data.paidKes > 0
                ? ' The money already paid stays in the Payments excess queue until it is refunded.'
                : ''}
            </p>
            <Field label="Reason (required)">
              {(p) => (
                <input
                  {...p}
                  className="input"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  autoFocus
                />
              )}
            </Field>
          </Dialog>
        </>
      ) : null}
    </Dialog>
  );
}
