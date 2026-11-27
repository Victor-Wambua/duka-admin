import { hashPassword } from '../auth/password.js';
import type { Db } from '../db/connection.js';
import { all, get, run, tx } from '../db/connection.js';
import type { Ctx } from '../domain/context.js';
import { getOrderRow } from '../domain/orderCore.js';
import { createOrder, transitionOrder } from '../domain/orders.js';
import type { CreateOrderInput } from '../domain/orders.js';
import { confirmPayment, ingestPayments, recordPayment, refundExcess } from '../domain/payments.js';
import type { ParsedPayment } from '../domain/mpesaParser.js';
import { closeDay, getClose } from '../domain/reports.js';
import { adjustStock, createProduct, onHand, receiveStock, stockTake } from '../domain/stock.js';
import { addDays, dayBounds, dayKey } from '../lib/time.js';
import { displayPhone, orderNumber } from '../../shared/money.js';
import type { OrderStatus, Role } from '../../shared/constants.js';
import { ADDRESSES, PRODUCTS, STAFF, makeCustomers } from './data.js';

export interface SeedOptions {
  now?: number;
  password: string;
  tzOffsetMinutes?: number;
  /** Orders spread over the 44 full days before today (today adds more). */
  historyOrders?: number;
  days?: number;
  seed?: number;
  defaultFloatKes?: number;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Event {
  t: number;
  seq: number;
  run: () => void;
}

const MIN = 60_000;
const HOUR_WEIGHT = [0.3, 1.2, 2, 2.2, 1.6, 1.4, 1.8, 1.5, 1, 1, 1.3, 2.3, 2.6, 2, 1, 0.3]; // 06:00 .. 21:00

export function seedDemo(db: Db, opts: SeedOptions) {
  const off = opts.tzOffsetMinutes ?? 180;
  const now = opts.now ?? Date.now();
  const days = opts.days ?? 45;
  const historyOrders = opts.historyOrders ?? 600;
  const floatKes = opts.defaultFloatKes ?? 5000;
  const rand = mulberry32(opts.seed ?? 20260301);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const between = (a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
  const chance = (p: number) => rand() < p;
  const weighted = <T>(xs: readonly T[], w: (x: T) => number): T => {
    const total = xs.reduce((s, x) => s + w(x), 0);
    let r = rand() * total;
    for (const x of xs) {
      r -= w(x);
      if (r <= 0) return x;
    }
    return xs[xs.length - 1] as T;
  };

  const clock = { t: now };
  const today = dayKey(now, off);
  const firstDay = addDays(today, -(days - 1));

  return tx(db, () => {
    // Staff
    const staffIds: Record<string, number> = {};
    const hash = hashPassword(opts.password);
    for (const s of STAFF) {
      const res = run(
        db,
        'INSERT INTO staff (username, name, role, password_hash, created_at) VALUES (?,?,?,?,?)',
        s.username,
        s.name,
        s.role,
        hash,
        dayBounds(firstDay, off)[0],
      );
      staffIds[s.username] = Number(res.lastInsertRowid);
    }
    const ctxOf = (username: string, role: Role, name: string): Ctx => ({
      db,
      now: () => clock.t,
      tzOffsetMinutes: off,
      actor: { id: staffIds[username] as number, role, name },
    });
    const owner = ctxOf('amina', 'owner', 'Amina Otieno');
    const brian = ctxOf('brian', 'cashier', 'Brian Mwangi');
    const faith = ctxOf('faith', 'cashier', 'Faith Njeri');
    const chege = ctxOf('chege', 'packer', 'Chege Kamau');
    const cashierFor = () => (chance(0.55) ? brian : faith);

    // Catalogue
    clock.t = dayBounds(firstDay, off)[0] + 5 * 60 * MIN;
    let skuNo = 0;
    const variants: { id: number; label: string; name: string; pop: number; reorder: number }[] =
      [];
    for (const p of PRODUCTS) {
      const reorderFor = (pop: number) => Math.max(4, Math.round(pop * 2.6));
      const productId = createProduct(owner, {
        name: p.name,
        category: p.category,
        variants: p.variants.map((x) => ({
          sku: `SKU-${String(++skuNo).padStart(3, '0')}`,
          label: x.label,
          priceKes: x.price,
          costKes: x.cost,
          reorderLevel: reorderFor(x.pop),
        })),
      });
      const rows = all<{ id: number; label: string }>(
        db,
        'SELECT id, label FROM variants WHERE product_id = ? ORDER BY id',
        productId,
      );
      rows.forEach((r, i) => {
        const def = p.variants[i]!;
        variants.push({
          id: r.id,
          label: r.label,
          name: p.name,
          pop: def.pop,
          reorder: reorderFor(def.pop),
        });
      });
    }

    // Customers
    const customerRows = makeCustomers();
    const customers = customerRows.map((c) => {
      const res = run(
        db,
        'INSERT INTO customers (name, phone, created_at) VALUES (?,?,?)',
        c.name,
        c.phone,
        clock.t,
      );
      return { id: Number(res.lastInsertRowid), ...c };
    });
    const customerWeight = (_: unknown, i = 0) => 1 / (1 + i * 0.12);
    const regulars = customers.map((c, i) => ({ c, w: customerWeight(c, i) }));
    const pickCustomer = () => weighted(regulars, (x) => x.w).c;

    const used = new Set<string>();
    const code = () => {
      for (;;) {
        let s = 'S';
        for (let i = 0; i < 9; i++)
          s += 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789'[Math.floor(rand() * 34)];
        if (!used.has(s)) {
          used.add(s);
          return s;
        }
      }
    };

    const events: Event[] = [];
    let seq = 0;
    let cursor = -1; // index of the event being run; -1 while the initial schedule is built
    const at = (t: number, fn: () => void) => {
      if (t > now) return;
      const ev: Event = { t, seq: seq++, run: () => ((clock.t = t), fn()) };
      if (cursor < 0) return void events.push(ev);
      // Scheduled from inside a running event: slot it in after anything at the same time.
      let j = events.length;
      while (j > cursor + 1 && (events[j - 1] as Event).t > t) j--;
      events.splice(j, 0, ev);
    };

    const smsText = (p: ParsedPayment) => {
      const d = new Date((p.receivedAt ?? now) + off * MIN);
      const h12 = d.getUTCHours() % 12 || 12;
      return (
        `${p.txCode} Confirmed. You have received Ksh${p.amountKes.toLocaleString('en-US')}.00 from ${p.payerName} ` +
        `${p.payerPhone ? displayPhone(p.payerPhone).replace(/ /g, '') : ''} on ${d.getUTCDate()}/${d.getUTCMonth() + 1}/${String(d.getUTCFullYear()).slice(2)} ` +
        `at ${h12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${d.getUTCHours() >= 12 ? 'PM' : 'AM'}.` +
        `${p.accountRef ? ` Account Number ${p.accountRef}.` : ''} (synthetic demo message)`
      );
    };
    const parsed = (
      amountKes: number,
      who: { name: string; phone: string },
      ref: string | null,
      receivedAt: number,
    ): ParsedPayment => {
      const p: ParsedPayment = {
        txCode: code(),
        amountKes,
        payerPhone: who.phone,
        payerName: who.name.toUpperCase(),
        accountRef: ref,
        receivedAt,
        raw: '',
      };
      p.raw = smsText(p);
      return p;
    };

    /** Choose a believable basket given current stock. */
    const basket = () => {
      const lines = new Map<number, number>();
      const n = weighted(
        [1, 2, 3, 4, 5, 6],
        (k) => [0.12, 0.26, 0.26, 0.18, 0.11, 0.07][k - 1] as number,
      );
      for (let i = 0; i < n; i++) {
        const v = weighted(variants, (x) => x.pop);
        const qty = weighted([1, 2, 3, 4], (k) => [0.62, 0.26, 0.08, 0.04][k - 1] as number);
        const have = onHand(db, v.id) - (lines.get(v.id) ?? 0);
        if (have >= qty) lines.set(v.id, (lines.get(v.id) ?? 0) + qty);
      }
      return [...lines].map(([variantId, qty]) => ({ variantId, qty }));
    };

    const statusOf = (id: number): OrderStatus => getOrderRow(db, id).status;
    const move = (
      ctx: Ctx,
      id: number,
      to: OrderStatus,
      expected: OrderStatus,
      reason?: string,
    ) => {
      if (statusOf(id) !== expected) return false;
      transitionOrder(ctx, id, to, { reason, expectedFrom: expected });
      return true;
    };

    /** Fulfilment after payment: pack, dispatch, complete, each only if the order is still in the expected state. */
    const fulfil = (id: number, tPaid: number, delivery: boolean) => {
      const tPack = tPaid + between(8, 50) * MIN;
      const tOut = tPack + between(15, 70) * MIN;
      const tDone = tOut + (delivery ? between(25, 150) : between(20, 200)) * MIN;
      at(tPack, () => void move(chege, id, 'packed', 'paid'));
      at(
        tOut,
        () => void move(chege, id, delivery ? 'out_for_delivery' : 'ready_for_pickup', 'packed'),
      );
      at(
        tDone,
        () => void move(chege, id, 'completed', delivery ? 'out_for_delivery' : 'ready_for_pickup'),
      );
    };

    const scheduleOrder = (t0: number) => {
      const channel = weighted(
        ['whatsapp', 'walkin', 'storefront'] as const,
        (c) => ({ whatsapp: 0.48, walkin: 0.3, storefront: 0.22 })[c],
      );
      const delivery = channel !== 'walkin' && chance(0.82);
      const anonymous = channel === 'walkin' && chance(0.55);
      const customer = anonymous ? null : pickCustomer();
      const cashier = cashierFor();
      const plan: { id?: number; total?: number } = {};
      const payMethod: 'cash' | 'mpesa' = delivery
        ? 'mpesa'
        : channel === 'walkin'
          ? chance(0.68)
            ? 'cash'
            : 'mpesa'
          : chance(0.9)
            ? 'mpesa'
            : 'cash';
      const willCancel = chance(0.035);
      const neverPays = payMethod === 'mpesa' && !willCancel && chance(0.012);

      at(t0, () => {
        const items = basket();
        if (items.length === 0) return;
        const input: CreateOrderInput = {
          customer: customer ? { id: customer.id } : { name: '' },
          channel,
          deliveryMethod: delivery ? 'delivery' : 'pickup',
          ...(delivery
            ? { address: pick(ADDRESSES), deliveryFeeKes: pick([100, 100, 150, 200]) }
            : {}),
          note: chance(0.08)
            ? pick([
                'Ring on arrival',
                'Ripe tomatoes please',
                'Leave with the guard',
                'Call before delivery',
              ])
            : undefined,
          items,
          // Cash at the counter is taken on the spot.
          ...(payMethod === 'cash' && !delivery ? { payNow: { method: 'cash' as const } } : {}),
        };
        plan.id = createOrder(cashier, input);
        plan.total = getOrderRow(db, plan.id).total_kes;
        if (payMethod === 'cash' && !delivery) fulfil(plan.id, clock.t, false);
      });

      if (willCancel) {
        at(t0 + between(5, 40) * MIN, () => {
          if (plan.id && statusOf(plan.id) === 'new') {
            transitionOrder(cashier, plan.id, 'cancelled', {
              reason: pick([
                'Customer changed their mind',
                'Item out of stock, customer declined substitute',
                'Duplicate order',
              ]),
            });
          }
        });
        return;
      }
      if (neverPays) {
        at(t0 + between(26, 70) * 60 * MIN, () => {
          if (plan.id && statusOf(plan.id) === 'new') {
            transitionOrder(cashier, plan.id, 'cancelled', { reason: 'No payment received' });
          }
        });
        return;
      }
      if (payMethod === 'mpesa') {
        const tPay = t0 + between(1, 14) * MIN;
        const tConfirm = tPay + between(0, 12) * MIN;
        const split = chance(0.025);
        at(tPay, () => {
          if (!plan.id || !plan.total) return;
          const who = customer && !chance(0.12) ? customer : pick(customers);
          const first = split ? Math.round((plan.total * between(40, 70)) / 100) : plan.total;
          const ref = chance(0.7) ? orderNumber(plan.id) : null;
          const p = ingestPayments(cashier, [parsed(first, who, ref, clock.t - 30_000)], 'sms');
          const pid = p.created[0] as number;
          at(tConfirm, () => {
            // Two real sales of the same amount from one payer can land close together on some days.
            confirmPayment(cashier, pid, plan.id as number, { acknowledgeDuplicate: true });
            if (!split) return fulfil(plan.id as number, clock.t, delivery);
          });
          if (split) {
            const tSecond = tConfirm + between(6, 30) * MIN;
            at(tSecond, () => {
              const rest = (plan.total as number) - first;
              const p2 = ingestPayments(cashier, [parsed(rest, who, ref, clock.t - 30_000)], 'sms');
              at(tSecond + between(1, 6) * MIN, () => {
                confirmPayment(cashier, p2.created[0] as number, plan.id as number, {
                  acknowledgeDuplicate: true,
                });
                fulfil(plan.id as number, clock.t, delivery);
              });
            });
          }
        });
      } else if (delivery) {
        // Cash prepaid on a delivery order is not modelled; the branch above already forces M-Pesa.
      }
      // A few paid orders get cancelled by the owner and refunded.
      if (!willCancel && chance(0.012)) {
        at(t0 + between(40, 120) * MIN, () => {
          if (!plan.id) return;
          const s = statusOf(plan.id);
          if (s === 'paid' || s === 'packed') {
            transitionOrder(owner, plan.id, 'cancelled', {
              reason: pick(['Customer asked for a refund', 'Delivery area not covered']),
            });
            const pay = get<{ payment_id: number }>(
              db,
              "SELECT payment_id FROM payment_allocations WHERE order_id = ? AND kind = 'order' LIMIT 1",
              plan.id,
            );
            if (pay) refundExcess(owner, pay.payment_id, `Refunded by M-Pesa reversal ${code()}`);
          }
        });
      }
    };

    // ---- Timeline -------------------------------------------------------------------------
    const dayList = Array.from({ length: days }, (_, i) => addDays(firstDay, i));
    const weights = dayList.map((d, i) => {
      const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
      const weekend = dow === 6 ? 1.3 : dow === 0 ? 0.75 : 1;
      return (0.85 + (0.3 * i) / days) * weekend * (0.85 + rand() * 0.3);
    });
    const pastDays = dayList.filter((d) => d < today);
    const pastWeight = weights.slice(0, pastDays.length);
    const totalW = pastWeight.reduce((s, w) => s + w, 0);
    let assigned = 0;
    const counts = pastWeight.map((w, i) => {
      const n =
        i === pastWeight.length - 1
          ? historyOrders - assigned
          : Math.round((historyOrders * w) / totalW);
      assigned += n;
      return n;
    });
    counts.push(between(11, 15)); // today, before any that fall in the future get dropped

    const timeOfDay = (day: string) => {
      const hourIdx = weighted(
        HOUR_WEIGHT.map((_, i) => i),
        (i) => HOUR_WEIGHT[i] as number,
      );
      return (
        dayBounds(day, off)[0] +
        (6 + hourIdx) * 60 * MIN +
        between(0, 59) * MIN +
        between(0, 59) * 1000
      );
    };

    // Opening stock, then a daily restock round.
    at(dayBounds(firstDay, off)[0] + 5 * 60 * MIN + 30 * MIN, () => {
      for (const v of variants)
        receiveStock(owner, v.id, v.reorder * 6, undefined, 'Opening stock');
    });
    const restock = (when: number) =>
      at(when, () => {
        for (const v of variants) {
          if (onHand(db, v.id) <= v.reorder * 1.3) {
            const qty = v.reorder * between(4, 6);
            const unit = get<{ cost_kes: number }>(
              db,
              'SELECT cost_kes FROM variants WHERE id = ?',
              v.id,
            )?.cost_kes;
            receiveStock(
              owner,
              v.id,
              qty,
              unit,
              pick(['Supplier delivery', 'Wholesale run', 'Top-up from market']),
            );
          }
        }
      });

    dayList.forEach((day, i) => {
      const dayStart = dayBounds(day, off)[0];
      restock(dayStart + 6 * 60 * MIN + 20 * MIN);
      for (let k = 0; k < (counts[i] as number); k++) scheduleOrder(timeOfDay(day));

      // A few stock corrections and counts through the weeks.
      if (chance(0.42)) {
        at(dayStart + between(8, 17) * 60 * MIN, () => {
          const v = pick(variants);
          const have = onHand(db, v.id);
          if (chance(0.55) && have > 3) {
            adjustStock(
              owner,
              v.id,
              -between(1, 3),
              pick([
                'Damaged in storage',
                'Expired, thrown away',
                "Taken for the shop's own use",
                'Spilled',
              ]),
            );
          } else {
            stockTake(owner, v.id, Math.max(0, have + between(-3, 2)), 'Weekly shelf count');
          }
        });
      }

      // End-of-day close for every finished day, with the odd small variance.
      if (day < today) {
        at(dayStart + 21 * 60 * MIN + 30 * MIN + between(0, 25) * MIN, () => {
          const f = getClose(owner, day, floatKes).figures;
          const cashShort = chance(0.2) ? pick([-50, -20, 30, -100]) : 0;
          const mpesaShort = chance(0.08) ? pick([-10, 0, 40]) : 0;
          closeDay(owner, day, {
            openingFloatKes: floatKes,
            countedCashKes: floatKes + f.cashKes + cashShort,
            countedMpesaKes:
              f.mpesaConfirmedKes + f.mpesaPendingKes + f.mpesaDismissedKes + mpesaShort,
            ...(cashShort || mpesaShort
              ? {
                  note: pick([
                    'Change given wrongly during the lunch rush',
                    'Short by one soda, noted',
                    'Customer overpaid and was refunded in cash',
                    'Float counted again, small difference',
                  ]),
                }
              : {}),
          });
        });
      }
    });

    // ---- A realistic inbox: one of each situation, all in the last few hours --------------
    const ago = (m: number) => now - m * MIN;
    const wanjiku = customers[0] as (typeof customers)[number];
    const achieng = customers[1] as (typeof customers)[number];
    const mwende = customers[2] as (typeof customers)[number];
    const njeri = customers[3] as (typeof customers)[number];
    const kamau = customers[10] as (typeof customers)[number];
    const planted = (
      who: (typeof customers)[number],
      minutesAgo: number,
      lines: [string, number][],
      delivery = true,
    ) => {
      const holder: { id?: number; total?: number } = {};
      at(ago(minutesAgo), () => {
        const items = lines.map(([label, qty]) => {
          const v =
            variants.find((x) => `${x.name} (${x.label})` === label || x.name === label) ??
            variants[0]!;
          return { variantId: v.id, qty };
        });
        holder.id = createOrder(brian, {
          customer: { id: who.id },
          channel: 'whatsapp',
          deliveryMethod: delivery ? 'delivery' : 'pickup',
          ...(delivery ? { address: pick(ADDRESSES), deliveryFeeKes: 100 } : {}),
          items,
        });
        holder.total = getOrderRow(db, holder.id).total_kes;
      });
      return holder;
    };
    const pay = (
      holder: { id?: number; total?: number },
      minutesAgo: number,
      amount: (t: number) => number,
      who: { name: string; phone: string },
      withRef: boolean,
    ) =>
      at(ago(minutesAgo), () => {
        if (!holder.id || !holder.total) return;
        ingestPayments(
          brian,
          [
            parsed(
              amount(holder.total),
              who,
              withRef ? orderNumber(holder.id) : null,
              clock.t - 20_000,
            ),
          ],
          'sms',
        );
      });

    const a = planted(wanjiku, 70, [
      ['Maize flour (2 kg)', 2],
      ['White sugar (1 kg)', 1],
      ['Cooking oil (1 L)', 1],
    ]);
    pay(a, 62, (t) => t, wanjiku, true); // exact, reference + phone: high confidence
    const b = planted(achieng, 64, [
      ['Fresh milk (1 L)', 3],
      ['Sliced bread (400 g)', 2],
    ]);
    pay(b, 55, (t) => t, achieng, false); // exact, phone only: medium
    const c = planted(mwende, 58, [
      ['Tomatoes', 2],
      ['Onions', 1],
      ['Kale (sukuma wiki)', 4],
      ['Pishori rice (2 kg)', 1],
    ]);
    pay(c, 50, (t) => Math.round((t * 0.55) / 10) * 10, mwende, true); // partial
    const d = planted(njeri, 52, [
      ['Tea leaves (250 g)', 2],
      ['White sugar (2 kg)', 1],
    ]);
    pay(d, 45, (t) => t + 50, njeri, true); // overpay
    const e1 = planted(kamau, 48, [['Eggs (Tray of 30)', 1]]);
    const e2 = planted(kamau, 46, [['Eggs (Tray of 30)', 1]]);
    void e1;
    void e2;
    at(ago(40), () => {
      // ambiguous: same customer, two identical open orders, no reference
      ingestPayments(brian, [parsed(620, kamau, null, clock.t - 20_000)], 'sms');
    });
    const f1 = planted(
      customers[4] as (typeof customers)[number],
      44,
      [
        ['Sanitary pads (Pack of 8)', 2],
        ['Toothpaste (75 ml)', 1],
      ],
      false,
    );
    at(ago(36), () => {
      if (!f1.id) return;
      const who = customers[4] as (typeof customers)[number];
      const total = getOrderRow(db, f1.id).total_kes;
      // double payment: same payer and amount three minutes apart
      ingestPayments(brian, [parsed(total, who, orderNumber(f1.id), clock.t - 20_000)], 'sms');
    });
    at(ago(33), () => {
      if (!f1.id) return;
      const who = customers[4] as (typeof customers)[number];
      const total = getOrderRow(db, f1.id).total_kes;
      ingestPayments(brian, [parsed(total, who, orderNumber(f1.id), clock.t - 20_000)], 'sms');
    });
    // unmatched: unknown payers and amounts that fit no order
    at(ago(28), () =>
      ingestPayments(
        brian,
        [parsed(2350, { name: 'Kiprop Test', phone: '254700000901' }, null, clock.t - 20_000)],
        'sms',
      ),
    );
    at(ago(21), () =>
      ingestPayments(
        brian,
        [parsed(75, { name: 'Halima Test', phone: '254700000902' }, 'THANKS', clock.t - 20_000)],
        'sms',
      ),
    );
    at(ago(12), () =>
      ingestPayments(
        brian,
        [
          parsed(
            4100,
            { name: 'Juma Test', phone: '254700000903' },
            'ORDER 9999',
            clock.t - 20_000,
          ),
        ],
        'sms',
      ),
    );
    // stale unmatched payments from earlier days, still waiting
    at(now - 5 * 24 * 60 * MIN, () =>
      ingestPayments(
        faith,
        [parsed(1250, { name: 'Maina Test', phone: '254700000904' }, null, clock.t - 20_000)],
        'sms',
      ),
    );
    at(now - 9 * 24 * 60 * MIN, () =>
      ingestPayments(
        faith,
        [parsed(300, { name: 'Omondi Test', phone: '254700000905' }, null, clock.t - 20_000)],
        'sms',
      ),
    );
    // excess waiting for a refund: a paid order the owner cancelled
    const g = planted(
      customers[5] as (typeof customers)[number],
      150,
      [
        ['Bar soap (Pack of 3)', 2],
        ['Washing powder (1 kg)', 1],
      ],
      false,
    );
    at(ago(143), () => g.id && recordPayment(brian, g.id, { method: 'cash' }));
    at(
      ago(100),
      () =>
        g.id &&
        transitionOrder(owner, g.id, 'cancelled', {
          reason: 'Customer returned: wrong washing powder',
        }),
    );

    // Orders that were just paid and are waiting at the packing bench.
    const paidPlanted = (
      who: (typeof customers)[number],
      minutesAgo: number,
      lines: [string, number][],
      delivery: boolean,
      pack: boolean,
    ) => {
      const h = planted(who, minutesAgo, lines, delivery);
      at(ago(minutesAgo - 3), () => {
        if (!h.id || !h.total) return;
        const pid = ingestPayments(
          brian,
          [parsed(h.total, who, orderNumber(h.id), clock.t - 20_000)],
          'sms',
        ).created[0] as number;
        confirmPayment(brian, pid, h.id);
      });
      if (pack) at(ago(minutesAgo - 15), () => void (h.id && move(chege, h.id, 'packed', 'paid')));
    };
    paidPlanted(
      customers[6] as (typeof customers)[number],
      32,
      [
        ['Maize flour (2 kg)', 3],
        ['Fresh milk (500 ml)', 4],
        ['Sliced bread (400 g)', 2],
        ['Tomatoes', 1],
      ],
      true,
      false,
    );
    paidPlanted(
      customers[7] as (typeof customers)[number],
      26,
      [
        ['Cooking oil (1 L)', 2],
        ['White sugar (1 kg)', 2],
      ],
      true,
      false,
    );
    paidPlanted(
      customers[8] as (typeof customers)[number],
      22,
      [
        ['Toilet paper (4 rolls)', 2],
        ['Bar soap (Single bar)', 3],
        ['Washing powder (500 g)', 1],
      ],
      false,
      false,
    );
    paidPlanted(
      customers[9] as (typeof customers)[number],
      41,
      [
        ['Eggs (Half tray (15))', 2],
        ['Kale (sukuma wiki)', 3],
      ],
      true,
      true,
    );

    // Leave a handful of items running low so the dashboard has something to say.
    at(ago(240), () => {
      const low = variants.filter((_, i) => i % 11 === 3).slice(0, 7);
      for (const v of low) {
        stockTake(
          owner,
          v.id,
          Math.max(0, Math.floor(v.reorder * 0.5)),
          'Shelf count before the supplier run',
        );
      }
    });

    events.sort((x, y) => x.t - y.t || x.seq - y.seq);
    for (cursor = 0; cursor < events.length; cursor++) (events[cursor] as Event).run();

    return {
      staff: STAFF.length,
      products: PRODUCTS.length,
      variants: variants.length,
      customers: customers.length,
      orders: (get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM orders')?.n ?? 0) as number,
      payments: (get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM payments')?.n ?? 0) as number,
      pendingPayments: (get<{ n: number }>(
        db,
        "SELECT COUNT(*) AS n FROM payments WHERE status = 'pending'",
      )?.n ?? 0) as number,
      ledgerEntries: (get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM stock_ledger')?.n ??
        0) as number,
      closes: (get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM day_closes')?.n ?? 0) as number,
      firstDay,
      today,
    };
  });
}
