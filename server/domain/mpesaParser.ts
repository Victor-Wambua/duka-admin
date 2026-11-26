import { normalisePhone } from '../../shared/money.js';
import { parseCsv } from '../lib/csv.js';

/**
 * Parser for a simplified, SYNTHETIC "money received" SMS. It is modelled on the general shape of
 * M-Pesa till / pay-bill notifications but is not a copy of any real message and has not been
 * checked against live traffic. Two shapes are accepted:
 *
 *   A  SHK3A9X2PQ Confirmed. You have received Ksh1,500.00 from JOHN KAMAU 0700000001
 *      on 12/11/26 at 2:14 PM. Account Number D-0123. New business balance is Ksh12,345.00.
 *   B  SHK3A9X2PQ Confirmed. Ksh1,500.00 received from 254700000001 JOHN KAMAU.
 *      Account Number D-0123 New Utility balance is Ksh12,345.00.
 *
 * See docs/MPESA-FORMAT.md for the full field list.
 */
export interface ParsedPayment {
  txCode: string;
  amountKes: number;
  payerPhone: string | null;
  payerName: string | null;
  accountRef: string | null;
  /** Epoch ms; null when the message carried no usable date/time. */
  receivedAt: number | null;
  raw: string;
}

export interface ParseFailure {
  raw: string;
  reason: string;
}

const CODE_RE = /^\s*([A-Z0-9]{10})\s+Confirmed\b/i;
const AMOUNT_RE = /Ksh\.?\s?([\d,]+(?:\.\d{1,2})?)/i;
const DATE_RE = /(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\s+at\s+(\d{1,2}):(\d{2})\s*(AM|PM)/i;
const ACCOUNT_RE = /Account(?: Number)?[:\s]+([A-Za-z0-9][A-Za-z0-9-]{0,19})/i;
const PHONE_RE = /(?:\+?254|0)[\s-]?[17](?:[\s-]?\d){8}/;

export function parseAmount(text: string): number | null {
  const m = /^[\d,]+(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const [whole, cents] = text.replace(/,/g, '').split('.');
  if (cents && Number(cents) !== 0) return null;
  const n = Number(whole);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Local time at UTC+offset to epoch ms. */
function toEpoch(y: number, mo: number, d: number, h: number, mi: number, offsetMinutes: number) {
  return Date.UTC(y, mo - 1, d, h, mi) - offsetMinutes * 60_000;
}

export function parseSms(raw: string, offsetMinutes = 180): ParsedPayment | ParseFailure {
  const text = raw.replace(/\s+/g, ' ').trim();
  const code = CODE_RE.exec(text);
  if (!code)
    return { raw, reason: 'Does not start with a 10-character code followed by "Confirmed"' };
  const amountMatch = AMOUNT_RE.exec(text);
  if (!amountMatch) return { raw, reason: 'No "Ksh" amount found' };
  const amountKes = parseAmount(amountMatch[1] as string);
  if (amountKes === null) {
    return { raw, reason: `Amount "${amountMatch[1]}" is not a whole number of shillings` };
  }
  if (!/\breceived\b/i.test(text)) {
    return { raw, reason: 'Not a "received" message (money going out is ignored)' };
  }

  const from = /\bfrom\s+(.+?)(?:\s+on\s+\d|\.\s|\.$|\s+Account\b|\s+New\b|$)/i.exec(text);
  let payerPhone: string | null = null;
  let payerName: string | null = null;
  if (from) {
    const chunk = from[1] as string;
    const phoneMatch = PHONE_RE.exec(chunk);
    if (phoneMatch) payerPhone = normalisePhone(phoneMatch[0]);
    const name = chunk.replace(PHONE_RE, '').replace(/\s+/g, ' ').trim();
    payerName = name ? name.toUpperCase() : null;
  }

  const account = ACCOUNT_RE.exec(text);
  const accountRef = account ? (account[1] as string).toUpperCase() : null;

  let receivedAt: number | null = null;
  const d = DATE_RE.exec(text);
  if (d) {
    let hour = Number(d[4]) % 12;
    if ((d[6] as string).toUpperCase() === 'PM') hour += 12;
    const year = d[3]!.length === 2 ? 2000 + Number(d[3]) : Number(d[3]);
    const ms = toEpoch(year, Number(d[2]), Number(d[1]), hour, Number(d[5]), offsetMinutes);
    receivedAt = Number.isNaN(ms) ? null : ms;
  }

  return {
    txCode: (code[1] as string).toUpperCase(),
    amountKes,
    payerPhone,
    payerName,
    accountRef,
    receivedAt,
    raw: raw.trim(),
  };
}

/** Split a pasted blob into messages (one per line, or several per line) and parse each. */
export function parseSmsBatch(blob: string, offsetMinutes = 180) {
  const messages = blob
    .split(/(?=\b[A-Z0-9]{10}\s+Confirmed\b)/i)
    .map((m) => m.trim())
    .filter(Boolean);
  const parsed: ParsedPayment[] = [];
  const failures: ParseFailure[] = [];
  for (const m of messages) {
    const r = parseSms(m, offsetMinutes);
    if ('txCode' in r) parsed.push(r);
    else failures.push(r);
  }
  return { parsed, failures };
}

const HEADER_ALIASES: Record<string, string> = {
  code: 'code',
  receipt: 'code',
  'receipt no': 'code',
  'receipt no.': 'code',
  'transaction code': 'code',
  time: 'time',
  'completion time': 'time',
  date: 'time',
  'received at': 'time',
  amount: 'amount',
  'paid in': 'amount',
  phone: 'phone',
  msisdn: 'phone',
  name: 'name',
  sender: 'name',
  'sender name': 'name',
  reference: 'ref',
  'account number': 'ref',
  account: 'ref',
  ref: 'ref',
};

function parseCsvTime(value: string, offsetMinutes: number): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::\d{2})?(Z|[+-]\d{2}:?\d{2})?$/.exec(
    value.trim(),
  );
  if (!m) return null;
  const [, y, mo, d, h, mi, tz] = m;
  const local = Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!);
  if (!tz) return local - offsetMinutes * 60_000;
  if (tz === 'Z') return local;
  const sign = tz.startsWith('-') ? -1 : 1;
  const digits = tz.slice(1).replace(':', '');
  return local - sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60_000;
}

/**
 * Import format (documented in docs/MPESA-FORMAT.md): a header row, then one payment per row.
 * Recognised columns: code, time (YYYY-MM-DD HH:mm), amount, phone, name, reference.
 */
export function parseCsvPayments(text: string, offsetMinutes = 180) {
  const rows = parseCsv(text);
  const parsed: ParsedPayment[] = [];
  const failures: ParseFailure[] = [];
  const header = rows[0];
  if (!header) return { parsed, failures: [{ raw: '', reason: 'The file is empty' }] };
  const cols = new Map<string, number>();
  header.forEach((h, i) => {
    const key = HEADER_ALIASES[h.trim().toLowerCase()];
    if (key && !cols.has(key)) cols.set(key, i);
  });
  for (const need of ['code', 'amount', 'time']) {
    if (!cols.has(need)) {
      return {
        parsed,
        failures: [{ raw: header.join(','), reason: `Missing a "${need}" column` }],
      };
    }
  }
  for (const row of rows.slice(1)) {
    const cell = (k: string) => (cols.has(k) ? (row[cols.get(k) as number] ?? '').trim() : '');
    const raw = row.join(',');
    const code = cell('code').toUpperCase();
    if (!/^[A-Z0-9]{10}$/.test(code)) {
      failures.push({ raw, reason: `"${cell('code')}" is not a 10-character transaction code` });
      continue;
    }
    const amountKes = parseAmount(cell('amount'));
    if (amountKes === null) {
      failures.push({
        raw,
        reason: `Amount "${cell('amount')}" is not a positive whole number of shillings`,
      });
      continue;
    }
    const receivedAt = parseCsvTime(cell('time'), offsetMinutes);
    if (receivedAt === null) {
      failures.push({ raw, reason: `Time "${cell('time')}" is not YYYY-MM-DD HH:mm` });
      continue;
    }
    parsed.push({
      txCode: code,
      amountKes,
      payerPhone: normalisePhone(cell('phone')),
      payerName: cell('name') ? cell('name').toUpperCase() : null,
      accountRef: cell('ref') ? cell('ref').toUpperCase() : null,
      receivedAt,
      raw,
    });
  }
  return { parsed, failures };
}
