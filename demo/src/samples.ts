/**
 * Builds a few invented "money received" messages from the shop's current state, and checks each
 * one with the real parser and matcher so the label on it is true. Pasting them into the Payments
 * inbox exercises the same code path as a real paste.
 */
import { matchPayment } from '../../server/domain/matching.js';
import type { OpenOrder } from '../../server/domain/matching.js';
import { parseSms } from '../../server/domain/mpesaParser.js';
import { openOrdersWithBalance } from '../../server/domain/orderCore.js';
import type { Db } from '../../server/db/core.js';
import { orderNumber } from '../../shared/money.js';

export interface Sample {
  kind: 'matched' | 'ambiguous' | 'unmatched';
  label: string;
  sms: string;
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function code(rand: () => number): string {
  let out = 'DM';
  for (let i = 0; i < 8; i++) out += ALPHABET[Math.floor(rand() * ALPHABET.length)];
  return out;
}

const money = (n: number) => `Ksh${n.toLocaleString('en-US')}.00`;
const local = (phone: string) => `0${phone.slice(3)}`;

function message(
  rand: () => number,
  amount: number,
  from: { name: string; phone?: string | null },
  ref?: string,
) {
  const who = [from.name.toUpperCase(), from.phone ? local(from.phone) : ''].filter(Boolean);
  return (
    `${code(rand)} Confirmed. You have received ${money(amount)} from ${who.join(' ')}.` +
    `${ref ? ` Account Number ${ref}.` : ''} New business balance is Ksh25,000.00.`
  );
}

export function buildSamples(db: Db, now = Date.now(), rand: () => number = Math.random): Sample[] {
  const open: OpenOrder[] = openOrdersWithBalance(db).map((o) => ({
    id: o.id,
    totalKes: o.total_kes,
    balanceKes: o.total_kes - o.paid_kes,
    paidKes: o.paid_kes,
    customerName: o.customer_name,
    customerPhone: o.customer_phone,
    createdAt: o.created_at,
  }));
  const kindOf = (sms: string) => {
    const parsed = parseSms(sms);
    if (!('txCode' in parsed)) return null;
    return matchPayment({ ...parsed, receivedAt: parsed.receivedAt ?? now }, open).kind;
  };
  const out: Sample[] = [];

  for (const o of [...open].sort((a, b) => b.id - a.id)) {
    if (!o.customerPhone || o.balanceKes < 100) continue;
    const sms = message(
      rand,
      o.balanceKes,
      { name: o.customerName, phone: o.customerPhone },
      orderNumber(o.id),
    );
    if (kindOf(sms) === 'exact') {
      out.push({
        kind: 'matched',
        label: `Names ${orderNumber(o.id)} and pays its balance of KES ${o.balanceKes}. Expect a confident match.`,
        sms,
      });
      break;
    }
  }

  const byBalance = new Map<number, OpenOrder[]>();
  for (const o of open) byBalance.set(o.balanceKes, [...(byBalance.get(o.balanceKes) ?? []), o]);
  for (const [balance, orders] of byBalance) {
    if (orders.length < 2) continue;
    const sms = message(rand, balance, { name: 'Grace Test', phone: '254700000911' });
    if (kindOf(sms) === 'ambiguous') {
      out.push({
        kind: 'ambiguous',
        label: `KES ${balance} from a stranger with no reference. ${orders.length} open orders owe exactly that, so it cannot pick one.`,
        sms,
      });
      break;
    }
  }

  for (const amount of [1234, 2718, 3141, 4567, 5821]) {
    const sms = message(rand, amount, { name: 'Peter Test', phone: '254700000912' });
    if (kindOf(sms) === 'unmatched') {
      out.push({
        kind: 'unmatched',
        label: `KES ${amount} from an unknown sender with no reference. Nothing fits it.`,
        sms,
      });
      break;
    }
  }
  return out;
}
