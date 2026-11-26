import type { LedgerKind } from '../../shared/constants.js';
import { all, get, run, tx } from '../db/connection.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { audit } from './audit.js';
import type { Ctx } from './context.js';

export function onHand(db: Ctx['db'], variantId: number): number {
  return (
    get<{ q: number }>(
      db,
      'SELECT COALESCE(SUM(qty_delta), 0) AS q FROM stock_ledger WHERE variant_id = ?',
      variantId,
    )?.q ?? 0
  );
}

export function onHandMap(db: Ctx['db']): Map<number, number> {
  const rows = all<{ variant_id: number; q: number }>(
    db,
    'SELECT variant_id, SUM(qty_delta) AS q FROM stock_ledger GROUP BY variant_id',
  );
  return new Map(rows.map((r) => [r.variant_id, r.q]));
}

interface VariantRow {
  id: number;
  allow_negative: number;
  sku: string;
  label: string;
  name: string;
}

function variantOrThrow(ctx: Ctx, variantId: number): VariantRow {
  const v = get<VariantRow>(
    ctx.db,
    `SELECT v.id, v.allow_negative, v.sku, v.label, p.name FROM variants v
       JOIN products p ON p.id = v.product_id WHERE v.id = ?`,
    variantId,
  );
  if (!v) throw notFound('Variant');
  return v;
}

export interface LedgerEntryInput {
  variantId: number;
  kind: LedgerKind;
  qtyDelta: number;
  unitCostKes?: number | null;
  refType?: string;
  refId?: number;
  reason?: string | null;
}

/**
 * The only way stock changes. Appends one row; refuses to take on-hand below zero unless the
 * variant explicitly allows back-orders.
 */
export function appendLedger(ctx: Ctx, e: LedgerEntryInput): number {
  if (!Number.isInteger(e.qtyDelta) || e.qtyDelta === 0)
    throw badRequest('Quantity must be a non-zero whole number');
  const v = variantOrThrow(ctx, e.variantId);
  const current = onHand(ctx.db, e.variantId);
  if (current + e.qtyDelta < 0 && !v.allow_negative) {
    throw conflict('insufficient_stock', `Not enough stock for ${v.name} (${v.label})`, {
      variantId: v.id,
      available: current,
      requested: -e.qtyDelta,
    });
  }
  const res = run(
    ctx.db,
    `INSERT INTO stock_ledger (variant_id, kind, qty_delta, unit_cost_kes, ref_type, ref_id, reason, staff_id, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    e.variantId,
    e.kind,
    e.qtyDelta,
    e.unitCostKes ?? null,
    e.refType ?? null,
    e.refId ?? null,
    e.reason ?? null,
    ctx.actor.id,
    ctx.now(),
  );
  return Number(res.lastInsertRowid);
}

export function receiveStock(
  ctx: Ctx,
  variantId: number,
  qty: number,
  unitCostKes: number | undefined,
  note: string | undefined,
) {
  return tx(ctx.db, () => {
    const id = appendLedger(ctx, {
      variantId,
      kind: 'receive',
      qtyDelta: qty,
      unitCostKes: unitCostKes ?? null,
      reason: note ?? null,
    });
    if (unitCostKes !== undefined) {
      run(ctx.db, 'UPDATE variants SET cost_kes = ? WHERE id = ?', unitCostKes, variantId);
    }
    audit(ctx, 'variant', variantId, 'stock.received', { qty, unitCostKes, note });
    return { ledgerId: id, onHand: onHand(ctx.db, variantId) };
  });
}

export function adjustStock(ctx: Ctx, variantId: number, delta: number, reason: string) {
  const why = reason.trim();
  if (why.length < 3) throw badRequest('A reason is required for every stock adjustment');
  return tx(ctx.db, () => {
    const id = appendLedger(ctx, { variantId, kind: 'adjustment', qtyDelta: delta, reason: why });
    audit(ctx, 'variant', variantId, 'stock.adjusted', { delta, reason: why });
    return { ledgerId: id, onHand: onHand(ctx.db, variantId) };
  });
}

/** Physical count: records the difference between what was counted and what the ledger says. */
export function stockTake(ctx: Ctx, variantId: number, counted: number, note: string | undefined) {
  return tx(ctx.db, () => {
    const before = onHand(ctx.db, variantId);
    const delta = counted - before;
    if (delta === 0) {
      audit(ctx, 'variant', variantId, 'stock.counted_ok', { counted });
      return { ledgerId: null, delta: 0, onHand: before };
    }
    const id = appendLedger(ctx, {
      variantId,
      kind: 'stocktake',
      qtyDelta: delta,
      reason: note?.trim() || `Stock-take: counted ${counted}, ledger said ${before}`,
    });
    audit(ctx, 'variant', variantId, 'stock.counted', { counted, before, delta });
    return { ledgerId: id, delta, onHand: counted };
  });
}

export interface LedgerRow {
  id: number;
  kind: LedgerKind;
  qtyDelta: number;
  balance: number;
  unitCostKes: number | null;
  refType: string | null;
  refId: number | null;
  reason: string | null;
  staffName: string | null;
  createdAt: number;
}

/** Newest first, each row carrying the running balance after it. */
export function ledgerFor(ctx: Pick<Ctx, 'db'>, variantId: number, limit = 100, offset = 0) {
  const rows = all<{
    id: number;
    kind: LedgerKind;
    qty_delta: number;
    balance: number;
    unit_cost_kes: number | null;
    ref_type: string | null;
    ref_id: number | null;
    reason: string | null;
    staff_name: string | null;
    created_at: number;
  }>(
    ctx.db,
    `SELECT * FROM (
       SELECT l.id, l.kind, l.qty_delta, SUM(l.qty_delta) OVER (ORDER BY l.id) AS balance,
              l.unit_cost_kes, l.ref_type, l.ref_id, l.reason, s.name AS staff_name, l.created_at
         FROM stock_ledger l LEFT JOIN staff s ON s.id = l.staff_id
        WHERE l.variant_id = ?
     ) ORDER BY id DESC LIMIT ? OFFSET ?`,
    variantId,
    limit,
    offset,
  );
  return rows.map<LedgerRow>((r) => ({
    id: r.id,
    kind: r.kind,
    qtyDelta: r.qty_delta,
    balance: r.balance,
    unitCostKes: r.unit_cost_kes,
    refType: r.ref_type,
    refId: r.ref_id,
    reason: r.reason,
    staffName: r.staff_name,
    createdAt: r.created_at,
  }));
}

export interface VariantDto {
  id: number;
  productId: number;
  sku: string;
  label: string;
  priceKes: number;
  costKes: number | null;
  reorderLevel: number;
  allowNegative: boolean;
  onHand: number;
  low: boolean;
}
export interface ProductDto {
  id: number;
  name: string;
  category: string;
  variants: VariantDto[];
}

export function listProducts(ctx: Pick<Ctx, 'db'>, includeCost: boolean): ProductDto[] {
  const stock = onHandMap(ctx.db);
  const products = all<{ id: number; name: string; category: string }>(
    ctx.db,
    'SELECT id, name, category FROM products WHERE active = 1 ORDER BY category, name',
  );
  const variants = all<{
    id: number;
    product_id: number;
    sku: string;
    label: string;
    price_kes: number;
    cost_kes: number;
    reorder_level: number;
    allow_negative: number;
  }>(ctx.db, 'SELECT * FROM variants WHERE active = 1 ORDER BY price_kes');
  const byProduct = new Map<number, VariantDto[]>();
  for (const v of variants) {
    const q = stock.get(v.id) ?? 0;
    const dto: VariantDto = {
      id: v.id,
      productId: v.product_id,
      sku: v.sku,
      label: v.label,
      priceKes: v.price_kes,
      costKes: includeCost ? v.cost_kes : null,
      reorderLevel: v.reorder_level,
      allowNegative: v.allow_negative === 1,
      onHand: q,
      low: q <= v.reorder_level,
    };
    const list = byProduct.get(v.product_id) ?? [];
    list.push(dto);
    byProduct.set(v.product_id, list);
  }
  return products.map((p) => ({ ...p, variants: byProduct.get(p.id) ?? [] }));
}

export function createProduct(
  ctx: Ctx,
  input: {
    name: string;
    category: string;
    variants: {
      sku: string;
      label: string;
      priceKes: number;
      costKes: number;
      reorderLevel: number;
    }[];
  },
) {
  return tx(ctx.db, () => {
    const dup = get(
      ctx.db,
      `SELECT 1 FROM variants WHERE sku IN (${input.variants.map(() => '?').join(',')})`,
      ...input.variants.map((v) => v.sku),
    );
    if (dup) throw conflict('duplicate_sku', 'One of those SKUs already exists');
    const res = run(
      ctx.db,
      'INSERT INTO products (name, category, created_at) VALUES (?,?,?)',
      input.name,
      input.category,
      ctx.now(),
    );
    const productId = Number(res.lastInsertRowid);
    for (const v of input.variants) {
      run(
        ctx.db,
        'INSERT INTO variants (product_id, sku, label, price_kes, cost_kes, reorder_level) VALUES (?,?,?,?,?,?)',
        productId,
        v.sku,
        v.label,
        v.priceKes,
        v.costKes,
        v.reorderLevel,
      );
    }
    audit(ctx, 'product', productId, 'product.created', { name: input.name });
    return productId;
  });
}

export function updateVariant(
  ctx: Ctx,
  variantId: number,
  patch: { priceKes?: number; reorderLevel?: number; allowNegative?: boolean },
) {
  return tx(ctx.db, () => {
    variantOrThrow(ctx, variantId);
    if (patch.priceKes !== undefined) {
      run(ctx.db, 'UPDATE variants SET price_kes = ? WHERE id = ?', patch.priceKes, variantId);
    }
    if (patch.reorderLevel !== undefined) {
      run(
        ctx.db,
        'UPDATE variants SET reorder_level = ? WHERE id = ?',
        patch.reorderLevel,
        variantId,
      );
    }
    if (patch.allowNegative !== undefined) {
      run(
        ctx.db,
        'UPDATE variants SET allow_negative = ? WHERE id = ?',
        patch.allowNegative ? 1 : 0,
        variantId,
      );
    }
    audit(ctx, 'variant', variantId, 'variant.updated', patch);
  });
}
