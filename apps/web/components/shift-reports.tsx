// SHF-13, SHF-15, SHF-17: the presentational parts of the shift reports, the card terminals' totals and the
// correction of a closed shift.
import Image from 'next/image';
import { useState, type FormEvent, type ReactNode } from 'react';
import type {
  CardCheckItem,
  PriceCorrectedSale,
  ShiftCorrectionInput,
  ShiftDay,
  ShiftReport,
  ShiftVersion,
} from '@dip-ledger/contracts';
import { formatNaira, formatQuantity, parseNaira } from '@dip-ledger/domain';
import { naira } from '../lib/setup';
import { formatLagos } from '../lib/time';
import { varianceText } from './shifts';

/** Kobo from what was typed for a terminal; throws a message for the person when it is not an amount. */
export function terminalKobo(text: string): string {
  return typedKobo(text, 'the terminal’s total');
}
function typedKobo(text: string, what: string): string {
  const kobo = parseNaira(text);
  if (kobo === null || kobo < 0n)
    throw new Error(`Type ${what} in naira, with at most 2 decimal places.`);
  return kobo.toString();
}

/** BR-SHF-09 in words: above zero, the terminal took more than the sales say. */
export function cardText(card: CardCheckItem): string {
  if (card.differenceKobo === null)
    return card.basis === 'day'
      ? 'Checked in the day’s terminal totals'
      : 'No terminal total entered';
  const difference = BigInt(card.differenceKobo);
  if (difference === 0n) return 'No difference';
  return difference > 0n
    ? `Terminals ₦${formatNaira(difference)} above the card sales`
    : `Terminals ₦${formatNaira(-difference)} below the card sales`;
}

/** BR-SHF-09 (ADR 0007 item 9): every card difference says which terminal totals it used. */
export function basisText(basis: 'shift' | 'day'): string {
  return basis === 'shift'
    ? 'From this shift’s own terminal totals'
    : 'From the day’s terminal totals';
}

type OnEnter = (shiftId: string | null, label: string, total: string) => Promise<boolean>;
/** SHF-17: what an owner may do with a closed shift, or with one they have reopened. */
export interface Corrections {
  onReopen: (shiftId: string, reason: string) => Promise<boolean>;
  onCorrect: (shiftId: string, typed: TypedCorrection) => Promise<boolean>;
}
/** A correction as typed: meters as read, amounts in naira. */
export interface TypedCorrection {
  nozzles: { nozzleId: string; openingMeter: string; closingMeter: string }[];
  card: string;
  transfer: string;
  cash: string;
}

/** Throws a message for the person when an amount is not one. The server checks the meters. */
export function correctionInput(typed: TypedCorrection): ShiftCorrectionInput {
  return {
    nozzles: typed.nozzles,
    cardKobo: typedKobo(typed.card, 'the card total'),
    transferKobo: typedKobo(typed.transfer, 'the transfer total'),
    declaredCashKobo: typedKobo(typed.cash, 'the cash'),
  };
}

/**
 * NFR-16, SHF-15: on paper the report is the tenant's. The header is their business and station, and Dip
 * Ledger appears only as a small "Powered by" mark. Shown in print only, at the top of every printed page.
 */
export function PrintHeader({
  businessName,
  stationName,
  tradingDay,
}: {
  businessName: string;
  stationName: string;
  tradingDay: string;
}) {
  return (
    <div className="print-header">
      <div>
        <div className="print-business">{businessName}</div>
        <div>
          {stationName} · Trading day {tradingDay}
        </div>
      </div>
      <div className="powered-by">
        <Image src="/brand/dipledger-gauge-mono.svg" alt="" width={12} height={12} unoptimized />
        Powered by Dip Ledger
      </div>
    </div>
  );
}

/** The day as a whole: what is still open, and the terminals that served every shift. */
export function DayReport({
  day,
  onEnter,
  corrections,
  printHeader,
}: {
  day: ShiftDay;
  onEnter: OnEnter;
  corrections: Corrections;
  /** NFR-16: the tenant's header, repeated on each printed page. */
  printHeader?: ReactNode;
}) {
  return (
    <>
      {printHeader}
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
          corrections={day.mayReopen || day.mayCorrect ? corrections : undefined}
          mayReopen={day.mayReopen}
          printHeader={printHeader}
        />
      ))}
    </>
  );
}

const STATUS_TEXT = {
  closed: 'Closed.',
  pending_approval: 'Waiting for approval.',
  reopened: 'Reopened, waiting for its correction.',
} as const;

function Report({
  shift,
  onEnter,
  corrections,
  mayReopen,
  printHeader,
}: {
  shift: ShiftReport;
  printHeader?: ReactNode;
  onEnter?: (label: string, total: string) => Promise<boolean>;
  corrections?: Corrections;
  /** SHF-17: only the owner opens a shift again; a manager of the station may then correct it. */
  mayReopen: boolean;
}) {
  const name = shift.attendantName ?? 'this shift';
  return (
    <section className="panel report" id={`shift-${shift.shiftId}`}>
      {printHeader}
      <h2>{shift.attendantName ?? 'Unknown'}</h2>
      <p className="muted">
        {formatLagos(shift.openedAt)} to {formatLagos(shift.closedAt)}. {STATUS_TEXT[shift.status]}
        {shift.version > 1 ? ` Corrected: this is version ${shift.version}.` : ''}
      </p>
      {shift.reopened ? (
        <p>
          <strong>These figures are being corrected.</strong> <ReopenedText version={shift} />
        </p>
      ) : null}
      <Figures version={shift} uncharged={shift.status === 'closed'} />
      {shift.priceCorrected.length > 0 ? <PriceCorrected sales={shift.priceCorrected} /> : null}
      <h3>Card terminals</h3>
      <CardCheck card={shift.card} salesLabel="Card sales of this shift" />
      {onEnter ? <TerminalForm name={name} onEnter={onEnter} /> : null}
      <h3>Counts and approvals</h3>
      <Counts version={shift} waiting={shift.status === 'pending_approval'} />
      {corrections && mayReopen && shift.status === 'closed' ? (
        <ReopenForm
          name={name}
          onReopen={(reason) => corrections.onReopen(shift.shiftId, reason)}
        />
      ) : null}
      {corrections && shift.status === 'reopened' ? (
        <CorrectionForm
          shift={shift}
          onCorrect={(typed) => corrections.onCorrect(shift.shiftId, typed)}
        />
      ) : null}
      {shift.earlier.length > 0 ? (
        <>
          <h3>Earlier versions</h3>
          {[...shift.earlier].reverse().map((version) => (
            <details key={version.version}>
              <summary>
                Version {version.version}. <ReopenedText version={version} />
              </summary>
              <Figures version={version} uncharged={false} />
              <Counts version={version} waiting={false} />
            </details>
          ))}
        </>
      ) : null}
    </section>
  );
}

function ReopenedText({ version: { reopened } }: { version: ShiftVersion }) {
  return reopened ? (
    <>
      Reopened by {reopened.byName ?? 'Unknown'}, {formatLagos(reopened.at)}: {reopened.reason}
    </>
  ) : null;
}

/** The meters and the money of one version of a closing. */
/**
 * SHF-03 (ADR 0007 item 4): sales the device made at an out-of-date price, kept as charged and valued
 * at the price in force then. The expected value above still comes from the meters (BR-SHF-05).
 */
function PriceCorrected({ sales }: { sales: PriceCorrectedSale[] }) {
  return (
    <>
      <h3>Price corrected ({sales.length})</h3>
      <p className="muted">
        Sold at another price than the one in force then. Each is kept as charged and valued at the
        price in force.
      </p>
      <table>
        <thead>
          <tr>
            <th>Nozzle</th>
            <th>Sold at</th>
            <th className="num">Quantity</th>
            <th className="num">Charged price</th>
            <th className="num">Price in force</th>
            <th className="num">Charged</th>
            <th className="num">Value at price in force</th>
          </tr>
        </thead>
        <tbody>
          {sales.map((sale) => (
            <tr key={sale.saleId}>
              <td>{sale.label}</td>
              <td>{formatLagos(sale.soldAt)}</td>
              <td className="num">{formatQuantity(BigInt(sale.quantityMilli))}</td>
              <td className="num">{naira(sale.chargedPriceKobo)}</td>
              <td className="num">{naira(sale.priceInForceKobo)}</td>
              <td className="num">{naira(sale.chargedKobo)}</td>
              <td className="num">{naira(sale.valueKobo)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function Figures({ version, uncharged }: { version: ShiftVersion; uncharged: boolean }) {
  const last = version.declarations.at(-1);
  return (
    <>
      <table>
        <thead>
          <tr>
            <th>Nozzle</th>
            <th className="num">Opening</th>
            <th className="num">Closing</th>
            <th className="num">Pump tests</th>
            <th className="num">Sold</th>
            <th className="num">Price</th>
            <th className="num">Value</th>
          </tr>
        </thead>
        <tbody>
          {version.nozzles.map((nozzle) => {
            const unit = nozzle.unit === 'litre' ? 'l' : nozzle.unit;
            const amount = (milli: string) => `${formatQuantity(BigInt(milli))} ${unit}`;
            return (
              <tr key={nozzle.nozzleId}>
                <td>
                  {nozzle.label}
                  <div className="muted">{nozzle.productName}</div>
                </td>
                <td className="num">{nozzle.openingMeter}</td>
                <td className="num">{nozzle.closingMeter}</td>
                <td className="num">{amount(nozzle.testedMilli)}</td>
                <td className="num">{amount(nozzle.soldMilli)}</td>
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
                <td className="num">{naira(nozzle.valueKobo)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {version.latePriceReading ? (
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
                <td className="num">{naira(kobo)}</td>
              </tr>
            ))}
            <tr>
              <th>Cash difference</th>
              <td>
                <strong>{varianceText(last.varianceKobo)}</strong>
                {/* BR-SHF-13: until payroll (Phase 2) a shortage is recorded and charged to nobody. */}
                {uncharged && BigInt(last.varianceKobo) < 0n ? (
                  <div>Attendant shortage, uncharged</div>
                ) : null}
              </td>
            </tr>
          </tbody>
        </table>
      ) : null}
    </>
  );
}

function Counts({ version, waiting }: { version: ShiftVersion; waiting: boolean }) {
  return (
    <ul>
      {version.declarations.map((count) => (
        <li key={count.id}>
          {formatLagos(count.declaredAt)}: {naira(count.declaredCashKobo)} declared by{' '}
          {count.declaredByName ?? 'Unknown'}. {varianceText(count.varianceKobo)}.{' '}
          {count.decision
            ? `${count.decision.decision === 'approve' ? 'Approved' : 'Sent back'} by ${
                count.decision.decidedByName ?? 'Unknown'
              }, ${formatLagos(count.decision.decidedAt)}: ${count.decision.comment}`
            : waiting
              ? 'Waiting for approval.'
              : 'Within the limit, no approval needed.'}
        </li>
      ))}
    </ul>
  );
}

function ReopenForm({
  name,
  onReopen,
}: {
  name: string;
  onReopen: (reason: string) => Promise<boolean>;
}) {
  const [reason, setReason] = useState('');
  return (
    <form
      className="row"
      onSubmit={(event) => {
        event.preventDefault();
        void onReopen(reason.trim());
      }}
    >
      <input
        aria-label={`Why reopen the shift of ${name}`}
        placeholder="What is wrong in this shift"
        required
        maxLength={300}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      <button type="submit">Reopen to correct</button>
      <span className="muted">This version stays in the history.</span>
    </form>
  );
}

/** SHF-17: starts from the version that was wrong, so only what was wrong is typed again. */
function CorrectionForm({
  shift,
  onCorrect,
}: {
  shift: ShiftReport;
  onCorrect: (typed: TypedCorrection) => Promise<boolean>;
}) {
  const last = shift.declarations.at(-1);
  const typedNaira = (kobo: string | undefined) => formatNaira(BigInt(kobo ?? '0'));
  const [typed, setTyped] = useState<TypedCorrection>({
    nozzles: shift.nozzles.map(({ nozzleId, openingMeter, closingMeter }) => ({
      nozzleId,
      openingMeter,
      closingMeter,
    })),
    card: typedNaira(last?.cardKobo),
    transfer: typedNaira(last?.transferKobo),
    cash: typedNaira(last?.declaredCashKobo),
  });
  const setMeter = (nozzleId: string, key: 'openingMeter' | 'closingMeter', value: string) =>
    setTyped({
      ...typed,
      nozzles: typed.nozzles.map((each) =>
        each.nozzleId === nozzleId ? { ...each, [key]: value } : each,
      ),
    });
  const input = (label: string, value: string, set: (value: string) => void) => (
    <label key={label}>
      {label}
      <input
        required
        inputMode="decimal"
        value={value}
        onChange={(event) => set(event.target.value)}
      />
    </label>
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void onCorrect(typed);
      }}
    >
      <h3>Correct this shift</h3>
      {typed.nozzles.map((each, index) => (
        <div className="filters" key={each.nozzleId}>
          {input(`${shift.nozzles[index]!.label}, opening meter`, each.openingMeter, (value) =>
            setMeter(each.nozzleId, 'openingMeter', value),
          )}
          {input(`${shift.nozzles[index]!.label}, closing meter`, each.closingMeter, (value) =>
            setMeter(each.nozzleId, 'closingMeter', value),
          )}
        </div>
      ))}
      <div className="filters">
        {input('Card (₦)', typed.card, (card) => setTyped({ ...typed, card }))}
        {input('Transfer (₦)', typed.transfer, (transfer) => setTyped({ ...typed, transfer }))}
        {input('Cash counted (₦)', typed.cash, (cash) => setTyped({ ...typed, cash }))}
      </div>
      <button type="submit">Save the correction</button>{' '}
      <span className="muted">
        The shift closes again, or waits for approval when the cash difference is above the limit.
      </span>
    </form>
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
            <td className="num">{naira(terminal.totalKobo)}</td>
          </tr>
        ))}
        <tr>
          <th>{salesLabel}</th>
          <td className="num">{naira(card.cardSalesKobo)}</td>
        </tr>
        <tr>
          <th>Card difference</th>
          <td className={card.alert ? 'error' : undefined}>
            <strong>{cardText(card)}</strong>
            {card.basis && card.differenceKobo !== null ? <div>{basisText(card.basis)}</div> : null}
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
