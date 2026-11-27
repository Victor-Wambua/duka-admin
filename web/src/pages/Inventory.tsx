import { useMemo, useState } from 'react';
import type { LedgerRow, ProductDto, VariantDto } from '@shared/dto.js';
import type { LedgerKind } from '@shared/constants.js';
import { useAuth } from '../auth';
import { errorMessage, post } from '../lib/api';
import { formatDateTime, formatKes } from '../lib/format';
import { useResource } from '../lib/useResource';
import { Dialog } from '../ui/Dialog';
import { Field, parseKes } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { Empty, ErrorBox, Skeleton } from '../ui/States';
import { useToast } from '../ui/Toast';

interface Row extends VariantDto {
  productName: string;
  category: string;
  display: string;
}
type Mode = 'receive' | 'adjust' | 'count';

const KIND_LABEL: Record<LedgerKind, string> = {
  receive: 'Received',
  sale: 'Sale',
  adjustment: 'Adjustment',
  return: 'Returned',
  stocktake: 'Stock-take',
};
const KIND_BADGE: Record<LedgerKind, string> = {
  receive: 'paid',
  sale: 'completed',
  adjustment: 'packed',
  return: 'new',
  stocktake: 'out_for_delivery',
};
const REASONS = ['Damaged', 'Expired', 'Own use', 'Found stock', 'Miscount'];

export function InventoryPage() {
  const { can } = useAuth();
  const { data, error, loading, reload } = useResource<{ products: ProductDto[] }>('/products');
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [action, setAction] = useState<{ mode: Mode; row: Row } | null>(null);
  const [ledgerOf, setLedgerOf] = useState<Row | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const write = can('inventory:write');
  const showCost = can('inventory:cost');

  const rows = useMemo<Row[]>(
    () =>
      (data?.products ?? []).flatMap((p) =>
        p.variants.map((v) => ({
          ...v,
          productName: p.name,
          category: p.category,
          display: v.label ? `${p.name} (${v.label})` : p.name,
        })),
      ),
    [data],
  );
  const categories = useMemo(() => [...new Set(rows.map((r) => r.category))].sort(), [rows]);
  const shown = rows.filter(
    (r) =>
      (!lowOnly || r.low) &&
      (!category || r.category === category) &&
      (!q.trim() ||
        r.display.toLowerCase().includes(q.trim().toLowerCase()) ||
        r.sku.toLowerCase().includes(q.trim().toLowerCase())),
  );
  const lowCount = rows.filter((r) => r.low).length;
  const stockValue = rows.reduce((s, r) => s + Math.max(0, r.onHand) * (r.costKes ?? 0), 0);

  return (
    <>
      <header className="page-head">
        <div>
          <h1>Inventory</h1>
          <p>
            {rows.length} items · {lowCount} low
            {showCost ? ` · ${formatKes(stockValue)} at cost` : ''}. Stock is the sum of the ledger,
            never a typed-in number.
          </p>
        </div>
        {write ? (
          <div className="page-actions">
            <button type="button" className="btn btn-primary" onClick={() => setNewOpen(true)}>
              <Icon name="plus" size={16} /> New product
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
            aria-label="Search products"
            placeholder="Search name or SKU  ( / )"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <select
          className="select"
          style={{ width: 'auto' }}
          aria-label="Category"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <button
          type="button"
          className="chip"
          aria-pressed={lowOnly}
          onClick={() => setLowOnly(!lowOnly)}
        >
          Low stock only<span className="n">{lowCount}</span>
        </button>
      </div>

      {error && !data ? <ErrorBox error={error} onRetry={() => void reload()} /> : null}
      {!data && loading ? <Skeleton rows={10} /> : null}
      {data ? (
        shown.length === 0 ? (
          <Empty icon="inventory" title="No products match">
            Clear the search or filters.
          </Empty>
        ) : (
          <div
            className="table-wrap"
            tabIndex={0}
            role="region"
            aria-label="Table, scrolls sideways on narrow screens"
          >
            <table className="t">
              <caption className="sr-only">Stock on hand by product</caption>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>SKU</th>
                  <th className="num">On hand</th>
                  <th className="num">Reorder at</th>
                  <th className="num">Price</th>
                  {showCost ? <th className="num">Cost</th> : null}
                  <th>Status</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <button type="button" className="linklike" onClick={() => setLedgerOf(r)}>
                        {r.display}
                      </button>
                      <div className="muted">{r.category}</div>
                    </td>
                    <td className="mono muted">{r.sku}</td>
                    <td className={`num ${r.onHand <= 0 ? 'neg' : ''}`}>
                      <strong>{r.onHand}</strong>
                    </td>
                    <td className="num muted">{r.reorderLevel}</td>
                    <td className="num">{formatKes(r.priceKes)}</td>
                    {showCost ? <td className="num muted">{formatKes(r.costKes ?? 0)}</td> : null}
                    <td>
                      {r.onHand <= 0 ? (
                        <span className="badge cancelled">Out</span>
                      ) : r.low ? (
                        <span className="badge packed">Low</span>
                      ) : (
                        <span className="badge paid">OK</span>
                      )}
                    </td>
                    <td className="num">
                      <span className="row-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setLedgerOf(r)}
                          aria-label={`Ledger for ${r.display}`}
                        >
                          Ledger
                        </button>
                        {write ? (
                          <>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setAction({ mode: 'receive', row: r })}
                              aria-label={`Receive stock for ${r.display}`}
                            >
                              Receive
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setAction({ mode: 'adjust', row: r })}
                              aria-label={`Adjust ${r.display}`}
                            >
                              Adjust
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setAction({ mode: 'count', row: r })}
                              aria-label={`Count ${r.display}`}
                            >
                              Count
                            </button>
                          </>
                        ) : null}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}

      {action ? (
        <StockDialog
          mode={action.mode}
          row={action.row}
          onClose={() => setAction(null)}
          onDone={() => {
            setAction(null);
            void reload();
            if (ledgerOf) setLedgerOf({ ...ledgerOf });
          }}
        />
      ) : null}
      {ledgerOf ? <LedgerDrawer row={ledgerOf} onClose={() => setLedgerOf(null)} /> : null}
      {newOpen ? (
        <NewProductDialog
          onClose={() => setNewOpen(false)}
          onDone={() => {
            setNewOpen(false);
            void reload();
          }}
        />
      ) : null}
    </>
  );
}

function StockDialog({
  mode,
  row,
  onClose,
  onDone,
}: {
  mode: Mode;
  row: Row;
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState('');
  const [reason, setReason] = useState('');
  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const n = parseKes(qty);
  const delta =
    mode === 'count'
      ? n === null
        ? null
        : n - row.onHand
      : mode === 'adjust'
        ? n === null
          ? null
          : direction === 'out'
            ? -n
            : n
        : n;
  const title =
    mode === 'receive' ? 'Receive stock' : mode === 'adjust' ? 'Adjust stock' : 'Stock-take';

  const submit = async () => {
    setError('');
    if (n === null || (mode !== 'count' && n === 0)) return setError('Enter a whole number');
    if (mode === 'adjust' && reason.trim().length < 3)
      return setError('A reason is required for every adjustment');
    setBusy(true);
    try {
      if (mode === 'receive') {
        const c = cost.trim() ? parseKes(cost) : undefined;
        if (cost.trim() && c === null) throw new Error('Unit cost must be whole shillings');
        await post(`/variants/${row.id}/receive`, {
          qty: n,
          ...(c !== undefined && c !== null ? { unitCostKes: c } : {}),
          ...(reason.trim() ? { note: reason.trim() } : {}),
        });
      } else if (mode === 'adjust') {
        await post(`/variants/${row.id}/adjust`, { delta, reason: reason.trim() });
      } else {
        await post(`/variants/${row.id}/stocktake`, {
          counted: n,
          ...(reason.trim() ? { note: reason.trim() } : {}),
        });
      }
      toast(`${row.display}: stock updated`, 'ok');
      onDone();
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
      title={`${title}: ${row.display}`}
      onSubmit={() => void submit()}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save to ledger'}
          </button>
        </>
      }
    >
      <p className="muted">
        On hand now: <strong>{row.onHand}</strong>. This adds a new line to the ledger; nothing is
        overwritten.
      </p>
      {mode === 'adjust' ? (
        <div className="seg" role="group" aria-label="Direction">
          <button
            type="button"
            aria-pressed={direction === 'out'}
            onClick={() => setDirection('out')}
          >
            Remove stock
          </button>
          <button
            type="button"
            aria-pressed={direction === 'in'}
            onClick={() => setDirection('in')}
          >
            Add stock
          </button>
        </div>
      ) : null}
      <div className="form-grid">
        <Field label={mode === 'count' ? 'Counted on the shelf' : 'Quantity'}>
          {(p) => (
            <input
              {...p}
              className="input"
              inputMode="numeric"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              autoFocus
            />
          )}
        </Field>
        {mode === 'receive' ? (
          <Field label="Unit cost (KES)" hint="Updates the item's cost price">
            {(p) => (
              <input
                {...p}
                className="input"
                inputMode="numeric"
                value={cost}
                onChange={(e) => setCost(e.target.value)}
              />
            )}
          </Field>
        ) : null}
        <Field label={mode === 'adjust' ? 'Reason (required)' : 'Note'} className="span-2">
          {(p) => (
            <input
              {...p}
              className="input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={mode === 'receive' ? 'Supplier or delivery note' : ''}
            />
          )}
        </Field>
      </div>
      {mode === 'adjust' ? (
        <div className="chips" aria-label="Common reasons">
          {REASONS.map((r) => (
            <button key={r} type="button" className="chip" onClick={() => setReason(r)}>
              {r}
            </button>
          ))}
        </div>
      ) : null}
      {delta !== null && delta !== 0 ? (
        <p className="notice">
          {mode === 'count' ? 'The ledger will record a correction of ' : 'New on-hand: '}
          <strong>
            {mode === 'count' ? (delta > 0 ? `+${delta}` : delta) : row.onHand + delta}
          </strong>
          {mode === 'count' ? ` (${n} counted, ${row.onHand} expected)` : ''}
        </p>
      ) : null}
      {error ? (
        <div className="inline-error" role="alert">
          {error}
        </div>
      ) : null}
    </Dialog>
  );
}

function LedgerDrawer({ row, onClose }: { row: Row; onClose: () => void }) {
  const { data, error, loading, reload } = useResource<{ entries: LedgerRow[] }>(
    `/variants/${row.id}/ledger?limit=200`,
  );
  return (
    <Dialog open onClose={onClose} variant="drawer" title={`Ledger: ${row.display}`}>
      <p className="muted">
        Append-only. Every sale, delivery, correction and return that ever touched this item, newest
        first. <strong>{row.sku}</strong>
      </p>
      {error ? <ErrorBox error={error} onRetry={() => void reload()} /> : null}
      {!data && loading ? <Skeleton rows={8} /> : null}
      {data ? (
        <div
          className="table-wrap"
          tabIndex={0}
          role="region"
          aria-label="Table, scrolls sideways on narrow screens"
        >
          <table className="t">
            <thead>
              <tr>
                <th>When</th>
                <th>Kind</th>
                <th className="num">Qty</th>
                <th className="num">Balance</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {data.entries.map((e) => (
                <tr key={e.id}>
                  <td className="muted">{formatDateTime(e.createdAt)}</td>
                  <td>
                    <span className={`badge ${KIND_BADGE[e.kind]}`}>{KIND_LABEL[e.kind]}</span>
                  </td>
                  <td className={`num ${e.qtyDelta < 0 ? 'neg' : 'pos'}`}>
                    {e.qtyDelta > 0 ? `+${e.qtyDelta}` : e.qtyDelta}
                  </td>
                  <td className="num">
                    <strong>{e.balance}</strong>
                  </td>
                  <td>
                    {e.reason ?? ''}
                    {e.staffName ? <div className="muted">{e.staffName}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Dialog>
  );
}

function NewProductDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [sku, setSku] = useState('');
  const [label, setLabel] = useState('');
  const [price, setPrice] = useState('');
  const [cost, setCost] = useState('');
  const [reorder, setReorder] = useState('5');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const p = parseKes(price);
    const c = parseKes(cost || '0');
    const r = parseKes(reorder || '0');
    if (!name.trim() || !category.trim() || !sku.trim())
      return setError('Name, category and SKU are required');
    if (p === null || c === null || r === null)
      return setError('Prices and reorder level must be whole numbers');
    setBusy(true);
    try {
      await post('/products', {
        name: name.trim(),
        category: category.trim(),
        variants: [
          {
            sku: sku.trim().toUpperCase(),
            label: label.trim(),
            priceKes: p,
            costKes: c,
            reorderLevel: r,
          },
        ],
      });
      toast('Product added. Receive stock to start selling it.', 'ok');
      onDone();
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
      title="New product"
      onSubmit={() => void submit()}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy}>
            Add product
          </button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Name" className="span-2">
          {(p) => (
            <input
              {...p}
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          )}
        </Field>
        <Field label="Category">
          {(p) => (
            <input
              {...p}
              className="input"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            />
          )}
        </Field>
        <Field label="Size or variant" hint="For example 1 kg">
          {(p) => (
            <input
              {...p}
              className="input"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          )}
        </Field>
        <Field label="SKU">
          {(p) => (
            <input
              {...p}
              className="input mono"
              value={sku}
              onChange={(e) => setSku(e.target.value)}
            />
          )}
        </Field>
        <Field label="Reorder at">
          {(p) => (
            <input
              {...p}
              className="input"
              inputMode="numeric"
              value={reorder}
              onChange={(e) => setReorder(e.target.value)}
            />
          )}
        </Field>
        <Field label="Selling price (KES)">
          {(p) => (
            <input
              {...p}
              className="input"
              inputMode="numeric"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
          )}
        </Field>
        <Field label="Cost price (KES)">
          {(p) => (
            <input
              {...p}
              className="input"
              inputMode="numeric"
              value={cost}
              onChange={(e) => setCost(e.target.value)}
            />
          )}
        </Field>
      </div>
      {error ? (
        <div className="inline-error" role="alert">
          {error}
        </div>
      ) : null}
    </Dialog>
  );
}
