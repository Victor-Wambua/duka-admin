import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { OrderSummary } from '@shared/dto.js';
import type { OrderStatus } from '@shared/constants.js';
import { STATUS_LABEL } from '@shared/constants.js';
import { advanceAction, COLUMNS, columnOf, moveTarget, neighbour } from '../lib/board';
import type { ColumnKey } from '../lib/board';
import { formatKes, formatTime } from '../lib/format';
import { ChannelTag, StatusBadge } from './Badges';
import { Icon } from './Icon';

interface Props {
  orders: OrderSummary[];
  onMove: (order: OrderSummary, to: OrderStatus) => void;
  onOpen: (order: OrderSummary) => void;
  /** Called when a move is illegal, so the page can explain it. */
  onRefuse: (order: OrderSummary, column: ColumnKey) => void;
  canAdvance: (order: OrderSummary, to: OrderStatus) => boolean;
}

export function Kanban({ orders, onMove, onOpen, onRefuse, canAdvance }: Props) {
  const [over, setOver] = useState<ColumnKey | null>(null);
  const [announce, setAnnounce] = useState('');

  const tryMove = (order: OrderSummary, column: ColumnKey) => {
    const to = moveTarget(order, column);
    if (!to) return onRefuse(order, column);
    onMove(order, to);
    setAnnounce(`${order.number} moved to ${STATUS_LABEL[to]}`);
  };

  const onKey = (e: KeyboardEvent<HTMLElement>, order: OrderSummary) => {
    if (e.key === 'Enter' && e.target === e.currentTarget) {
      e.preventDefault();
      onOpen(order);
    }
    if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      const col = neighbour(columnOf(order.status), e.key === 'ArrowRight' ? 1 : -1);
      if (col) tryMove(order, col);
    }
  };

  return (
    <>
      <div className="sr-only" aria-live="assertive" role="status">
        {announce}
      </div>
      <div
        className="board"
        role="group"
        aria-label="Order board. Focus a card and press Shift plus an arrow key to move it."
      >
        {COLUMNS.map((col) => {
          const items = orders.filter((o) => col.statuses.includes(o.status));
          return (
            <section
              key={col.key}
              className={`col ${over === col.key ? 'over' : ''}`}
              aria-labelledby={`col-${col.key}`}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(col.key);
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                const id = Number(e.dataTransfer.getData('text/plain'));
                const order = orders.find((o) => o.id === id);
                if (order && columnOf(order.status) !== col.key) tryMove(order, col.key);
              }}
            >
              <header>
                <h2 id={`col-${col.key}`}>{col.title}</h2>
                <span className="count">{items.length}</span>
              </header>
              <p className="col-hint">{col.hint}</p>
              <ul>
                {items.length === 0 ? <li className="col-empty">Nothing here</li> : null}
                {items.map((o) => {
                  const next = advanceAction(o);
                  return (
                    <li
                      key={o.id}
                      className="kcard"
                      tabIndex={0}
                      draggable
                      aria-label={`${o.number}, ${o.customerName}, ${formatKes(o.totalKes)}, ${STATUS_LABEL[o.status]}`}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/plain', String(o.id));
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onKeyDown={(e) => onKey(e, o)}
                      onClick={() => onOpen(o)}
                    >
                      <div className="kcard-top">
                        <strong>{o.number}</strong>
                        <span className="muted">{formatTime(o.createdAt)}</span>
                      </div>
                      <div className="kcard-name">{o.customerName}</div>
                      <div className="kcard-meta">
                        <ChannelTag channel={o.channel} />
                        <span className="muted">
                          <Icon
                            name={o.deliveryMethod === 'delivery' ? 'truck' : 'store'}
                            size={13}
                          />{' '}
                          {o.deliveryMethod === 'delivery' ? 'Delivery' : 'Pickup'}
                        </span>
                      </div>
                      <div className="kcard-foot">
                        <strong>{formatKes(o.totalKes)}</strong>
                        {o.status === 'new' && o.paidKes > 0 ? (
                          <span className="badge packed plain">
                            Part-paid, {formatKes(o.balanceKes)} due
                          </span>
                        ) : o.status === 'new' ? (
                          <span className="badge new plain">Unpaid</span>
                        ) : (
                          <StatusBadge status={o.status} />
                        )}
                      </div>
                      {next && canAdvance(o, next.to) ? (
                        <button
                          type="button"
                          className="btn btn-sm kcard-act"
                          onClick={(e) => {
                            e.stopPropagation();
                            onMove(o, next.to);
                            setAnnounce(`${o.number} moved to ${STATUS_LABEL[next.to]}`);
                          }}
                        >
                          {next.label} <Icon name="arrow" size={14} />
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
