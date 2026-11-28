import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { OrderSummary, PaymentDto } from '@shared/dto.js';
import { Kanban } from '../ui/Kanban';
import { PaymentCard } from '../ui/PaymentCard';
import { HeatStrip, SalesChart } from '../ui/charts';
import { Dialog } from '../ui/Dialog';
import { StatusBadge } from '../ui/Badges';

const order = (over: Partial<OrderSummary> = {}): OrderSummary => ({
  id: 12,
  number: 'D-0012',
  customerId: 1,
  customerName: 'Wanjiku Test',
  customerPhone: '254700000001',
  channel: 'whatsapp',
  status: 'paid',
  deliveryMethod: 'delivery',
  address: 'Gate 4',
  note: null,
  totalKes: 1500,
  paidKes: 1500,
  balanceKes: 0,
  itemCount: 3,
  createdAt: Date.parse('2026-03-10T09:00:00+03:00'),
  updatedAt: 0,
  createdByName: 'Brian',
  ...over,
});

function renderBoard(orders: OrderSummary[], canAdvance = true) {
  const onMove = vi.fn();
  const onOpen = vi.fn();
  const onRefuse = vi.fn();
  render(
    <Kanban
      orders={orders}
      onMove={onMove}
      onOpen={onOpen}
      onRefuse={onRefuse}
      canAdvance={() => canAdvance}
    />,
  );
  return { onMove, onOpen, onRefuse };
}

describe('Kanban', () => {
  it('puts each order in its column and counts them', () => {
    renderBoard([
      order(),
      order({ id: 13, number: 'D-0013', status: 'new', paidKes: 0, balanceKes: 1500 }),
      order({ id: 14, number: 'D-0014', status: 'ready_for_pickup' }),
    ]);
    const paid = screen.getByRole('region', { name: /^Paid/ });
    expect(within(paid).getByText('D-0012')).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: /^New/ })).getByText('Unpaid'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: /^Out/ })).getByText('D-0014'),
    ).toBeInTheDocument();
  });

  it('moves a focused card with Shift+ArrowRight', () => {
    const { onMove } = renderBoard([order()]);
    const card = screen.getByRole('listitem', { name: /D-0012/ });
    card.focus();
    fireEvent.keyDown(card, { key: 'ArrowRight', shiftKey: true });
    expect(onMove).toHaveBeenCalledWith(expect.objectContaining({ id: 12 }), 'packed');
    expect(screen.getByRole('status')).toHaveTextContent('D-0012 moved to Packed');
  });

  it('sends new to paid to the server, which decides whether payment covers it', () => {
    const { onMove } = renderBoard([order({ status: 'new', paidKes: 0, balanceKes: 1500 })]);
    fireEvent.keyDown(screen.getByRole('listitem', { name: /D-0012/ }), {
      key: 'ArrowRight',
      shiftKey: true,
    });
    expect(onMove).toHaveBeenCalledWith(expect.anything(), 'paid');
  });

  it('refuses an illegal keyboard move without calling the server', () => {
    const { onMove, onRefuse } = renderBoard([
      order({ id: 20, number: 'D-0020', status: 'packed' }),
    ]);
    fireEvent.keyDown(screen.getByRole('listitem', { name: /D-0020/ }), {
      key: 'ArrowLeft',
      shiftKey: true,
    });
    expect(onRefuse).toHaveBeenCalledOnce();
    expect(onMove).not.toHaveBeenCalled();
  });

  it('opens the order on Enter and offers a one-click next step', async () => {
    const { onOpen, onMove } = renderBoard([order()]);
    const card = screen.getByRole('listitem', { name: /D-0012/ });
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: /Mark packed/ }));
    expect(onMove).toHaveBeenCalledWith(expect.objectContaining({ id: 12 }), 'packed');
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('hides the next-step button when the role may not make that move', () => {
    renderBoard([order()], false);
    expect(screen.queryByRole('button', { name: /Mark packed/ })).toBeNull();
  });
});

const candidate = (over = {}) => ({
  orderId: 12,
  number: 'D-0012',
  customerName: 'Wanjiku Test',
  totalKes: 1500,
  balanceKes: 1500,
  createdAt: 0,
  score: 100,
  confidence: 'high' as const,
  relation: 'exact' as const,
  reasons: ['Reference D-0012 names this order'],
  ...over,
});

const payment = (over: Partial<PaymentDto> = {}): PaymentDto => ({
  id: 5,
  method: 'mpesa',
  source: 'sms',
  gatewayId: null,
  txCode: 'SHK3A9X2PQ',
  amountKes: 1500,
  payerPhone: '254700000001',
  payerName: 'WANJIKU TEST',
  accountRef: 'D-0012',
  receivedAt: 0,
  status: 'pending',
  duplicateOfId: null,
  duplicateOfCode: null,
  note: null,
  allocatedKes: 0,
  refundedKes: 0,
  unallocatedKes: 1500,
  resolvedByName: null,
  resolvedAt: null,
  alreadyPaidOrderNumber: null,
  match: { kind: 'exact', candidates: [candidate()], best: candidate() },
  ...over,
});

function renderCard(p: PaymentDto, canConfirm = true) {
  const onConfirm = vi.fn();
  const onPick = vi.fn();
  const onDismiss = vi.fn();
  render(
    <ul>
      <PaymentCard
        payment={p}
        canConfirm={canConfirm}
        canResolve={false}
        busy={false}
        onConfirm={onConfirm}
        onPick={onPick}
        onDismiss={onDismiss}
      />
    </ul>,
  );
  return { onConfirm, onPick, onDismiss };
}

describe('PaymentCard', () => {
  it('offers a one-click confirm for the best match and shows why', async () => {
    const { onConfirm } = renderCard(payment());
    expect(screen.getByText('High confidence')).toBeInTheDocument();
    expect(screen.getByText(/Reference D-0012 names this order/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm to D-0012' }));
    expect(onConfirm).toHaveBeenCalledWith(12, { acknowledgeDuplicate: false });
  });

  it('labels a partial payment so nobody mistakes it for the full amount', () => {
    const c = candidate({ relation: 'partial', balanceKes: 3000 });
    renderCard(payment({ match: { kind: 'partial', candidates: [c], best: c } }));
    expect(
      screen.getByRole('button', { name: /Confirm part-payment to D-0012/ }),
    ).toBeInTheDocument();
  });

  it('states the excess for an overpayment', () => {
    const c = candidate({ relation: 'overpay', balanceKes: 1300 });
    renderCard(payment({ match: { kind: 'overpay', candidates: [c], best: c } }));
    expect(screen.getByRole('button', { name: /excess KES 200/ })).toBeInTheDocument();
  });

  it('blocks a possible duplicate until the person ticks the box', async () => {
    const { onConfirm } = renderCard(payment({ duplicateOfId: 4, duplicateOfCode: 'ABC1234567' }));
    expect(screen.getByText('Possible double payment')).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: 'Confirm to D-0012' });
    expect(btn).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox'));
    expect(btn).toBeEnabled();
    await userEvent.click(btn);
    expect(onConfirm).toHaveBeenCalledWith(12, { acknowledgeDuplicate: true });
  });

  it('has no one-click button when the match is ambiguous until a candidate is chosen', async () => {
    const a = candidate();
    const b = candidate({ orderId: 13, number: 'D-0013' });
    const { onConfirm } = renderCard(
      payment({ match: { kind: 'ambiguous', candidates: [a, b], best: null } }),
    );
    expect(screen.queryByRole('button', { name: /^Confirm/ })).toBeNull();
    await userEvent.click(screen.getByRole('radio', { name: /D-0013/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm to D-0013' }));
    expect(onConfirm).toHaveBeenCalledWith(13, { acknowledgeDuplicate: false });
  });

  it('lets an unmatched payment be matched by hand', async () => {
    const { onPick } = renderCard(
      payment({ match: { kind: 'unmatched', candidates: [], best: null } }),
    );
    expect(screen.getByText('No matching order')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Match to an order' }));
    expect(onPick).toHaveBeenCalled();
  });

  it('shows no confirm controls to a role that cannot confirm', () => {
    renderCard(payment(), false);
    expect(screen.queryByRole('button', { name: /Confirm/ })).toBeNull();
  });
});

describe('charts', () => {
  const days = Array.from({ length: 14 }, (_, i) => ({
    day: `2026-03-${String(i + 1).padStart(2, '0')}`,
    salesKes: (i + 1) * 1000,
    orders: i + 1,
  }));

  it('describes the whole series for screen readers and gives every bar a label', () => {
    render(<SalesChart data={days} today="2026-03-14" />);
    const chart = screen.getByRole('img', { name: /last 14 days, KES 105,000 in total/ });
    expect(chart).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(14);
    expect(
      screen.getByRole('listitem', { name: /Sat 14 Mar: KES 14,000 from 14 orders/ }),
    ).toBeInTheDocument();
  });

  it('reveals a value tooltip on focus', () => {
    render(<SalesChart data={days} today="2026-03-14" />);
    fireEvent.focus(screen.getByRole('listitem', { name: /Sat 14 Mar/ }));
    expect(screen.getAllByText('KES 14,000').length).toBeGreaterThan(0);
  });

  it('names the busiest hour on the heat strip', () => {
    const data = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      orders: hour === 18 ? 22 : hour === 9 ? 5 : 0,
    }));
    render(<HeatStrip data={data} label="Orders by hour" />);
    expect(screen.getByText('Busiest hour: 6pm (22 orders)')).toBeInTheDocument();
    expect(screen.getByLabelText('6pm: 22 orders')).toHaveClass('l4');
  });

  it('copes with a day with no sales at all', () => {
    render(
      <SalesChart data={days.map((d) => ({ ...d, salesKes: 0, orders: 0 }))} today="2026-03-14" />,
    );
    expect(screen.getByRole('img')).toBeInTheDocument();
  });
});

describe('Dialog and badges', () => {
  it('renders nothing when closed and closes on the close button', async () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Dialog open={false} onClose={onClose} title="Hello">
        body
      </Dialog>,
    );
    expect(screen.queryByText('body')).toBeNull();
    rerender(
      <Dialog open onClose={onClose} title="Hello">
        body
      </Dialog>,
    );
    expect(screen.getByText('body')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close', hidden: true }));
    expect(onClose).toHaveBeenCalled();
  });

  it('submits through the form when onSubmit is given', async () => {
    const onSubmit = vi.fn();
    render(
      <Dialog
        open
        onClose={() => undefined}
        title="Form"
        onSubmit={onSubmit}
        footer={<button>Save</button>}
      >
        <input aria-label="x" />
      </Dialog>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save', hidden: true }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('shows a readable label for each order status', () => {
    render(<StatusBadge status="out_for_delivery" />);
    expect(screen.getByText('Out for delivery')).toBeInTheDocument();
  });
});
