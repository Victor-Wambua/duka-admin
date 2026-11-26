import { useEffect, useMemo, useState } from 'react';
import type { OrderDetail, CustomerDto, ProductDto } from '@shared/dto.js';
import type { Channel, DeliveryMethod } from '@shared/constants.js';
import { CHANNEL_LABEL } from '@shared/constants.js';
import { api, errorMessage, post } from '../lib/api';
import { displayPhone, formatKes } from '../lib/format';
import { useResource } from '../lib/useResource';
import { Dialog } from '../ui/Dialog';
import { Field, parseKes } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { useToast } from '../ui/Toast';

interface CartLine {
  variantId: number;
  name: string;
  priceKes: number;
  onHand: number;
  qty: number;
}

export function NewOrderDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (o: OrderDetail) => void;
}) {
  const products = useResource<{ products: ProductDto[] }>('/products');
  const toast = useToast();
  const [channel, setChannel] = useState<Channel>('whatsapp');
  const [method, setMethod] = useState<DeliveryMethod>('delivery');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [picked, setPicked] = useState<CustomerDto | null>(null);
  const [matches, setMatches] = useState<CustomerDto[]>([]);
  const [address, setAddress] = useState('');
  const [fee, setFee] = useState('100');
  const [note, setNote] = useState('');
  const [pay, setPay] = useState<'none' | 'cash' | 'mpesa'>('none');
  const [code, setCode] = useState('');
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Walk-ins usually pay on the spot and collect in person.
  const chooseChannel = (c: Channel) => {
    setChannel(c);
    if (c === 'walkin') {
      setMethod('pickup');
      setPay((p) => (p === 'none' ? 'cash' : p));
    }
  };

  const digits = phone.replace(/\D/g, '');
  const lookup = digits.length >= 6 ? digits : name.trim().length >= 2 ? name.trim() : '';
  useEffect(() => {
    if (picked || !lookup) return;
    const t = setTimeout(() => {
      api<{ items: CustomerDto[] }>(`/customers?q=${encodeURIComponent(lookup)}&limit=5`)
        .then((r) => setMatches(r.items))
        .catch(() => setMatches([]));
    }, 250);
    return () => clearTimeout(t);
  }, [lookup, picked]);
  const visibleMatches = picked || !lookup ? [] : matches;

  const variants = useMemo(
    () =>
      (products.data?.products ?? []).flatMap((p) =>
        p.variants.map((v) => ({ ...v, label: v.label ? `${p.name} (${v.label})` : p.name })),
      ),
    [products.data],
  );
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return variants
      .filter((v) => !q || v.label.toLowerCase().includes(q) || v.sku.toLowerCase().includes(q))
      .slice(0, 40);
  }, [variants, search]);

  const subtotal = cart.reduce((s, l) => s + l.priceKes * l.qty, 0);
  const feeKes = method === 'delivery' ? (parseKes(fee) ?? 0) : 0;
  const total = subtotal + feeKes;

  const add = (v: (typeof variants)[number]) =>
    setCart((c) => {
      const existing = c.find((l) => l.variantId === v.id);
      if (existing) return c.map((l) => (l.variantId === v.id ? { ...l, qty: l.qty + 1 } : l));
      return [
        ...c,
        { variantId: v.id, name: v.label, priceKes: v.priceKes, onHand: v.onHand, qty: 1 },
      ];
    });
  const setQty = (id: number, qty: number) =>
    setCart((c) =>
      qty <= 0
        ? c.filter((l) => l.variantId !== id)
        : c.map((l) => (l.variantId === id ? { ...l, qty } : l)),
    );

  const submit = async () => {
    setError('');
    if (cart.length === 0) return setError('Add at least one item');
    if (method === 'delivery' && address.trim().length < 3)
      return setError('A delivery order needs an address');
    if (pay === 'mpesa' && code.trim().length !== 10)
      return setError('Enter the 10-character M-Pesa code');
    setBusy(true);
    try {
      const order = await post<OrderDetail>('/orders', {
        customer: picked
          ? { id: picked.id }
          : { name: name.trim(), ...(phone.trim() ? { phone: phone.trim() } : {}) },
        channel,
        deliveryMethod: method,
        ...(method === 'delivery' ? { address: address.trim(), deliveryFeeKes: feeKes } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        items: cart.map((l) => ({ variantId: l.variantId, qty: l.qty })),
        ...(pay === 'cash' ? { payNow: { method: 'cash' } } : {}),
        ...(pay === 'mpesa'
          ? { payNow: { method: 'mpesa', txCode: code.trim().toUpperCase() } }
          : {}),
      });
      toast(`${order.number} created`, 'ok');
      onCreated(order);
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
      title="New order"
      onSubmit={() => void submit()}
      footer={
        <>
          <span className="grow-text">
            Total <strong>{formatKes(total)}</strong>
          </span>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Create order'}
          </button>
        </>
      }
    >
      <div className="neworder">
        <div className="neworder-pick">
          <Field label="Add products">
            {(p) => (
              <div className="searchbox">
                <Icon name="search" size={16} />
                <input
                  {...p}
                  className="input"
                  placeholder="Search name or SKU"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  autoFocus
                />
              </div>
            )}
          </Field>
          <ul className="pick-list" aria-label="Products">
            {products.loading && !products.data ? (
              <li className="muted">Loading products…</li>
            ) : null}
            {shown.map((v) => (
              <li key={v.id}>
                <button
                  type="button"
                  onClick={() => add(v)}
                  disabled={v.onHand <= 0 && !v.allowNegative}
                >
                  <span>
                    {v.label}
                    <span className="muted"> · {v.onHand} in stock</span>
                  </span>
                  <strong>{formatKes(v.priceKes)}</strong>
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="neworder-form">
          <div className="form-grid">
            <Field label="Channel">
              {(p) => (
                <select
                  {...p}
                  className="select"
                  value={channel}
                  onChange={(e) => chooseChannel(e.target.value as Channel)}
                >
                  {(Object.keys(CHANNEL_LABEL) as Channel[]).map((c) => (
                    <option key={c} value={c}>
                      {CHANNEL_LABEL[c]}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Handover">
              {(p) => (
                <select
                  {...p}
                  className="select"
                  value={method}
                  onChange={(e) => setMethod(e.target.value as DeliveryMethod)}
                >
                  <option value="delivery">Delivery</option>
                  <option value="pickup">Customer collects</option>
                </select>
              )}
            </Field>

            {picked ? (
              <div className="span-2 picked">
                <span>
                  <strong>{picked.name}</strong>{' '}
                  <span className="muted">{displayPhone(picked.phone)}</span>
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setPicked(null)}
                >
                  Change
                </button>
              </div>
            ) : (
              <>
                <Field
                  label="Customer name"
                  hint={channel === 'walkin' ? 'Leave empty for an anonymous walk-in' : undefined}
                >
                  {(p) => (
                    <input
                      {...p}
                      className="input"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  )}
                </Field>
                <Field label="Phone">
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
                {visibleMatches.length > 0 ? (
                  <ul className="span-2 match-list" aria-label="Existing customers">
                    {visibleMatches.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setPicked(c);
                            setMatches([]);
                          }}
                        >
                          Use existing: <strong>{c.name}</strong>{' '}
                          <span className="muted">{displayPhone(c.phone)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            )}

            {method === 'delivery' ? (
              <>
                <Field label="Delivery address" className="span-2">
                  {(p) => (
                    <input
                      {...p}
                      className="input"
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                    />
                  )}
                </Field>
                <Field label="Delivery fee (KES)">
                  {(p) => (
                    <input
                      {...p}
                      className="input"
                      inputMode="numeric"
                      value={fee}
                      onChange={(e) => setFee(e.target.value)}
                    />
                  )}
                </Field>
              </>
            ) : null}
            <Field label="Payment now" className={method === 'delivery' ? '' : ''}>
              {(p) => (
                <select
                  {...p}
                  className="select"
                  value={pay}
                  onChange={(e) => setPay(e.target.value as typeof pay)}
                >
                  <option value="none">Not yet (wait for M-Pesa)</option>
                  <option value="cash">Cash received</option>
                  <option value="mpesa">M-Pesa (I have the code)</option>
                </select>
              )}
            </Field>
            {pay === 'mpesa' ? (
              <Field label="M-Pesa code" className="span-2">
                {(p) => (
                  <input
                    {...p}
                    className="input mono"
                    maxLength={10}
                    value={code}
                    onChange={(e) => setCode(e.target.value.toUpperCase())}
                  />
                )}
              </Field>
            ) : null}
            <Field label="Note" className="span-2">
              {(p) => (
                <input
                  {...p}
                  className="input"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Optional"
                />
              )}
            </Field>
          </div>

          <div className="cart" aria-label="Order items">
            {cart.length === 0 ? <p className="muted">Nothing added yet.</p> : null}
            {cart.map((l) => (
              <div key={l.variantId} className="cart-line">
                <span>
                  {l.name}
                  {l.qty > l.onHand ? (
                    <span className="badge cancelled plain"> only {l.onHand} left</span>
                  ) : null}
                </span>
                <span className="stepper">
                  <button
                    type="button"
                    className="btn btn-sm icon-btn"
                    aria-label={`One fewer ${l.name}`}
                    onClick={() => setQty(l.variantId, l.qty - 1)}
                  >
                    −
                  </button>
                  <span aria-live="polite">{l.qty}</span>
                  <button
                    type="button"
                    className="btn btn-sm icon-btn"
                    aria-label={`One more ${l.name}`}
                    onClick={() => setQty(l.variantId, l.qty + 1)}
                  >
                    +
                  </button>
                </span>
                <strong>{formatKes(l.priceKes * l.qty)}</strong>
              </div>
            ))}
            {cart.length > 0 ? (
              <div className="cart-sum">
                <span>Items {formatKes(subtotal)}</span>
                {method === 'delivery' ? <span>Delivery {formatKes(feeKes)}</span> : null}
              </div>
            ) : null}
          </div>
          {error ? (
            <div className="inline-error" role="alert">
              {error}
            </div>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
