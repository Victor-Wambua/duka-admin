import { STATUS_LABEL, CHANNEL_LABEL } from '@shared/constants.js';
import type { Channel, OrderStatus } from '@shared/constants.js';
import type { AuditEntry } from '@shared/dto.js';
import { formatKes } from './format';

const label = (s: unknown) => STATUS_LABEL[s as OrderStatus] ?? String(s);

/** A plain-language line for one audit entry on an order's timeline. */
export function describeAudit(e: AuditEntry): string {
  const d = e.detail ?? {};
  switch (e.action) {
    case 'order.created':
      return `Order created from ${CHANNEL_LABEL[d.channel as Channel] ?? 'unknown channel'} for ${formatKes(Number(d.totalKes ?? 0))}`;
    case 'order.status': {
      const base = `Moved from ${label(d.from)} to ${label(d.to)}`;
      if (d.automatic) return `${base} automatically once payment covered the total`;
      return d.reason ? `${base}. Reason: ${String(d.reason)}` : base;
    }
    case 'order.payment_applied': {
      const how = d.method === 'cash' ? 'Cash' : `M-Pesa ${String(d.txCode ?? '')}`.trim();
      return `${how} payment of ${formatKes(Number(d.amountKes ?? 0))} applied`;
    }
    case 'order.gateway_requested':
      return `Asked the payments gateway for an M-Pesa payment of ${formatKes(Number(d.amountKes ?? 0))}${d.phoneMasked ? ` from ${String(d.phoneMasked)}` : ''}`;
    default:
      return e.action;
  }
}
