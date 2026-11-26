import { useState } from 'react';
import type { PackingOrder } from '@shared/dto.js';
import type { OrderStatus } from '@shared/constants.js';
import { STATUS_LABEL } from '@shared/constants.js';
import { errorMessage, post } from '../lib/api';
import { formatTime } from '../lib/format';
import { useResource } from '../lib/useResource';
import { StatusBadge } from '../ui/Badges';
import { Icon } from '../ui/Icon';
import { Empty, ErrorBox, Skeleton } from '../ui/States';
import { useToast } from '../ui/Toast';

type Tab = 'pack' | 'packed' | 'out';
const TABS: { key: Tab; label: string; statuses: OrderStatus[] }[] = [
  { key: 'pack', label: 'To pack', statuses: ['paid'] },
  { key: 'packed', label: 'Packed', statuses: ['packed'] },
  { key: 'out', label: 'Out / ready', statuses: ['out_for_delivery', 'ready_for_pickup'] },
];

function action(o: PackingOrder): { to: OrderStatus; label: string } | null {
  const to = o.nextStatuses[0];
  if (!to) return null;
  const labels: Partial<Record<OrderStatus, string>> = {
    packed: 'Packed',
    out_for_delivery: 'Out for delivery',
    ready_for_pickup: 'Ready for pickup',
    completed: o.deliveryMethod === 'delivery' ? 'Delivered' : 'Handed over',
  };
  return { to, label: labels[to] ?? STATUS_LABEL[to] };
}

/** The packer's whole world: a short queue with big buttons, no prices, no payments. */
export function PackingPage() {
  const toast = useToast();
  const { data, error, loading, reload, setData } = useResource<{ orders: PackingOrder[] }>(
    '/packing',
    20_000,
  );
  const [tab, setTab] = useState<Tab>('pack');
  const [busy, setBusy] = useState<number | null>(null);

  const orders = data?.orders ?? [];
  const current = TABS.find((t) => t.key === tab) as (typeof TABS)[number];
  const shown = orders.filter((o) => current.statuses.includes(o.status));

  const advance = async (o: PackingOrder, to: OrderStatus) => {
    setBusy(o.id);
    const before = data;
    // Optimistic: finished orders leave the queue immediately.
    setData(
      (prev) =>
        prev && {
          orders:
            to === 'completed'
              ? prev.orders.filter((x) => x.id !== o.id)
              : prev.orders.map((x) =>
                  x.id === o.id ? { ...x, status: to, nextStatuses: [] } : x,
                ),
        },
    );
    try {
      await post(`/orders/${o.id}/transition`, { to, from: o.status });
      toast(`${o.number}: ${STATUS_LABEL[to]}`, 'ok');
      void reload();
    } catch (e) {
      setData(() => before);
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Packing queue</h1>
          <p>Oldest paid orders first. Tick them off as you go.</p>
        </div>
        <button type="button" className="btn" onClick={() => void reload()} disabled={loading}>
          <Icon name="refresh" size={16} /> Refresh
        </button>
      </header>
      <div className="seg packer-tabs" role="tablist" aria-label="Queue">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
          >
            {t.label} ({orders.filter((o) => t.statuses.includes(o.status)).length})
          </button>
        ))}
      </div>
      {error && !data ? <ErrorBox error={error} onRetry={() => void reload()} /> : null}
      {!data && !error ? <Skeleton rows={3} height={150} /> : null}
      {data && shown.length === 0 ? (
        <Empty icon="packing" title={tab === 'pack' ? 'Nothing to pack' : 'Nothing here'}>
          New paid orders appear here by themselves.
        </Empty>
      ) : null}
      <ul className="packlist">
        {shown.map((o) => {
          const a = action(o);
          return (
            <li key={o.id} className="pack-card">
              <div className="pack-top">
                <strong className="pack-no">{o.number}</strong>
                <StatusBadge status={o.status} />
                <span className="muted">{formatTime(o.createdAt)}</span>
              </div>
              <div className="pack-who">
                <Icon name={o.deliveryMethod === 'delivery' ? 'truck' : 'store'} size={16} />{' '}
                {o.customerName}
                {o.address ? (
                  <span className="muted"> · {o.address}</span>
                ) : (
                  <span className="muted"> · customer collects</span>
                )}
              </div>
              <ul className="pack-items">
                {o.items.map((i, idx) => (
                  <li key={idx}>
                    <span className="pack-qty">{i.qty}×</span> {i.name}
                  </li>
                ))}
              </ul>
              {o.note ? <div className="notice">Note: {o.note}</div> : null}
              {a ? (
                <button
                  type="button"
                  className="btn btn-primary btn-lg"
                  disabled={busy === o.id}
                  onClick={() => void advance(o, a.to)}
                >
                  <Icon name="check" size={18} /> {a.label}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}
