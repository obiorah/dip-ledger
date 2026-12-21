// SHF-10 to SHF-12: the presentational parts of the variance approvals.
import { useState, type FormEvent } from 'react';
import type { ShiftApproval, VarianceDecisionInput } from '@dip-ledger/contracts';
import { formatNaira, formatQuantity, parseNaira } from '@dip-ledger/domain';
import { naira } from '../lib/setup';
import { formatLagos } from '../lib/time';

/** NFR-16: the status colour that goes with the words of `varianceText`. */
export function varianceTone(varianceKobo: string): 'short' | 'over' | 'balanced' {
  const variance = BigInt(varianceKobo);
  return variance === 0n ? 'balanced' : variance < 0n ? 'short' : 'over';
}

/** BR-SHF-07 in words: below zero is a shortage. */
export function varianceText(varianceKobo: string): string {
  const variance = BigInt(varianceKobo);
  if (variance === 0n) return 'No difference';
  return variance < 0n
    ? `Short by ₦${formatNaira(-variance)}`
    : `Over by ₦${formatNaira(variance)}`;
}

const WAITING: Record<Exclude<ShiftApproval['waitingFor'], 'decision'>, string> = {
  owner: 'Above the manager’s limit: an owner must decide it.',
  someone_else:
    'You sold or counted this shift. Waiting for another manager or the owner to approve.',
  recount: 'Sent back: waiting for a recount on the station app.',
};

export function ApprovalList({
  approvals,
  onDecide,
}: {
  approvals: readonly ShiftApproval[];
  onDecide: (
    declarationId: string,
    decision: VarianceDecisionInput['decision'],
    comment: string,
  ) => void;
}) {
  if (approvals.length === 0) return <p>No shift is waiting for approval.</p>;
  return approvals.map((shift) => {
    const last = shift.declarations.at(-1);
    return (
      <section key={shift.shiftId} className="panel">
        <h3>
          {shift.attendantName ?? 'Unknown'}, {shift.stationName}
        </h3>
        <p className="muted">
          {formatLagos(shift.openedAt)} to {formatLagos(shift.closedAt)}
        </p>
        <table>
          <thead>
            <tr>
              <th>Counted</th>
              <th className="num">Sales by the meters</th>
              <th className="num">Card</th>
              <th className="num">Transfer</th>
              <th className="num">Expected cash</th>
              <th className="num">Declared cash</th>
              <th>Difference</th>
              <th>Decision</th>
            </tr>
          </thead>
          <tbody>
            {shift.declarations.map((count) => (
              <tr key={count.id}>
                <td>
                  {formatLagos(count.declaredAt)}
                  <div className="muted">by {count.declaredByName ?? 'Unknown'}</div>
                </td>
                <td className="num">{naira(count.expectedSalesKobo)}</td>
                <td className="num">{naira(count.cardKobo)}</td>
                <td className="num">{naira(count.transferKobo)}</td>
                <td className="num">{naira(count.expectedCashKobo)}</td>
                <td className="num">{naira(count.declaredCashKobo)}</td>
                <td>
                  <strong className={`status ${varianceTone(count.varianceKobo)}`}>
                    {varianceText(count.varianceKobo)}
                  </strong>
                </td>
                <td>
                  {count.decision ? (
                    <>
                      {count.decision.decision === 'reject' ? 'Sent back' : 'Approved'}:{' '}
                      {count.decision.comment}
                      <div className="muted">
                        by {count.decision.decidedByName ?? 'Unknown'},{' '}
                        {formatLagos(count.decision.decidedAt)}
                      </div>
                    </>
                  ) : (
                    'Waiting'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shift.latePriceReading ? (
          <p>
            <strong>Late price-change reading.</strong> A meter was entered more than 30 minutes
            after the price changed, so the sales at each price are an estimate.
          </p>
        ) : null}
        {shift.testedMilli !== '0' ? (
          <p>Pump tests, left out of the sales: {formatQuantity(BigInt(shift.testedMilli))} l</p>
        ) : null}
        {shift.canDecide && last ? (
          <VarianceForm
            key={last.id}
            name={shift.attendantName ?? 'Unknown'}
            onDecide={(decision, comment) => onDecide(last.id, decision, comment)}
          />
        ) : shift.waitingFor !== 'decision' ? (
          <p>{WAITING[shift.waitingFor]}</p>
        ) : null}
      </section>
    );
  });
}

/** SHF-12: approve, or send back for a recount. Both need a comment. */
function VarianceForm({
  name,
  onDecide,
}: {
  name: string;
  onDecide: (decision: VarianceDecisionInput['decision'], comment: string) => void;
}) {
  const [comment, setComment] = useState('');
  const missing = !comment.trim();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!missing) onDecide('approve', comment.trim());
  };
  return (
    <form onSubmit={submit} className="row">
      <input
        aria-label={`Comment on the shift of ${name}`}
        placeholder="Comment"
        required
        maxLength={300}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
      />
      <button type="submit" disabled={missing}>
        Approve
      </button>
      <button
        type="button"
        className="danger"
        disabled={missing}
        onClick={() => onDecide('reject', comment.trim())}
      >
        Send back for a recount
      </button>
    </form>
  );
}

export interface VarianceLimits {
  varianceTier1Kobo: string;
  varianceTier2Kobo: string;
}

/** The two limits as typed, in kobo; throws a message for the person when they are not right. */
export function limitsOf(first: string, second: string): VarianceLimits {
  const [tier1, tier2] = [parseNaira(first), parseNaira(second)];
  if (tier1 === null || tier2 === null || tier1 < 0n || tier2 < 0n)
    throw new Error('Type both limits in naira, with at most 2 decimal places.');
  if (tier1 > tier2) throw new Error('The owner limit can’t be below the manager limit.');
  return { varianceTier1Kobo: tier1.toString(), varianceTier2Kobo: tier2.toString() };
}

/** BR-SHF-08: which differences close by themselves, and which need an owner. */
export function LimitsForm({
  limits,
  onSave,
}: {
  limits: VarianceLimits;
  onSave: (first: string, second: string) => void;
}) {
  const [first, setFirst] = useState(formatNaira(BigInt(limits.varianceTier1Kobo)));
  const [second, setSecond] = useState(formatNaira(BigInt(limits.varianceTier2Kobo)));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave(first, second);
  };
  return (
    <form onSubmit={submit} className="panel stack">
      <h2>Limits</h2>
      <label>
        A shift closes by itself when the cash is off by at most (₦)
        <input
          required
          inputMode="decimal"
          value={first}
          onChange={(event) => setFirst(event.target.value)}
        />
      </label>
      <label>
        A station manager can approve a difference of at most (₦)
        <input
          required
          inputMode="decimal"
          value={second}
          onChange={(event) => setSecond(event.target.value)}
        />
      </label>
      <p className="muted">
        Only an owner can approve a larger one. Shifts that are already closed keep the limits they
        were closed with.
      </p>
      <button type="submit">Save limits</button>
    </form>
  );
}
