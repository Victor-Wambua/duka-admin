import { useMemo, useState } from 'react';
import type { OrderSummary, PaymentDto } from '@shared/dto.js';
import { useAuth } from '../auth';
import { errorMessage, post } from '../lib/api';
import { displayPhone, formatDateTime, formatKes } from '../lib/format';
import { useResource } from '../lib/useResource';
import { Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { PaymentCard } from '../ui/PaymentCard';
import { useGatewayFeed, useGatewayStatus } from '../lib/gateway';
import { GatewayTab, needsAttention } from './GatewayTab';
import { Empty, ErrorBox, Skeleton } from '../ui/States';
import { useToast } from '../ui/Toast';

type Tab = 'inbox' | 'excess' | 'history' | 'gateway';
type Filter = 'all' | 'ready' | 'partial' | 'overpay' | 'ambiguous' | 'unmatched' | 'duplicate';

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'ready', label: 'Ready to confirm' },
  { key: 'partial', label: 'Partial' },
  { key: 'overpay', label: 'Overpaid' },
  { key: 'ambiguous', label: 'Ambiguous' },
  { key: 'unmatched', label: 'Unmatched' },
  { key: 'duplicate', label: 'Possible duplicates' },
];

/** Easy wins first: clean matches, then the ones that need a decision, then the unmatched. */
function rank(p: PaymentDto): number {
  if (p.duplicateOfId !== null) return 4;
  switch (p.match?.kind) {
    case 'exact':
      return 0;
    case 'partial':
      return 1;
    case 'overpay':
      return 2;
    case 'ambiguous':
      return 3;
    default:
      return 5;
  }
}

function matchesFilter(p: PaymentDto, f: Filter): boolean {
  const k = p.match?.kind;
  switch (f) {
    case 'all':
      return true;
    case 'ready':
      return k === 'exact' && !p.duplicateOfId;
    case 'duplicate':
      return p.duplicateOfId !== null || p.alreadyPaidOrderNumber !== null;
    default:
      return k === f;
  }
}

export function PaymentsPage() {
  const { can } = useAuth();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('inbox');
  const [filter, setFilter] = useState<Filter>('all');
  const gateway = useGatewayStatus();
  const feed = useGatewayFeed(!!gateway?.configured);
  const list = useResource<{ payments: PaymentDto[] }>(
    tab === 'gateway' ? null : `/payments?bucket=${tab}`,
    tab === 'inbox' ? 30_000 : 0,
  );
  const [busyId, setBusyId] = useState<number | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [picking, setPicking] = useState<PaymentDto | null>(null);
  const [dismissing, setDismissing] = useState<PaymentDto | null>(null);
  const [refunding, setRefunding] = useState<PaymentDto | null>(null);

  const payments = useMemo(() => list.data?.payments ?? [], [list.data]);
  const counts = useMemo(
    () =>
      Object.fromEntries(
        FILTERS.map((f) => [f.key, payments.filter((p) => matchesFilter(p, f.key)).length]),
      ) as Record<Filter, number>,
    [payments],
  );
  const shown =
    tab === 'inbox'
      ? payments
          .filter((p) => matchesFilter(p, filter))
          .sort((a, b) => rank(a) - rank(b) || b.receivedAt - a.receivedAt)
      : payments;

  const confirm = async (
    p: PaymentDto,
    orderId: number,
    opts: { acknowledgeDuplicate: boolean; amountKes?: number },
  ) => {
    setBusyId(p.id);
    const before = list.data;
    // Optimistic: take the card out of the inbox straight away; put it back if the server refuses.
    list.setData((prev) => prev && { payments: prev.payments.filter((x) => x.id !== p.id) });
    try {
      const res = await post<{
        result: { allocatedKes: number; excessKes: number; orderStatus: string };
      }>(`/payments/${p.id}/confirm`, { orderId, ...opts });
      const r = res.result;
      toast(
        `${formatKes(r.allocatedKes)} applied${r.excessKes > 0 ? `, ${formatKes(r.excessKes)} left over` : ''}${r.orderStatus === 'paid' ? '. Order is paid.' : ''}`,
        'ok',
      );
      void list.reload();
    } catch (e) {
      list.setData(() => before);
      toast(errorMessage(e), 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Payments</h1>
          <p>
            M-Pesa money that has arrived, and the orders it probably belongs to. A person confirms
            every match.
          </p>
        </div>
        {can('payments:ingest') ? (
          <div className="page-actions">
            <button type="button" className="btn btn-primary" onClick={() => setAddOpen(true)}>
              <Icon name="upload" size={16} /> Add payments
            </button>
          </div>
        ) : null}
      </header>

      <div
        className="seg"
        role="tablist"
        aria-label="Payment queues"
        style={{ marginBottom: 'var(--s-4)' }}
      >
        {(
          [
            ['inbox', 'Inbox'],
            ['excess', 'Excess to settle'],
            ['history', 'History'],
            ...(gateway?.configured ? [['gateway', 'Gateway']] : []),
          ] as [Tab, string][]
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
          >
            {label}
            {k === 'inbox' && tab === 'inbox' && list.data ? ` (${payments.length})` : ''}
            {k === 'gateway' && needsAttention(feed.items) > 0
              ? ` (${needsAttention(feed.items)})`
              : ''}
          </button>
        ))}
      </div>

      {tab === 'inbox' ? (
        <div
          className="chips"
          role="group"
          aria-label="Filter the inbox"
          style={{ marginBottom: 'var(--s-4)' }}
        >
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              className="chip"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
              <span className="n">{counts[f.key]}</span>
            </button>
          ))}
        </div>
      ) : null}

      {tab === 'gateway' && gateway?.configured ? (
        <GatewayTab feed={feed} status={gateway} onChanged={() => void list.reload()} />
      ) : null}

      {list.error && !list.data ? (
        <ErrorBox error={list.error} onRetry={() => void list.reload()} />
      ) : null}
      {tab !== 'gateway' && !list.data && !list.error ? <Skeleton rows={4} height={120} /> : null}

      {list.data && tab === 'inbox' ? (
        shown.length === 0 ? (
          <Empty
            icon="payments"
            title={payments.length === 0 ? 'The inbox is clear' : 'Nothing in this filter'}
          >
            {payments.length === 0
              ? 'Paste M-Pesa messages or import a statement to see new payments here.'
              : 'Try another filter.'}
          </Empty>
        ) : (
          <ul className="pcards">
            {shown.map((p) => (
              <PaymentCard
                key={p.id}
                payment={p}
                canConfirm={can('payments:confirm')}
                canResolve={can('payments:resolve')}
                busy={busyId === p.id}
                onConfirm={(orderId, opts) => void confirm(p, orderId, opts)}
                onPick={() => setPicking(p)}
                onDismiss={() => setDismissing(p)}
              />
            ))}
          </ul>
        )
      ) : null}

      {list.data && tab === 'excess' ? (
        shown.length === 0 ? (
          <Empty icon="check" title="No excess money waiting">
            Overpayments and payments left over from cancelled orders show up here until they are
            settled.
          </Empty>
        ) : (
          <ul className="pcards">
            {shown.map((p) => (
              <li key={p.id} className="pcard">
                <div className="pcard-main">
                  <div>
                    <div className="pcard-amount">{formatKes(p.unallocatedKes)}</div>
                    <div className="muted">
                      of {formatKes(p.amountKes)} · {formatDateTime(p.receivedAt)}
                    </div>
                  </div>
                  <div className="pcard-who">
                    <strong>
                      {p.payerName ?? (p.method === 'cash' ? 'Cash payment' : 'Unknown sender')}
                    </strong>
                    <span className="muted">{p.payerPhone ? displayPhone(p.payerPhone) : ''}</span>
                    <span className="mono muted">{p.txCode ?? ''}</span>
                  </div>
                </div>
                <div className="pcard-actions">
                  {can('payments:confirm') ? (
                    <button type="button" className="btn" onClick={() => setPicking(p)}>
                      Apply to another order
                    </button>
                  ) : null}
                  {can('payments:resolve') ? (
                    <button type="button" className="btn" onClick={() => setRefunding(p)}>
                      Record refund
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )
      ) : null}

      {list.data && tab === 'history' ? (
        <div
          className="table-wrap"
          tabIndex={0}
          role="region"
          aria-label="Table, scrolls sideways on narrow screens"
        >
          <table className="t">
            <caption className="sr-only">Recent payments</caption>
            <thead>
              <tr>
                <th>Received</th>
                <th>Code</th>
                <th>From</th>
                <th>Status</th>
                <th className="num">Amount</th>
                <th className="num">Applied</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id}>
                  <td className="muted">{formatDateTime(p.receivedAt)}</td>
                  <td className="mono">{p.method === 'cash' ? 'Cash' : p.txCode}</td>
                  <td>{p.payerName ?? (p.source === 'gateway' ? 'Gateway' : '')}</td>
                  <td>
                    <span
                      className={`badge ${p.status === 'confirmed' ? 'paid' : p.status === 'pending' ? 'packed' : 'completed'}`}
                    >
                      {p.status}
                    </span>
                  </td>
                  <td className="num">{formatKes(p.amountKes)}</td>
                  <td className="num">{formatKes(p.allocatedKes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {addOpen ? (
        <AddPaymentsDialog
          onClose={() => setAddOpen(false)}
          onDone={() => {
            void list.reload();
          }}
        />
      ) : null}
      {picking ? (
        <OrderPicker
          payment={picking}
          onClose={() => setPicking(null)}
          onPick={(o) => {
            const p = picking;
            setPicking(null);
            void confirm(p, o.id, { acknowledgeDuplicate: true });
          }}
        />
      ) : null}
      {dismissing ? (
        <ReasonDialog
          title="Dismiss this payment?"
          help="Use this for money that is not a shop sale. It is left out of takings but stays in the record."
          chips={['Not a shop payment', 'Personal transfer', 'Paid twice: refund customer']}
          confirmLabel="Dismiss"
          onClose={() => setDismissing(null)}
          onSubmit={async (reason) => {
            await post(`/payments/${dismissing.id}/dismiss`, { reason });
            toast('Payment dismissed', 'ok');
            setDismissing(null);
            void list.reload();
          }}
        />
      ) : null}
      {refunding ? (
        <ReasonDialog
          title={`Record refund of ${formatKes(refunding.unallocatedKes)}`}
          help="Do the refund in M-Pesa first, then write the reversal code or how you returned it."
          chips={['Refunded by M-Pesa reversal', 'Returned in cash']}
          confirmLabel="Record refund"
          onClose={() => setRefunding(null)}
          onSubmit={async (note) => {
            await post(`/payments/${refunding.id}/refund`, { note });
            toast('Refund recorded', 'ok');
            setRefunding(null);
            void list.reload();
          }}
        />
      ) : null}
    </>
  );
}

export function ReasonDialog({
  title,
  help,
  chips,
  confirmLabel,
  onClose,
  onSubmit,
}: {
  title: string;
  help: string;
  chips: string[];
  confirmLabel: string;
  onClose: () => void;
  onSubmit: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      onSubmit={() => {
        setBusy(true);
        onSubmit(reason.trim())
          .catch((e) => setError(errorMessage(e)))
          .finally(() => setBusy(false));
      }}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy || reason.trim().length < 3}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <p>{help}</p>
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
      <div className="chips">
        {chips.map((c) => (
          <button key={c} type="button" className="chip" onClick={() => setReason(c)}>
            {c}
          </button>
        ))}
      </div>
      {error ? (
        <div className="inline-error" role="alert">
          {error}
        </div>
      ) : null}
    </Dialog>
  );
}

function OrderPicker({
  payment,
  onClose,
  onPick,
}: {
  payment: PaymentDto;
  onClose: () => void;
  onPick: (o: OrderSummary) => void;
}) {
  const [q, setQ] = useState('');
  const query = `/orders?status=new&limit=20${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`;
  const orders = useResource<{ items: OrderSummary[] }>(query);
  return (
    <Dialog open onClose={onClose} title={`Match ${formatKes(payment.unallocatedKes)} to an order`}>
      <p className="muted">
        Showing orders still waiting for money. Pick the one this payment is for.
      </p>
      <div className="searchbox">
        <Icon name="search" size={16} />
        <input
          className="input"
          aria-label="Search orders"
          placeholder="Order number, name or phone"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoFocus
        />
      </div>
      {orders.error ? <ErrorBox error={orders.error} onRetry={() => void orders.reload()} /> : null}
      <ul className="pick-list">
        {orders.data?.items
          .filter((o) => o.balanceKes > 0)
          .map((o) => (
            <li key={o.id}>
              <button type="button" onClick={() => onPick(o)}>
                <span>
                  <strong>{o.number}</strong> {o.customerName}
                  <span className="muted"> · {formatDateTime(o.createdAt)}</span>
                </span>
                <strong>{formatKes(o.balanceKes)} due</strong>
              </button>
            </li>
          ))}
        {orders.data && orders.data.items.filter((o) => o.balanceKes > 0).length === 0 ? (
          <li className="muted" style={{ padding: 12 }}>
            No unpaid orders found.
          </li>
        ) : null}
      </ul>
    </Dialog>
  );
}

interface IngestResult {
  created: number[];
  duplicates: string[];
  failures: { raw: string; reason: string }[];
}

function AddPaymentsDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<'sms' | 'csv'>('sms');
  const [text, setText] = useState('');
  const [result, setResult] = useState<IngestResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await post<IngestResult>(mode === 'sms' ? '/payments/sms' : '/payments/csv', {
        text,
      });
      setResult(r);
      if (r.created.length > 0) onDone();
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
      variant="wide"
      title="Add M-Pesa payments"
      onSubmit={() => void submit()}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {result ? 'Done' : 'Cancel'}
          </button>
          <button className="btn btn-primary" disabled={busy || text.trim().length < 10}>
            {busy ? 'Reading…' : 'Add to inbox'}
          </button>
        </>
      }
    >
      <div className="seg" role="group" aria-label="Source">
        <button type="button" aria-pressed={mode === 'sms'} onClick={() => setMode('sms')}>
          Paste SMS text
        </button>
        <button type="button" aria-pressed={mode === 'csv'} onClick={() => setMode('csv')}>
          Import CSV
        </button>
      </div>
      {mode === 'sms' ? (
        <p className="muted">
          Paste one or many “you have received” messages. The parser reads a simplified, synthetic
          format; see <code>docs/MPESA-FORMAT.md</code>. Messages already in the inbox are skipped
          by their transaction code.
        </p>
      ) : (
        <>
          <p className="muted">
            A header row, then one payment per row. Columns:{' '}
            <code>code, time, amount, phone, name, reference</code>.
          </p>
          <input
            type="file"
            accept=".csv,text/csv,text/plain"
            aria-label="Choose a CSV file"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) setText(await f.text());
            }}
          />
        </>
      )}
      <Field label={mode === 'sms' ? 'Messages' : 'CSV contents'}>
        {(p) => (
          <textarea
            {...p}
            className="textarea mono"
            rows={8}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={
              mode === 'sms'
                ? 'SHK3A9X2PQ Confirmed. You have received Ksh1,500.00 from …'
                : 'code,time,amount,phone,name,reference'
            }
          />
        )}
      </Field>
      {error ? (
        <div className="inline-error" role="alert">
          {error}
        </div>
      ) : null}
      {result ? (
        <div role="status" className="import-result">
          <strong>{result.created.length} added</strong>
          {result.duplicates.length > 0 ? (
            <span> · {result.duplicates.length} already in the system (skipped)</span>
          ) : null}
          {result.failures.length > 0 ? (
            <>
              <span> · {result.failures.length} could not be read</span>
              <ul>
                {result.failures.slice(0, 5).map((f, i) => (
                  <li key={i}>
                    <span className="muted">{f.raw.slice(0, 60)}</span> {f.reason}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}
