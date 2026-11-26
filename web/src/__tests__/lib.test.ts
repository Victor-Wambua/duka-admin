import { describe, expect, it } from 'vitest';
import { advanceAction, columnOf, moveTarget, neighbour } from '../lib/board';
import { describeAudit } from '../lib/audit';
import { dayOf, formatDateTime, formatDay, formatKes, formatTime, timeAgo } from '../lib/format';
import { heatLevel, niceScale } from '../ui/charts';
import { parseKes } from '../ui/Field';

describe('board moves', () => {
  it('maps statuses to columns', () => {
    expect(columnOf('new')).toBe('new');
    expect(columnOf('out_for_delivery')).toBe('dispatch');
    expect(columnOf('ready_for_pickup')).toBe('dispatch');
    expect(columnOf('cancelled')).toBe('done');
  });

  it('only allows the next legal column, and picks delivery or pickup for dispatch', () => {
    expect(moveTarget({ status: 'paid', deliveryMethod: 'delivery' }, 'packed')).toBe('packed');
    expect(moveTarget({ status: 'packed', deliveryMethod: 'delivery' }, 'dispatch')).toBe(
      'out_for_delivery',
    );
    expect(moveTarget({ status: 'packed', deliveryMethod: 'pickup' }, 'dispatch')).toBe(
      'ready_for_pickup',
    );
    expect(moveTarget({ status: 'new', deliveryMethod: 'delivery' }, 'packed')).toBeNull();
    expect(moveTarget({ status: 'paid', deliveryMethod: 'delivery' }, 'dispatch')).toBeNull();
  });

  it('never offers cancelling as a drop target', () => {
    expect(moveTarget({ status: 'new', deliveryMethod: 'delivery' }, 'done')).toBeNull();
    expect(moveTarget({ status: 'paid', deliveryMethod: 'delivery' }, 'done')).toBeNull();
    expect(moveTarget({ status: 'out_for_delivery', deliveryMethod: 'delivery' }, 'done')).toBe(
      'completed',
    );
  });

  it('allows a failed delivery to go back to packed', () => {
    expect(moveTarget({ status: 'out_for_delivery', deliveryMethod: 'delivery' }, 'packed')).toBe(
      'packed',
    );
  });

  it('finds neighbouring columns and stops at the ends', () => {
    expect(neighbour('new', -1)).toBeNull();
    expect(neighbour('new', 1)).toBe('paid');
    expect(neighbour('done', 1)).toBeNull();
  });

  it('labels the forward action for each stage', () => {
    expect(advanceAction({ status: 'new', deliveryMethod: 'delivery' })).toBeNull();
    expect(advanceAction({ status: 'paid', deliveryMethod: 'delivery' })?.label).toBe(
      'Mark packed',
    );
    expect(advanceAction({ status: 'packed', deliveryMethod: 'pickup' })?.to).toBe(
      'ready_for_pickup',
    );
    expect(advanceAction({ status: 'ready_for_pickup', deliveryMethod: 'pickup' })?.label).toBe(
      'Handed over',
    );
  });
});

describe('formatting', () => {
  it('formats whole shillings with thousands separators', () => {
    expect(formatKes(0)).toBe('KES 0');
    expect(formatKes(1234567)).toBe('KES 1,234,567');
    expect(formatKes(-1500)).toBe('-KES 1,500');
  });

  it('shows Nairobi time regardless of the machine time zone', () => {
    const t = Date.parse('2026-03-10T21:30:00Z'); // 00:30 on the 11th in Nairobi
    expect(formatTime(t)).toBe('12:30 AM');
    expect(dayOf(t)).toBe('2026-03-11');
    expect(formatDay('2026-03-11')).toBe('Wed 11 Mar');
  });

  it('says today, yesterday, or the date', () => {
    const now = Date.parse('2026-03-10T09:00:00+03:00');
    expect(formatDateTime(Date.parse('2026-03-10T08:05:00+03:00'), now)).toBe('Today 8:05 AM');
    expect(formatDateTime(Date.parse('2026-03-09T15:00:00+03:00'), now)).toBe('Yesterday 3:00 PM');
    expect(formatDateTime(Date.parse('2026-03-01T15:00:00+03:00'), now)).toBe('1 Mar, 3:00 PM');
    expect(timeAgo(now - 5 * 60_000, now)).toBe('5 min ago');
  });

  it('parses money input as whole shillings only', () => {
    expect(parseKes('1,500')).toBe(1500);
    expect(parseKes(' 20 ')).toBe(20);
    expect(parseKes('12.50')).toBeNull();
    expect(parseKes('-5')).toBeNull();
    expect(parseKes('abc')).toBeNull();
    expect(parseKes('')).toBeNull();
  });
});

describe('chart maths', () => {
  it('chooses round axis ceilings', () => {
    expect(niceScale(0)).toEqual({ top: 4, step: 1 });
    expect(niceScale(18_910)).toEqual({ top: 20_000, step: 5_000 });
    expect(niceScale(9_000).top).toBe(10_000);
    expect(niceScale(100).top).toBeGreaterThanOrEqual(100);
  });

  it('bands heat levels relative to the busiest hour', () => {
    expect(heatLevel(0, 10)).toBe(0);
    expect(heatLevel(2, 10)).toBe(1);
    expect(heatLevel(5, 10)).toBe(2);
    expect(heatLevel(7, 10)).toBe(3);
    expect(heatLevel(10, 10)).toBe(4);
    expect(heatLevel(3, 0)).toBe(0);
  });
});

describe('audit wording', () => {
  const base = { id: 1, at: 0, staffName: 'Amina' };
  it('explains automatic and manual status changes', () => {
    expect(
      describeAudit({
        ...base,
        action: 'order.status',
        detail: { from: 'new', to: 'paid', automatic: true },
      }),
    ).toMatch(/New to Paid automatically/);
    expect(
      describeAudit({
        ...base,
        action: 'order.status',
        detail: { from: 'paid', to: 'cancelled', reason: 'Refunded' },
      }),
    ).toBe('Moved from Paid to Cancelled. Reason: Refunded');
  });
  it('describes payments by method', () => {
    expect(
      describeAudit({
        ...base,
        action: 'order.payment_applied',
        detail: { method: 'mpesa', txCode: 'ABC1234567', amountKes: 300 },
      }),
    ).toBe('M-Pesa ABC1234567 payment of KES 300 applied');
    expect(
      describeAudit({
        ...base,
        action: 'order.payment_applied',
        detail: { method: 'cash', amountKes: 90 },
      }),
    ).toBe('Cash payment of KES 90 applied');
  });
});
