// SHF-13, SHF-15: the presentational parts of the shift reports and the card terminals' totals.
import { useState, type FormEvent } from 'react';
import type { CardCheckItem, ShiftDay, ShiftReport } from '@dip-ledger/contracts';
import { formatNaira, formatQuantity, parseNaira } from '@dip-ledger/domain';
import { naira } from '../lib/setup';
import { formatLagos } from '../lib/time';
import { varianceText } from './shifts';

/** Kobo from what was typed for a terminal; throws a message for the person when it is not an amount. */
export function terminalKobo(text: string): string {
  const kobo = parseNaira(text);
  if (kobo === null || kobo < 0n)
    throw new Error('Type the terminal’s total in naira, with at most 2 decimal places.');
  return kobo.toString();
}

/** BR-SHF-09 in words: above zero, the terminal took more than the sales say. */
export function cardText(card: CardCheckItem): string {
  if (card.differenceKobo === null) return 'No terminal total entered';
  const difference = BigInt(card.differenceKobo);
  if (difference === 0n) return 'No difference';
  return difference > 0n
    ? `Terminals ₦${formatNaira(difference)} above the card sales`
    : `Terminals ₦${formatNaira(-difference)} below the card sales`;
}

type OnEnter = (shiftId: string | null, label: string, total: string) => Promise<boolean>;

/** The day as a whole: what is still open, and the terminals that served every shift. */
export function DayReport({ day, onEnter }: { day: ShiftDay; onEnter: OnEnter }) {
  return (
    <>
      {day.openShifts > 0 ? (
        <p>
          <strong>
            {day.openShifts === 1
              ? '1 shift of this day is still open'
              : `${day.openShifts} shifts of this day are still open`}
          </strong>{' '}
          and not in these figures.
        </p>
      ) : null}
      <section className="panel">
        <h2>Card terminals of the whole station</h2>
        <CardCheck card={day.card} salesLabel="Card sales of the closed shifts" />
        {day.shifts.some((shift) => shift.card.terminals.length > 0) ? (
          <p className="muted">
            Shifts with a terminal of their own are checked in their own report and left out here.
          </p>
        ) : null}
        {day.mayEnter ? (
          <TerminalForm
            name="the whole station"
            onEnter={(label, total) => onEnter(null, label, total)}
          />
        ) : null}
      </section>
      {day.shifts.length === 0 ? <p>No shift of this day has closed.</p> : null}
      {day.shifts.map((shift) => (
        <Report
          key={shift.shiftId}
          shift={shift}
          onEnter={
            day.mayEnter ? (label, total) => onEnter(shift.shiftId, label, total) : undefined
          }
        />
      ))}
    </>
  );
}

function Report({
  shift,
  onEnter,
}: {
  shift: ShiftReport;
  onEnter?: (label: string, total: string) => Promise<boolean>;
}) {
  const last = shift.declarations.at(-1);
  const short = last ? BigInt(last.varianceKobo) < 0n : false;
  return (
    <section className="panel report">
      <h2>{shift.attendantName ?? 'Unknown'}</h2>
      <p className="muted">
        {formatLagos(shift.openedAt)} to {formatLagos(shift.closedAt)}.{' '}
        {shift.status === 'closed' ? 'Closed.' : 'Waiting for approval.'}
      </p>
      <table>
        <thead>
          <tr>
            <th>Nozzle</th>
            <th>Opening</th>
            <th>Closing</th>
            <th>Pump tests</th>
            <th>Sold</th>
            <th>Price</th>
            <th>Value</th>
          </tr>
        </thead>
        <tbody>
          {shift.nozzles.map((nozzle) => {
            const unit = nozzle.unit === 'litre' ? 'l' : nozzle.unit;
            const amount = (milli: string) => `${formatQuantity(BigInt(milli))} ${unit}`;
            return (
              <tr key={nozzle.label}>
                <td>
                  {nozzle.label}
                  <div className="muted">{nozzle.productName}</div>
                </td>
                <td>{nozzle.openingMeter}</td>
                <td>{nozzle.closingMeter}</td>
                <td>{amount(nozzle.testedMilli)}</td>
                <td>{amount(nozzle.soldMilli)}</td>
                <td>
                  {nozzle.prices.length === 1
                    ? naira(nozzle.prices[0]!.priceKobo)
                    : nozzle.prices.map((part, index) => (
                        <div key={index}>
                          {amount(part.soldMilli)} at {naira(part.priceKobo)}
                          {part.estimated ? ' (estimate)' : ''}
                        </div>
                      ))}
                </td>
                <td>{naira(nozzle.valueKobo)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {shift.latePriceReading ? (
        <p>
          <strong>Late price-change reading.</strong> A meter was entered more than 30 minutes after
          the price changed, so the sales at each price are an estimate.
        </p>
      ) : null}
      {last ? (
        <table>
          <tbody>
            {(
              [
                ['Sales by the meters', last.expectedSalesKobo],
                ['Card', last.cardKobo],
                ['Transfer', last.transferKobo],
                ['Expected cash', last.expectedCashKobo],
                ['Declared cash', last.declaredCashKobo],
              ] as const
            ).map(([label, kobo]) => (
              <tr key={label}>
                <th>{label}</th>
                <td>{naira(kobo)}</td>
              </tr>
            ))}
            <tr>
              <th>Cash difference</th>
              <td>
                <strong>{varianceText(last.varianceKobo)}</strong>
                {/* BR-SHF-13: until payroll (Phase 2) a shortage is recorded and charged to nobody. */}
                {short && shift.status === 'closed' ? (
                  <div>Attendant shortage, uncharged</div>
                ) : null}
              </td>
            </tr>
          </tbody>
        </table>
      ) : null}
      <h3>Card terminals</h3>
      <CardCheck card={shift.card} salesLabel="Card sales of this shift" />
      {onEnter ? (
        <TerminalForm name={shift.attendantName ?? 'this shift'} onEnter={onEnter} />
      ) : null}
      <h3>Counts and approvals</h3>
      <ul>
        {shift.declarations.map((count) => (
          <li key={count.id}>
            {formatLagos(count.declaredAt)}: {naira(count.declaredCashKobo)} declared by{' '}
            {count.declaredByName ?? 'Unknown'}. {varianceText(count.varianceKobo)}.{' '}
            {count.decision
              ? `${count.decision.decision === 'approve' ? 'Approved' : 'Sent back'} by ${
                  count.decision.decidedByName ?? 'Unknown'
                }, ${formatLagos(count.decision.decidedAt)}: ${count.decision.comment}`
              : shift.status === 'closed'
                ? 'Within the limit, no approval needed.'
                : 'Waiting for approval.'}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** BR-SHF-09: shown apart from the cash difference. */
function CardCheck({ card, salesLabel }: { card: CardCheckItem; salesLabel: string }) {
  return (
    <table>
      <tbody>
        {card.terminals.map((terminal) => (
          <tr key={terminal.label}>
            <th>{terminal.label}</th>
            <td>{naira(terminal.totalKobo)}</td>
          </tr>
        ))}
        <tr>
          <th>{salesLabel}</th>
          <td>{naira(card.cardSalesKobo)}</td>
        </tr>
        <tr>
          <th>Card difference</th>
          <td className={card.alert ? 'error' : undefined}>
            <strong>{cardText(card)}</strong>
            {card.alert ? <div>Check the terminal’s slips against the sales.</div> : null}
          </td>
        </tr>
      </tbody>
    </table>
  );
}

/** SHF-13: entering a terminal again replaces its total. */
function TerminalForm({
  name,
  onEnter,
}: {
  name: string;
  onEnter: (label: string, total: string) => Promise<boolean>;
}) {
  const [label, setLabel] = useState('');
  const [total, setTotal] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!(await onEnter(label.trim(), total))) return;
    setLabel('');
    setTotal('');
  };
  return (
    <form onSubmit={(event) => void submit(event)} className="row">
      <input
        aria-label={`Terminal of ${name}`}
        placeholder="Terminal, such as POS 1"
        required
        maxLength={40}
        value={label}
        onChange={(event) => setLabel(event.target.value)}
      />
      <input
        aria-label={`Terminal’s total for ${name} (₦)`}
        placeholder="End-of-day total (₦)"
        required
        inputMode="decimal"
        value={total}
        onChange={(event) => setTotal(event.target.value)}
      />
      <button type="submit">Save total</button>
      <span className="muted">To correct a total, enter the same terminal again.</span>
    </form>
  );
}
