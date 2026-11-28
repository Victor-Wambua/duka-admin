import { useState } from 'react';
import { computeClose } from '@shared/close.js';
import type { CloseRecord, DayFigures } from '@shared/dto.js';
import type { GatewayReconciliationView } from '@shared/gateway.js';
import { useGatewayStatus } from '../lib/gateway';
import { GatewayClose } from './GatewayClose';
import { useAuth } from '../auth';
import { errorMessage, post } from '../lib/api';
import { dayOf, formatDateTime, formatDay, formatKes } from '../lib/format';
import { nowMs } from '../lib/now';
import { useResource } from '../lib/useResource';
import { Field, parseKes } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { ErrorBox, Skeleton } from '../ui/States';
import { useToast } from '../ui/Toast';

interface CloseView {
  figures: DayFigures;
  close: CloseRecord | null;
  drift: { cashKes: number; mpesaKes: number } | null;
  defaultFloatKes: number;
}

const signed = (n: number) => (n > 0 ? `+${formatKes(n)}` : formatKes(n));

export function ReportsPage() {
  const { can } = useAuth();
  const [day, setDay] = useState(() => dayOf(nowMs()));
  const view = useResource<CloseView>(`/reports/close?day=${day}`);
  const history = useResource<{ closes: CloseRecord[] }>('/reports/closes');
  const gateway = useGatewayStatus();
  const rec = useResource<GatewayReconciliationView>(
    gateway?.configured ? `/gateway/reconciliation?day=${day}` : null,
  );

  const f = view.data?.figures;
  const closed = view.data?.close ?? null;
  const pending = f?.pendingPayments ?? 0;

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Reports</h1>
          <p>
            Close the day by counting cash and checking the M-Pesa statement. The system tells you
            what it expected; you tell it what you found.
          </p>
        </div>
        <div className="page-actions">
          <Field label="Day">
            {(p) => (
              <input
                {...p}
                type="date"
                className="input"
                value={day}
                max={dayOf(nowMs())}
                onChange={(e) => e.target.value && setDay(e.target.value)}
              />
            )}
          </Field>
        </div>
      </header>

      {view.error && !view.data ? (
        <ErrorBox error={view.error} onRetry={() => void view.reload()} />
      ) : null}
      {!view.data && !view.error ? <Skeleton rows={4} height={90} /> : null}

      {f ? (
        <div className="grid cols-2" style={{ alignItems: 'start' }}>
          <section className="card" aria-labelledby="r-day">
            <div className="card-head">
              <h2 id="r-day">{formatDay(day)}: what the system recorded</h2>
              {closed ? (
                <span className="badge paid">Closed</span>
              ) : (
                <span className="badge packed">Open</span>
              )}
            </div>
            <dl className="ledger-list">
              <div>
                <dt>Orders placed</dt>
                <dd>{f.orders}</dd>
              </div>
              <div>
                <dt>Sales (non-cancelled orders)</dt>
                <dd>{formatKes(f.salesKes)}</dd>
              </div>
              <div>
                <dt>Cash taken for orders</dt>
                <dd>{formatKes(f.cashKes)}</dd>
              </div>
              <div>
                <dt>M-Pesa matched to orders</dt>
                <dd>{formatKes(f.mpesaConfirmedKes)}</dd>
              </div>
              <div>
                <dt>M-Pesa still in the inbox</dt>
                <dd className={f.mpesaPendingKes > 0 ? 'neg' : ''}>
                  {formatKes(f.mpesaPendingKes)}
                </dd>
              </div>
              <div>
                <dt>M-Pesa dismissed (not sales)</dt>
                <dd>{formatKes(f.mpesaDismissedKes)}</dd>
              </div>
            </dl>
            {pending > 0 ? (
              <div className="notice" style={{ margin: '0 var(--s-4) var(--s-4)' }}>
                {pending} payment{pending === 1 ? '' : 's'} from this day{' '}
                {pending === 1 ? 'is' : 'are'} not matched to an order yet.{' '}
                <a href="#/payments">Open the inbox</a>.
              </div>
            ) : null}
          </section>

          {closed ? (
            <section className="card" aria-labelledby="r-closed">
              <div className="card-head">
                <h2 id="r-closed">Closed by {closed.closedByName}</h2>
                <span className="sub">{formatDateTime(closed.closedAt)}</span>
              </div>
              <table className="t">
                <thead>
                  <tr>
                    <th />
                    <th className="num">Expected</th>
                    <th className="num">Counted</th>
                    <th className="num">Variance</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Cash (float {formatKes(closed.openingFloatKes)})</td>
                    <td className="num">{formatKes(closed.expectedCashKes)}</td>
                    <td className="num">{formatKes(closed.countedCashKes)}</td>
                    <td className={`num ${closed.cashVarianceKes === 0 ? 'pos' : 'neg'}`}>
                      <strong>{signed(closed.cashVarianceKes)}</strong>
                    </td>
                  </tr>
                  <tr>
                    <td>M-Pesa</td>
                    <td className="num">{formatKes(closed.expectedMpesaKes)}</td>
                    <td className="num">{formatKes(closed.countedMpesaKes)}</td>
                    <td className={`num ${closed.mpesaVarianceKes === 0 ? 'pos' : 'neg'}`}>
                      <strong>{signed(closed.mpesaVarianceKes)}</strong>
                    </td>
                  </tr>
                </tbody>
              </table>
              <div className="card-pad" style={{ display: 'grid', gap: 'var(--s-2)' }}>
                {closed.note ? (
                  <p>
                    <span className="muted">Note:</span> {closed.note}
                  </p>
                ) : null}
                <p className="muted">
                  {closed.pendingPayments} payments were still unmatched when this day was closed.
                  Closes are final and cannot be edited.
                </p>
                {view.data?.drift &&
                (view.data.drift.cashKes !== 0 || view.data.drift.mpesaKes !== 0) ? (
                  <div className="notice">
                    Money has moved since the close: cash {signed(view.data.drift.cashKes)}, M-Pesa{' '}
                    {signed(view.data.drift.mpesaKes)}. The closed figures above are unchanged.
                  </div>
                ) : null}
              </div>
            </section>
          ) : can('reports:close') ? (
            <CloseForm
              key={day}
              day={day}
              figures={f}
              gatewayUnresolved={rec.data?.unresolvedExceptions ?? 0}
              defaultFloat={view.data?.defaultFloatKes ?? 0}
              onClosed={() => {
                void view.reload();
                void history.reload();
              }}
            />
          ) : null}
        </div>
      ) : null}

      {f && gateway?.configured ? (
        <GatewayClose day={day} status={gateway} rec={rec} closed={!!closed} />
      ) : null}

      <section style={{ marginTop: 'var(--s-6)' }} aria-labelledby="r-hist">
        <h2 id="r-hist" style={{ fontSize: 'var(--fs-lg)', marginBottom: 'var(--s-3)' }}>
          Recent closes
        </h2>
        {history.data ? (
          <div
            className="table-wrap"
            tabIndex={0}
            role="region"
            aria-label="Table, scrolls sideways on narrow screens"
          >
            <table className="t">
              <thead>
                <tr>
                  <th>Day</th>
                  <th>Closed by</th>
                  <th className="num">Cash variance</th>
                  <th className="num">M-Pesa variance</th>
                  <th className="num">Unmatched</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {history.data.closes.slice(0, 14).map((c) => (
                  <tr key={c.day} className="clickable" onClick={() => setDay(c.day)}>
                    <td>
                      <strong>{formatDay(c.day)}</strong>
                    </td>
                    <td>{c.closedByName}</td>
                    <td className={`num ${c.cashVarianceKes === 0 ? 'muted' : 'neg'}`}>
                      {signed(c.cashVarianceKes)}
                    </td>
                    <td className={`num ${c.mpesaVarianceKes === 0 ? 'muted' : 'neg'}`}>
                      {signed(c.mpesaVarianceKes)}
                    </td>
                    <td className="num">{c.pendingPayments}</td>
                    <td className="muted">{c.note ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Skeleton rows={4} />
        )}
      </section>

      <ExportPanel />
    </>
  );
}

function CloseForm({
  day,
  figures: f,
  gatewayUnresolved,
  defaultFloat,
  onClosed,
}: {
  day: string;
  figures: DayFigures;
  gatewayUnresolved: number;
  defaultFloat: number;
  onClosed: () => void;
}) {
  const toast = useToast();
  const [float, setFloat] = useState(String(defaultFloat));
  const [cash, setCash] = useState('');
  const [mpesa, setMpesa] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [ackPending, setAckPending] = useState(false);
  const [ackGateway, setAckGateway] = useState(false);
  const fl = parseKes(float);
  const cc = parseKes(cash);
  const cm = parseKes(mpesa);
  const preview =
    f && fl !== null && cc !== null && cm !== null
      ? computeClose({
          openingFloatKes: fl,
          cashTakingsKes: f.cashKes,
          mpesaConfirmedKes: f.mpesaConfirmedKes,
          mpesaPendingKes: f.mpesaPendingKes,
          mpesaDismissedKes: f.mpesaDismissedKes,
          countedCashKes: cc,
          countedMpesaKes: cm,
        })
      : null;
  const variance = preview
    ? Math.abs(preview.cashVarianceKes) + Math.abs(preview.mpesaVarianceKes)
    : 0;
  const pending = f?.pendingPayments ?? 0;

  const close = async () => {
    setError('');
    if (fl === null || cc === null || cm === null)
      return setError('Enter whole-shilling amounts in all three boxes');
    setBusy(true);
    try {
      await post('/reports/close', {
        day,
        openingFloatKes: fl,
        countedCashKes: cc,
        countedMpesaKes: cm,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      toast(`${formatDay(day)} is closed`, 'ok');
      onClosed();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="card"
      aria-labelledby="r-form"
      onSubmit={(e) => {
        e.preventDefault();
        void close();
      }}
    >
      <div className="card-head">
        <h2 id="r-form">Close {formatDay(day)}</h2>
      </div>
      <div className="card-pad" style={{ display: 'grid', gap: 'var(--s-3)' }}>
        <div className="form-grid">
          <Field label="Opening cash float (KES)">
            {(p) => (
              <input
                {...p}
                className="input"
                inputMode="numeric"
                value={float}
                onChange={(e) => setFloat(e.target.value)}
              />
            )}
          </Field>
          <Field label="Cash counted in the drawer (KES)">
            {(p) => (
              <input
                {...p}
                className="input"
                inputMode="numeric"
                value={cash}
                onChange={(e) => setCash(e.target.value)}
              />
            )}
          </Field>
          <Field label="M-Pesa total on the till statement (KES)" className="span-2">
            {(p) => (
              <input
                {...p}
                className="input"
                inputMode="numeric"
                value={mpesa}
                onChange={(e) => setMpesa(e.target.value)}
              />
            )}
          </Field>
        </div>
        {preview ? (
          <table className="t">
            <thead>
              <tr>
                <th />
                <th className="num">Expected</th>
                <th className="num">Variance</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Cash</td>
                <td className="num">{formatKes(preview.expectedCashKes)}</td>
                <td
                  className={`num ${preview.cashVarianceKes === 0 ? 'pos' : 'neg'}`}
                  data-testid="cash-variance"
                >
                  <strong>{signed(preview.cashVarianceKes)}</strong>
                </td>
              </tr>
              <tr>
                <td>M-Pesa</td>
                <td className="num">{formatKes(preview.expectedMpesaKes)}</td>
                <td
                  className={`num ${preview.mpesaVarianceKes === 0 ? 'pos' : 'neg'}`}
                  data-testid="mpesa-variance"
                >
                  <strong>{signed(preview.mpesaVarianceKes)}</strong>
                </td>
              </tr>
            </tbody>
          </table>
        ) : (
          <p className="muted">
            Enter the counted amounts to see the variance. A negative number means short.
          </p>
        )}
        {variance > 0 ? (
          <Field label="What do you think happened? (required for a variance)">
            {(p) => (
              <input
                {...p}
                className="input"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            )}
          </Field>
        ) : null}
        {pending > 0 ? (
          <label className="ack">
            <input
              type="checkbox"
              checked={ackPending}
              onChange={(e) => setAckPending(e.target.checked)}
            />{' '}
            Close anyway with {pending} unmatched payment{pending === 1 ? '' : 's'}
          </label>
        ) : null}
        {gatewayUnresolved > 0 ? (
          <label className="ack">
            <input
              type="checkbox"
              checked={ackGateway}
              onChange={(e) => setAckGateway(e.target.checked)}
            />{' '}
            Close anyway with {gatewayUnresolved} unresolved gateway exception
            {gatewayUnresolved === 1 ? '' : 's'}
          </label>
        ) : null}
        {error ? (
          <div className="inline-error" role="alert">
            {error}
          </div>
        ) : null}
        <button
          className="btn btn-primary"
          disabled={
            busy ||
            !preview ||
            (pending > 0 && !ackPending) ||
            (gatewayUnresolved > 0 && !ackGateway) ||
            (variance > 0 && note.trim().length < 3)
          }
        >
          Close the day
        </button>
      </div>
    </form>
  );
}

function ExportPanel() {
  const today = dayOf(nowMs());
  const [kind, setKind] = useState('sales');
  const [from, setFrom] = useState(dayOf(nowMs() - 29 * 86_400_000));
  const [to, setTo] = useState(today);
  return (
    <section className="card" style={{ marginTop: 'var(--s-6)' }} aria-labelledby="r-exp">
      <div className="card-head">
        <h2 id="r-exp">Export to CSV</h2>
        <span className="sub">opens in Excel or Sheets</span>
      </div>
      <div className="card-pad">
        <div
          className="form-grid"
          style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', alignItems: 'end' }}
        >
          <Field label="What">
            {(p) => (
              <select
                {...p}
                className="select"
                value={kind}
                onChange={(e) => setKind(e.target.value)}
              >
                <option value="sales">Daily sales and takings</option>
                <option value="orders">Orders</option>
                <option value="payments">Payments</option>
                <option value="ledger">Stock ledger</option>
              </select>
            )}
          </Field>
          <Field label="From">
            {(p) => (
              <input
                {...p}
                type="date"
                className="input"
                value={from}
                max={to}
                onChange={(e) => setFrom(e.target.value)}
              />
            )}
          </Field>
          <Field label="To">
            {(p) => (
              <input
                {...p}
                type="date"
                className="input"
                value={to}
                max={today}
                onChange={(e) => setTo(e.target.value)}
              />
            )}
          </Field>
          <a className="btn" href={`/api/reports/export/${kind}?from=${from}&to=${to}`} download>
            <Icon name="download" size={16} /> Download CSV
          </a>
        </div>
      </div>
    </section>
  );
}
