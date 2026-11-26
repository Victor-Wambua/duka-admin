import { STATUS_LABEL, CHANNEL_LABEL } from '@shared/constants.js';
import type { Channel, OrderStatus } from '@shared/constants.js';
import { Icon } from './Icon';

export function StatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`badge ${status}`}>{STATUS_LABEL[status]}</span>;
}

const CHANNEL_ICON: Record<Channel, string> = {
  whatsapp: 'message',
  storefront: 'store',
  walkin: 'walk',
};
export function ChannelTag({ channel }: { channel: Channel }) {
  return (
    <span className="muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
      <Icon name={CHANNEL_ICON[channel]} size={14} />
      {CHANNEL_LABEL[channel]}
    </span>
  );
}
