import { useCallback, useMemo, useState } from 'react';
import type { OrderDetail, OrderSummary } from '@shared/dto.js';
import type { Channel, OrderStatus } from '@shared/constants.js';
import { CHANNEL_LABEL, ORDER_STATUSES, STATUS_LABEL } from '@shared/constants.js';
import { transitionPermission } from '@shared/transitions.js';
import { useAuth } from '../auth';
import { errorMessage, post } from '../lib/api';
import { COLUMNS } from '../lib/board';
import type { ColumnKey } from '../lib/board';
import { displayPhone, formatDateTime, formatKes } from '../lib/format';
import { navigate } from '../lib/router';
import type { Route } from '../lib/router';
import { useResource } from '../lib/useResource';
import { ChannelTag, StatusBadge } from '../ui/Badges';
import { Icon } from '../ui/Icon';
import { Kanban } from '../ui/Kanban';
import { Empty, ErrorBox, Skeleton } from '../ui/States';
import { useToast } from '../ui/Toast';
import { NewOrderDialog } from './NewOrder';
import { OrderDrawer } from './OrderDetail';

type View = 'board' | 'table';
const PAGE = 25;

function useStoredView(): [View, (v: View) => void] {
  const [view, setView] = useState<View>(() => {
    try {
      return localStorage.getItem('duka.orders.view') === 'table' ? 'table' : 'board';
    } catch {
      return 'board';
    }
  });
  const set = (v: View) => {
    setView(v);
    try {
      localStorage.setItem('duka.orders.view', v);
    } catch {
      /* private mode: the choice just will not persist */
    }
  };
  return [view, set];
}

export function OrdersPage({ route }: { route: Route }) {
  const { can } = useAuth();
  const toast = useToast();
  const [view, setView] = useStoredView();
  const board = useResource<{ orders: OrderSummary[] }>('/orders/board', 20_000);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [channel, setChannel] = useState('');
  const [offset, setOffset] = useState(0);

  const tableQuery = useMemo(() => {
    const p = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (q.trim()) p.set('q', q.trim());
    if (status) p.set('status', status);
    if (channel) p.set('channel', channel);
    return `/orders?${p}`;
  }, [q, status, channel, offset]);
  const table = useResource<{ items: OrderSummary[]; total: number }>(
    view === 'table' ? tableQuery : null,
  );

  const second = route.parts[1];
  const openId = second && second !== 'new' ? Number(second) : null;

  const refresh = useCallback(() => {
    void board.reload();
    if (view === 'table') void table.reload();
  }, [board, table, view]);

  const move = async (order: OrderSummary, to: OrderStatus) => {
    // Optimistic: show the card in its new column now, put it back if the server says no.
    board.setData(
      (prev) =>
        prev && { orders: prev.orders.map((o) => (o.id === order.id ? { ...o, status: to } : o)) },
    );
    try {
      const detail = await post<OrderDetail>(`/orders/${order.id}/transition`, {
        to,
        from: order.status,
      });
      board.setData(
        (prev) =>
          prev && {
            orders: prev.orders.map((o) =>
              o.id === order.id ? { ...o, ...summaryOf(detail) } : o,
            ),
          },
      );
      toast(`${order.number} is now ${STATUS_LABEL[to]}`, 'ok');
    } catch (e) {
      board.setData(
        (prev) => prev && { orders: prev.orders.map((o) => (o.id === order.id ? order : o)) },
      );
      toast(errorMessage(e), 'error');
      void board.reload();
    }
  };

  const refuse = (order: OrderSummary, column: ColumnKey) => {
    const title = COLUMNS.find((c) => c.key === column)?.title ?? column;
    toast(
      column === 'done'
        ? `${order.number} can only be closed once it has been handed over. To cancel it, open the order.`
        : `${order.number} cannot go from ${STATUS_LABEL[order.status]} to ${title}.`,
      'error',
    );
  };

  const canAdvance = (o: OrderSummary, to: OrderStatus) => can(transitionPermission(o.status, to));

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Orders</h1>
          <p>New, paid, packed and out the door.</p>
        </div>
        <div className="page-actions">
          <div className="seg" role="group" aria-label="View">
            <button type="button" aria-pressed={view === 'board'} onClick={() => setView('board')}>
              <Icon name="board" size={15} /> Board
            </button>
            <button type="button" aria-pressed={view === 'table'} onClick={() => setView('table')}>
              <Icon name="list" size={15} /> Table
            </button>
          </div>
          {can('orders:create') ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => navigate('/orders/new')}
            >
              <Icon name="plus" size={16} /> New order
            </button>
          ) : null}
        </div>
      </header>

      {view === 'board' ? (
        <>
          {board.error && !board.data ? (
            <ErrorBox error={board.error} onRetry={() => void board.reload()} />
          ) : null}
          {!board.data && !board.error ? <Skeleton rows={4} height={110} /> : null}
          {board.data ? (
            board.data.orders.length === 0 ? (
              <Empty icon="orders" title="No orders yet">
                Create one with the New order button.
              </Empty>
            ) : (
              <Kanban
                orders={board.data.orders}
                onMove={(o, to) => void move(o, to)}
                onOpen={(o) => navigate(`/orders/${o.id}`)}
                onRefuse={refuse}
                canAdvance={canAdvance}
              />
            )
          ) : null}
        </>
      ) : (
        <>
          <div className="toolbar">
            <div className="searchbox grow">
              <Icon name="search" size={16} />
              <input
                className="input"
                data-search
                aria-label="Search orders"
                placeholder="Search order number, customer or phone  ( / )"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setOffset(0);
                }}
              />
            </div>
            <select
              className="select"
              style={{ width: 'auto' }}
              aria-label="Status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">All statuses</option>
              {ORDER_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
            <select
              className="select"
              style={{ width: 'auto' }}
              aria-label="Channel"
              value={channel}
              onChange={(e) => {
                setChannel(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">All channels</option>
              {(Object.keys(CHANNEL_LABEL) as Channel[]).map((c) => (
                <option key={c} value={c}>
                  {CHANNEL_LABEL[c]}
                </option>
              ))}
            </select>
          </div>
          {table.error && !table.data ? (
            <ErrorBox error={table.error} onRetry={() => void table.reload()} />
          ) : null}
          {!table.data && !table.error ? <Skeleton rows={8} /> : null}
          {table.data ? (
            table.data.items.length === 0 ? (
              <Empty icon="search" title="No orders match">
                Try a different search or clear the filters.
              </Empty>
            ) : (
              <>
                <div
                  className="table-wrap"
                  tabIndex={0}
                  role="region"
                  aria-label="Table, scrolls sideways on narrow screens"
                >
                  <table className="t">
                    <caption className="sr-only">Orders, newest first</caption>
                    <thead>
                      <tr>
                        <th>Order</th>
                        <th>Customer</th>
                        <th>Channel</th>
                        <th>Status</th>
                        <th className="num">Items</th>
                        <th className="num">Total</th>
                        <th className="num">Balance</th>
                        <th>Created</th>
                      </tr>
                    </thead>
                    <tbody>
                      {table.data.items.map((o) => (
                        <tr
                          key={o.id}
                          className="clickable"
                          onClick={() => navigate(`/orders/${o.id}`)}
                        >
                          <td>
                            <a
                              className="row-link"
                              href={`#/orders/${o.id}`}
                              onClick={(e) => e.stopPropagation()}
                            >
                              {o.number}
                            </a>
                          </td>
                          <td>
                            {o.customerName}
                            {o.customerPhone ? (
                              <div className="muted">{displayPhone(o.customerPhone)}</div>
                            ) : null}
                          </td>
                          <td>
                            <ChannelTag channel={o.channel} />
                          </td>
                          <td>
                            <StatusBadge status={o.status} />
                          </td>
                          <td className="num">{o.itemCount}</td>
                          <td className="num">{formatKes(o.totalKes)}</td>
                          <td className={`num ${o.balanceKes > 0 ? 'neg' : 'muted'}`}>
                            {o.balanceKes > 0 ? formatKes(o.balanceKes) : '–'}
                          </td>
                          <td className="muted">{formatDateTime(o.createdAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="pager">
                  <span>
                    {offset + 1}–{Math.min(offset + PAGE, table.data.total)} of {table.data.total}
                  </span>
                  <span style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={offset === 0}
                      onClick={() => setOffset(Math.max(0, offset - PAGE))}
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={offset + PAGE >= table.data.total}
                      onClick={() => setOffset(offset + PAGE)}
                    >
                      Next
                    </button>
                  </span>
                </div>
              </>
            )
          ) : null}
        </>
      )}

      {second === 'new' && can('orders:create') ? (
        <NewOrderDialog
          onClose={() => navigate('/orders')}
          onCreated={(o) => {
            refresh();
            navigate(`/orders/${o.id}`);
          }}
        />
      ) : null}
      {openId ? (
        <OrderDrawer id={openId} onClose={() => navigate('/orders')} onChanged={refresh} />
      ) : null}
    </>
  );
}

function summaryOf(d: OrderDetail): OrderSummary {
  const {
    items: _i,
    payments: _p,
    timeline: _t,
    nextStatuses: _n,
    deliveryFeeKes: _f,
    subtotalKes: _s,
    cancelReason: _c,
    ...rest
  } = d;
  return rest;
}
