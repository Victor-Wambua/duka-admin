import { useState } from 'react';
import type { CandidateDto, PaymentDto } from '@shared/dto.js';
import { displayPhone, formatDateTime, formatKes } from '../lib/format';
import { Icon } from './Icon';

const KIND_LABEL: Record<string, string> = {
  exact: 'Exact amount',
  partial: 'Partial payment',
  overpay: 'Overpayment',
  ambiguous: 'Could be several orders',
  unmatched: 'No matching order',
};
const KIND_BADGE: Record<string, string> = {
  exact: 'paid',
  partial: 'packed',
  overpay: 'violet',
  ambiguous: 'warn',
  unmatched: 'cancelled',
};
const CONF_LABEL = {
  high: 'High confidence',
  medium: 'Medium confidence',
  low: 'Low confidence',
} as const;

interface Props {
  payment: PaymentDto;
  canConfirm: boolean;
  canResolve: boolean;
  busy: boolean;
  onConfirm: (orderId: number, opts: { acknowledgeDuplicate: boolean }) => void;
  onPick: () => void;
  onDismiss: () => void;
}

/** One incoming payment and what the system thinks it belongs to. Nothing is applied until a person clicks. */
export function PaymentCard({
  payment: p,
  canConfirm,
  canResolve,
  busy,
  onConfirm,
  onPick,
  onDismiss,
}: Props) {
  const m = p.match;
  const [choice, setChoice] = useState<number | null>(m?.best?.orderId ?? null);
  const [ack, setAck] = useState(false);
  const flagged = p.duplicateOfId !== null;
  const selected = m?.candidates.find((c) => c.orderId === choice) ?? null;
  const needsAck = flagged && !ack;

  return (
    <li className="pcard">
      <div className="pcard-main">
        <div>
          <div className="pcard-amount">{formatKes(p.amountKes)}</div>
          <div className="muted">{formatDateTime(p.receivedAt)}</div>
        </div>
        <div className="pcard-who">
          <strong>{p.payerName ?? 'Unknown sender'}</strong>
          <span className="muted">{p.payerPhone ? displayPhone(p.payerPhone) : 'no phone'}</span>
          <span className="mono muted">{p.txCode}</span>
          {p.accountRef ? (
            <span className="muted">
              Ref <span className="mono">{p.accountRef}</span>
            </span>
          ) : (
            <span className="muted">No reference</span>
          )}
        </div>
        <div className="pcard-badges">
          {m ? <span className={`badge ${KIND_BADGE[m.kind]}`}>{KIND_LABEL[m.kind]}</span> : null}
          {m?.best ? (
            <span className={`badge ${m.best.confidence}`}>{CONF_LABEL[m.best.confidence]}</span>
          ) : null}
          {flagged ? <span className="badge bad">Possible double payment</span> : null}
          {p.alreadyPaidOrderNumber ? (
            <span className="badge bad">{p.alreadyPaidOrderNumber} is already paid</span>
          ) : null}
        </div>
      </div>

      {flagged ? (
        <div className="notice pcard-warn">
          <Icon name="alert" size={16} /> Same sender and amount as{' '}
          <span className="mono">{p.duplicateOfCode}</span> a few minutes apart. One of them may be
          a duplicate, so check with the customer before confirming.
        </div>
      ) : null}

      {m && m.candidates.length > 0 ? (
        <fieldset className="cands">
          <legend className="sr-only">Possible orders for this payment</legend>
          {m.candidates.map((c) => (
            <Candidate
              key={c.orderId}
              c={c}
              checked={choice === c.orderId}
              onSelect={() => setChoice(c.orderId)}
              amount={p.unallocatedKes}
              paymentId={p.id}
            />
          ))}
        </fieldset>
      ) : null}

      <div className="pcard-actions">
        {canConfirm ? (
          <>
            {selected ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || needsAck}
                onClick={() => onConfirm(selected.orderId, { acknowledgeDuplicate: ack })}
              >
                <Icon name="check" size={16} />
                {selected.relation === 'partial'
                  ? `Confirm part-payment to ${selected.number}`
                  : selected.relation === 'overpay'
                    ? `Confirm to ${selected.number} (excess ${formatKes(p.amountKes - selected.balanceKes)})`
                    : `Confirm to ${selected.number}`}
              </button>
            ) : null}
            <button type="button" className="btn" onClick={onPick} disabled={busy}>
              {selected ? 'Pick a different order' : 'Match to an order'}
            </button>
          </>
        ) : null}
        {canResolve ? (
          <button type="button" className="btn btn-ghost" onClick={onDismiss} disabled={busy}>
            Dismiss
          </button>
        ) : null}
        {flagged && canConfirm ? (
          <label className="ack">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I
            checked: this is a separate payment
          </label>
        ) : null}
      </div>
    </li>
  );
}

function Candidate({
  c,
  checked,
  onSelect,
  amount,
  paymentId,
}: {
  c: CandidateDto;
  checked: boolean;
  onSelect: () => void;
  amount: number;
  paymentId: number;
}) {
  return (
    <label className={`cand ${checked ? 'on' : ''}`}>
      <input type="radio" name={`cand-${paymentId}`} checked={checked} onChange={onSelect} />
      <span className="cand-body">
        <span className="cand-top">
          <strong>{c.number}</strong>
          <span>{c.customerName}</span>
          <span className="muted">
            balance {formatKes(c.balanceKes)}
            {amount !== c.balanceKes ? ` · pays ${formatKes(amount)}` : ''}
          </span>
        </span>
        <span className="muted cand-why">{c.reasons.join(' · ')}</span>
      </span>
      <span className="cand-score" title="Heuristic score out of 100">
        {c.score}
      </span>
    </label>
  );
}
