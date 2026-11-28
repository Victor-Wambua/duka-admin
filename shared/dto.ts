import type {
  Channel,
  DeliveryMethod,
  LedgerKind,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from './constants.js';

/** Shapes the API returns. The server builds them; the web app only reads them. */

export interface AuditEntry {
  id: number;
  at: number;
  action: string;
  detail: Record<string, unknown> | null;
  staffName: string | null;
}

export interface OrderSummary {
  id: number;
  number: string;
  customerId: number;
  customerName: string;
  customerPhone: string | null;
  channel: Channel;
  status: OrderStatus;
  deliveryMethod: DeliveryMethod;
  address: string | null;
  note: string | null;
  totalKes: number;
  paidKes: number;
  balanceKes: number;
  itemCount: number;
  createdAt: number;
  updatedAt: number;
  createdByName: string | null;
}

export interface OrderDetail extends OrderSummary {
  deliveryFeeKes: number;
  subtotalKes: number;
  cancelReason: string | null;
  items: {
    id: number;
    variantId: number;
    sku: string;
    name: string;
    unitPriceKes: number;
    qty: number;
    lineTotalKes: number;
  }[];
  payments: {
    paymentId: number;
    method: PaymentMethod;
    txCode: string | null;
    amountKes: number;
    reason: string | null;
    at: number;
    staffName: string | null;
  }[];
  timeline: AuditEntry[];
  nextStatuses: OrderStatus[];
}

export interface PackingOrder {
  id: number;
  number: string;
  status: OrderStatus;
  deliveryMethod: DeliveryMethod;
  customerName: string;
  address: string | null;
  note: string | null;
  createdAt: number;
  items: { name: string; qty: number }[];
  nextStatuses: OrderStatus[];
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

export interface CandidateDto {
  orderId: number;
  number: string;
  customerName: string;
  totalKes: number;
  balanceKes: number;
  createdAt: number;
  score: number;
  confidence: 'high' | 'medium' | 'low';
  relation: 'exact' | 'partial' | 'overpay';
  reasons: string[];
}

export interface MatchDto {
  kind: MatchKind;
  candidates: CandidateDto[];
  /** Offered for one-click confirm; null when ambiguous or nothing plausible. */
  best: CandidateDto | null;
}

export interface PaymentDto {
  id: number;
  method: PaymentMethod;
  source: 'sms' | 'csv' | 'manual' | 'gateway';
  /** The gateway's payment id, when the payment came through the payments gateway. */
  gatewayId: string | null;
  txCode: string | null;
  amountKes: number;
  payerPhone: string | null;
  payerName: string | null;
  accountRef: string | null;
  receivedAt: number;
  status: PaymentStatus;
  duplicateOfId: number | null;
  duplicateOfCode: string | null;
  note: string | null;
  allocatedKes: number;
  refundedKes: number;
  unallocatedKes: number;
  resolvedByName: string | null;
  resolvedAt: number | null;
  /** Reference points at an order that is already fully paid: likely a second payment for it. */
  alreadyPaidOrderNumber: string | null;
  match: MatchDto | null;
}

export interface ConfirmResult {
  paymentId: number;
  orderId: number;
  allocatedKes: number;
  excessKes: number;
  orderStatus: string;
  balanceKes: number;
}

export interface IngestResult {
  created: number[];
  duplicates: string[];
}

export interface CustomerDto {
  id: number;
  name: string;
  phone: string | null;
  note: string | null;
  createdAt: number;
  orderCount: number;
  lifetimeValueKes: number;
  outstandingKes: number;
  creditKes: number;
  lastOrderAt: number | null;
}

export interface DashboardDto {
  today: string;
  takings: { cashKes: number; mpesaKes: number; totalKes: number; paymentCount: number };
  awaiting: { count: number; kes: number };
  ordersToday: { count: number; salesKes: number };
  statusCounts: Record<OrderStatus, number>;
  lowStock: {
    variantId: number;
    name: string;
    sku: string;
    onHand: number;
    reorderLevel: number;
  }[];
  bestSellers: { name: string; qty: number; revenueKes: number }[];
  salesByDay: { day: string; orders: number; salesKes: number; takingsKes: number }[];
  hourly: { hour: number; orders: number }[];
  hourlyToday: { hour: number; orders: number }[];
}

export interface DayFigures {
  day: string;
  orders: number;
  salesKes: number;
  cashKes: number;
  mpesaConfirmedKes: number;
  mpesaPendingKes: number;
  mpesaDismissedKes: number;
  pendingPayments: number;
}

export interface CloseRecord {
  day: string;
  openingFloatKes: number;
  expectedCashKes: number;
  countedCashKes: number;
  cashVarianceKes: number;
  expectedMpesaKes: number;
  countedMpesaKes: number;
  mpesaVarianceKes: number;
  pendingPayments: number;
  note: string | null;
  closedByName: string;
  closedAt: number;
}

export type AmountRelation = 'exact' | 'partial' | 'overpay';

export type Confidence = 'high' | 'medium' | 'low';

export type MatchKind = AmountRelation | 'ambiguous' | 'unmatched';
