import type { Db } from './core.js';

const SCHEMA = `
CREATE TABLE staff (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','cashier','packer')),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  staff_id INTEGER NOT NULL REFERENCES staff(id),
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT UNIQUE,
  note TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE variants (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  sku TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  price_kes INTEGER NOT NULL CHECK (price_kes >= 0),
  cost_kes INTEGER NOT NULL DEFAULT 0 CHECK (cost_kes >= 0),
  reorder_level INTEGER NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  allow_negative INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

-- Append-only. On-hand quantity is SUM(qty_delta); there is no stored counter to drift.
CREATE TABLE stock_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  variant_id INTEGER NOT NULL REFERENCES variants(id),
  kind TEXT NOT NULL CHECK (kind IN ('receive','sale','adjustment','return','stocktake')),
  qty_delta INTEGER NOT NULL CHECK (qty_delta <> 0),
  unit_cost_kes INTEGER,
  ref_type TEXT,
  ref_id INTEGER,
  reason TEXT,
  staff_id INTEGER REFERENCES staff(id),
  created_at INTEGER NOT NULL,
  CHECK (
    (kind = 'sale' AND qty_delta < 0) OR
    (kind IN ('receive','return') AND qty_delta > 0) OR
    kind IN ('adjustment','stocktake')
  )
);
CREATE INDEX idx_ledger_variant ON stock_ledger(variant_id, id);
CREATE TRIGGER stock_ledger_no_update BEFORE UPDATE ON stock_ledger
  BEGIN SELECT RAISE(ABORT, 'stock_ledger is append-only'); END;
CREATE TRIGGER stock_ledger_no_delete BEFORE DELETE ON stock_ledger
  BEGIN SELECT RAISE(ABORT, 'stock_ledger is append-only'); END;

CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','storefront','walkin')),
  status TEXT NOT NULL CHECK (status IN ('new','paid','packed','out_for_delivery','ready_for_pickup','completed','cancelled')),
  delivery_method TEXT NOT NULL CHECK (delivery_method IN ('delivery','pickup')),
  address TEXT,
  delivery_fee_kes INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_kes >= 0),
  subtotal_kes INTEGER NOT NULL CHECK (subtotal_kes >= 0),
  total_kes INTEGER NOT NULL CHECK (total_kes >= 0),
  note TEXT,
  cancel_reason TEXT,
  created_by INTEGER REFERENCES staff(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_orders_status ON orders(status, created_at);
CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE INDEX idx_orders_created ON orders(created_at);

-- Price and name are snapshots taken at order time; later price changes never rewrite history.
CREATE TABLE order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  variant_id INTEGER NOT NULL REFERENCES variants(id),
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  unit_price_kes INTEGER NOT NULL CHECK (unit_price_kes >= 0),
  qty INTEGER NOT NULL CHECK (qty > 0),
  line_total_kes INTEGER NOT NULL CHECK (line_total_kes >= 0)
);
CREATE INDEX idx_items_order ON order_items(order_id);
CREATE INDEX idx_items_variant ON order_items(variant_id);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  method TEXT NOT NULL CHECK (method IN ('cash','mpesa')),
  source TEXT NOT NULL CHECK (source IN ('sms','csv','manual')),
  tx_code TEXT UNIQUE,
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  payer_phone TEXT,
  payer_name TEXT,
  account_ref TEXT,
  received_at INTEGER NOT NULL,
  raw TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','confirmed','dismissed')),
  duplicate_of INTEGER REFERENCES payments(id),
  note TEXT,
  created_by INTEGER REFERENCES staff(id),
  created_at INTEGER NOT NULL,
  resolved_by INTEGER REFERENCES staff(id),
  resolved_at INTEGER,
  -- Set when the payment came from the payments gateway. One row per gateway payment, ever.
  gateway_id TEXT
);
CREATE UNIQUE INDEX idx_payments_gateway ON payments(gateway_id) WHERE gateway_id IS NOT NULL;
CREATE INDEX idx_payments_status ON payments(status, received_at);
CREATE INDEX idx_payments_received ON payments(received_at);

-- Where a payment's money went: to an order, or back to the payer (kind = 'refund').
-- Append-only: cancelling an order inserts a negative row instead of deleting.
CREATE TABLE payment_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id INTEGER NOT NULL REFERENCES payments(id),
  kind TEXT NOT NULL DEFAULT 'order' CHECK (kind IN ('order','refund')),
  order_id INTEGER REFERENCES orders(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes <> 0),
  reason TEXT,
  staff_id INTEGER REFERENCES staff(id),
  created_at INTEGER NOT NULL,
  CHECK ((kind = 'order') = (order_id IS NOT NULL))
);
CREATE INDEX idx_alloc_order ON payment_allocations(order_id);
CREATE INDEX idx_alloc_payment ON payment_allocations(payment_id);
CREATE TRIGGER alloc_no_update BEFORE UPDATE ON payment_allocations
  BEGIN SELECT RAISE(ABORT, 'payment_allocations is append-only'); END;
CREATE TRIGGER alloc_no_delete BEFORE DELETE ON payment_allocations
  BEGIN SELECT RAISE(ABORT, 'payment_allocations is append-only'); END;

-- Payments this shop asked the gateway for. Append-only; the live status is read from the gateway.
CREATE TABLE gateway_requests (
  gateway_id TEXT PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  phone_masked TEXT,
  scenario TEXT,
  staff_id INTEGER REFERENCES staff(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_gateway_requests_order ON gateway_requests(order_id, created_at);
CREATE TRIGGER gateway_requests_no_update BEFORE UPDATE ON gateway_requests
  BEGIN SELECT RAISE(ABORT, 'gateway_requests is append-only'); END;
CREATE TRIGGER gateway_requests_no_delete BEFORE DELETE ON gateway_requests
  BEGIN SELECT RAISE(ABORT, 'gateway_requests is append-only'); END;

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  staff_id INTEGER REFERENCES staff(id),
  entity TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX idx_audit_entity ON audit_log(entity, entity_id, id);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

-- One close per day, never edited. Later movements show up as drift against the snapshot.
CREATE TABLE day_closes (
  day TEXT PRIMARY KEY,
  opening_float_kes INTEGER NOT NULL,
  expected_cash_kes INTEGER NOT NULL,
  counted_cash_kes INTEGER NOT NULL,
  cash_variance_kes INTEGER NOT NULL,
  expected_mpesa_kes INTEGER NOT NULL,
  counted_mpesa_kes INTEGER NOT NULL,
  mpesa_variance_kes INTEGER NOT NULL,
  pending_payments INTEGER NOT NULL,
  note TEXT,
  closed_by INTEGER NOT NULL REFERENCES staff(id),
  closed_at INTEGER NOT NULL
);
CREATE TRIGGER close_no_update BEFORE UPDATE ON day_closes
  BEGIN SELECT RAISE(ABORT, 'day_closes is append-only'); END;
CREATE TRIGGER close_no_delete BEFORE DELETE ON day_closes
  BEGIN SELECT RAISE(ABORT, 'day_closes is append-only'); END;
`;

/** Version 2 added the payments gateway: a column and a table, both additive. */
const UPGRADE_1_TO_2 = `
ALTER TABLE payments ADD COLUMN gateway_id TEXT;
CREATE UNIQUE INDEX idx_payments_gateway ON payments(gateway_id) WHERE gateway_id IS NOT NULL;
CREATE TABLE gateway_requests (
  gateway_id TEXT PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  phone_masked TEXT,
  scenario TEXT,
  staff_id INTEGER REFERENCES staff(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_gateway_requests_order ON gateway_requests(order_id, created_at);
CREATE TRIGGER gateway_requests_no_update BEFORE UPDATE ON gateway_requests
  BEGIN SELECT RAISE(ABORT, 'gateway_requests is append-only'); END;
CREATE TRIGGER gateway_requests_no_delete BEFORE DELETE ON gateway_requests
  BEGIN SELECT RAISE(ABORT, 'gateway_requests is append-only'); END;
`;

export const SCHEMA_VERSION = 2;

export function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (row.user_version >= SCHEMA_VERSION) return;
  db.exec('BEGIN');
  try {
    if (row.user_version === 0) db.exec(SCHEMA);
    else if (row.user_version === 1) db.exec(UPGRADE_1_TO_2);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
