import { useEffect, useState } from 'react';
import type { CustomerDto, OrderSummary } from '@shared/dto.js';
import { useAuth } from '../auth';
import { errorMessage, post } from '../lib/api';
import { displayPhone, formatDateTime, formatKes } from '../lib/format';
import { navigate } from '../lib/router';
import { useResource } from '../lib/useResource';
import { StatusBadge } from '../ui/Badges';
import { Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { Empty, ErrorBox, Skeleton } from '../ui/States';
import { useToast } from '../ui/Toast';

export function CustomersPage() {
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const list = useResource<{ items: CustomerDto[]; total: number }>(
    `/customers?limit=100${debounced ? `&q=${encodeURIComponent(debounced)}` : ''}`,
  );

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Customers</h1>
          <p>
            Lifetime value is the sum of their orders that were not cancelled. Outstanding is what
            they still owe on open orders.
          </p>
        </div>
        {can('customers:write') ? (
          <div className="page-actions">
            <button type="button" className="btn btn-primary" onClick={() => setNewOpen(true)}>
              <Icon name="plus" size={16} /> New customer
            </button>
          </div>
        ) : null}
      </header>
      <div className="toolbar">
        <div className="searchbox grow">
          <Icon name="search" size={16} />
          <input
            className="input"
            data-search
            aria-label="Search customers"
            placeholder="Search name or phone  ( / )"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
      </div>
      {list.error && !list.data ? (
        <ErrorBox error={list.error} onRetry={() => void list.reload()} />
      ) : null}
      {!list.data && !list.error ? <Skeleton rows={8} /> : null}
      {list.data ? (
        list.data.items.length === 0 ? (
          <Empty icon="customers" title="No customers found">
            Customers are created automatically when you take an order with a new phone number.
          </Empty>
        ) : (
          <div
            className="table-wrap"
            tabIndex={0}
            role="region"
            aria-label="Table, scrolls sideways on narrow screens"
          >
            <table className="t">
              <caption className="sr-only">Customers by lifetime value</caption>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th className="num">Orders</th>
                  <th className="num">Lifetime value</th>
                  <th className="num">Outstanding</th>
                  <th>Last order</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((c) => (
                  <tr key={c.id} className="clickable" onClick={() => setOpenId(c.id)}>
                    <td>
                      <button
                        type="button"
                        className="linklike"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenId(c.id);
                        }}
                      >
                        {c.name}
                      </button>
                      <div className="muted">{displayPhone(c.phone) || 'no phone'}</div>
                    </td>
                    <td className="num">{c.orderCount}</td>
                    <td className="num">{formatKes(c.lifetimeValueKes)}</td>
                    <td className={`num ${c.outstandingKes > 0 ? 'neg' : 'muted'}`}>
                      {c.outstandingKes > 0 ? formatKes(c.outstandingKes) : '–'}
                    </td>
                    <td className="muted">
                      {c.lastOrderAt ? formatDateTime(c.lastOrderAt) : 'never'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}
      {openId ? <CustomerDrawer id={openId} onClose={() => setOpenId(null)} /> : null}
      {newOpen ? (
        <NewCustomerDialog
          onClose={() => setNewOpen(false)}
          onDone={() => {
            setNewOpen(false);
            void list.reload();
          }}
        />
      ) : null}
    </>
  );
}

function CustomerDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const { data, error, reload } = useResource<{ customer: CustomerDto; orders: OrderSummary[] }>(
    `/customers/${id}`,
  );
  const { can } = useAuth();
  return (
    <Dialog open onClose={onClose} variant="drawer" title={data?.customer.name ?? 'Customer'}>
      {error ? <ErrorBox error={error} onRetry={() => void reload()} /> : null}
      {!data && !error ? <Skeleton rows={5} /> : null}
      {data ? (
        <>
          <p className="muted">
            {displayPhone(data.customer.phone) || 'No phone on file'} · customer since{' '}
            {formatDateTime(data.customer.createdAt)}
          </p>
          <div className="grid cols-3">
            <div className="card card-pad stat">
              <div className="label">Orders</div>
              <div className="value">{data.customer.orderCount}</div>
            </div>
            <div className="card card-pad stat">
              <div className="label">Lifetime value</div>
              <div className="value" style={{ fontSize: 'var(--fs-xl)' }}>
                {formatKes(data.customer.lifetimeValueKes)}
              </div>
            </div>
            <div className="card card-pad stat">
              <div className="label">Outstanding</div>
              <div
                className={`value ${data.customer.outstandingKes > 0 ? 'neg' : ''}`}
                style={{ fontSize: 'var(--fs-xl)' }}
              >
                {formatKes(data.customer.outstandingKes)}
              </div>
              {data.customer.creditKes > 0 ? (
                <div className="foot">Credit held: {formatKes(data.customer.creditKes)}</div>
              ) : null}
            </div>
          </div>
          <div
            className="table-wrap"
            tabIndex={0}
            role="region"
            aria-label="Table, scrolls sideways on narrow screens"
          >
            <table className="t">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Status</th>
                  <th className="num">Total</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {data.orders.map((o) => (
                  <tr
                    key={o.id}
                    className={can('orders:read') ? 'clickable' : ''}
                    onClick={() => can('orders:read') && navigate(`/orders/${o.id}`)}
                  >
                    <td className="row-link">{o.number}</td>
                    <td>
                      <StatusBadge status={o.status} />
                    </td>
                    <td className="num">{formatKes(o.totalKes)}</td>
                    <td className="muted">{formatDateTime(o.createdAt)}</td>
                  </tr>
                ))}
                {data.orders.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="muted">
                      No orders yet.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </Dialog>
  );
}

function NewCustomerDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open
      onClose={onClose}
      title="New customer"
      onSubmit={() => {
        setBusy(true);
        setError('');
        post('/customers', {
          name,
          ...(phone.trim() ? { phone } : {}),
          ...(note.trim() ? { note } : {}),
        })
          .then(() => {
            toast('Customer added', 'ok');
            onDone();
          })
          .catch((e) => setError(errorMessage(e)))
          .finally(() => setBusy(false));
      }}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy}>
            Add customer
          </button>
        </>
      }
    >
      <Field label="Name">
        {(p) => (
          <input
            {...p}
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            required
          />
        )}
      </Field>
      <Field label="Phone" hint="Used to match M-Pesa payments to this customer">
        {(p) => (
          <input
            {...p}
            className="input"
            inputMode="tel"
            placeholder="0700 000 000"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        )}
      </Field>
      <Field label="Note">
        {(p) => (
          <input {...p} className="input" value={note} onChange={(e) => setNote(e.target.value)} />
        )}
      </Field>
      {error ? (
        <div className="inline-error" role="alert">
          {error}
        </div>
      ) : null}
    </Dialog>
  );
}
