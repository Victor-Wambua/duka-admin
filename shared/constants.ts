export const ORDER_STATUSES = [
  'new',
  'paid',
  'packed',
  'out_for_delivery',
  'ready_for_pickup',
  'completed',
  'cancelled',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ROLES = ['owner', 'cashier', 'packer'] as const;
export type Role = (typeof ROLES)[number];

export const CHANNELS = ['whatsapp', 'storefront', 'walkin'] as const;
export type Channel = (typeof CHANNELS)[number];

export const DELIVERY_METHODS = ['delivery', 'pickup'] as const;
export type DeliveryMethod = (typeof DELIVERY_METHODS)[number];

export const PAYMENT_METHODS = ['cash', 'mpesa'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = ['pending', 'confirmed', 'dismissed'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const LEDGER_KINDS = ['receive', 'sale', 'adjustment', 'return', 'stocktake'] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

export const STATUS_LABEL: Record<OrderStatus, string> = {
  new: 'New',
  paid: 'Paid',
  packed: 'Packed',
  out_for_delivery: 'Out for delivery',
  ready_for_pickup: 'Ready for pickup',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export const CHANNEL_LABEL: Record<Channel, string> = {
  whatsapp: 'WhatsApp',
  storefront: 'Storefront',
  walkin: 'Walk-in',
};

/** Confidence bands for payment matching (score is 0-100). */
export const CONFIDENCE_HIGH = 85;
export const CONFIDENCE_MEDIUM = 55;
export const CONFIDENCE_LOW = 30;
/** Two candidates this close together (and both plausible) make a match ambiguous. */
export const AMBIGUITY_GAP = 10;
