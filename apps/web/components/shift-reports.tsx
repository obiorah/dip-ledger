// SHF-13, SHF-15, SHF-17: the presentational parts of the shift reports, the card terminals' totals and the
// correction of a closed shift.
import Image from 'next/image';
import { Fragment, useState, type FormEvent, type ReactNode } from 'react';
import type {
  CardCheckItem,
  TerminalChangeItem,
  ShiftReportNozzle,
  PriceCorrectedSale,
  ShiftCorrectionInput,
  ShiftDay,
  ShiftReport,
  ShiftVersion,
} from '@dip-ledger/contracts';
import { Writes } from './plan-access';
import { formatMeter, formatNaira, formatVolume, parseNaira } from '@dip-ledger/domain';
import { naira, unitLabel } from '../lib/setup';
import { formatLagos } from '../lib/time';
import {
  AfterExpensesLines,
  CashExpenseList,
  LESS_EXPENSES,
  bothDifferences,
  differenceNow,
} from './cash-expenses';
import { SeePhotos } from './shift-photos';
import { SeeSales } from './shift-sales';
import { shopCashOf, shopNonCashLines, type ShopTakings } from './shop-takings';
import { varianceText } from './shifts';
import { Card, Chip, DataTable, type ChipTone, type Column } from './ui';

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

/** SHF-13: a terminal's total as typed, and the photo of its slip if one was chosen (NFR-22). */
type OnEnter = (
  shiftId: string | null,
  label: string,
  total: string,
  photo?: File | null,
  /** ADR 0038: needed when it replaces an earlier total. */
  reason?: string,
) => Promise<boolean>;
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
/** W040: the station and day a link asks for (?station=, ?day=); otherwise the first station and today. */
export function askedReport(
  search: string,
  stationIds: string[],
  today: string,
): { stationId: string; tradingDay: string } {
  const asked = new URLSearchParams(search);
  const station = asked.get('station');
  const day = asked.get('day') ?? '';
  return {
    stationId: stationIds.find((each) => each === station) ?? stationIds[0] ?? '',
    tradingDay: /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : today,
  };
}

/** W040: the address of the station and day picked, keeping the #shift-… a link opened at. */
export function reportAddress(href: string, stationId: string, tradingDay: string): string {
  const url = new URL(href);
  url.searchParams.set('station', stationId);
  url.searchParams.set('day', tradingDay);
  return url.toString();
}

export function PrintHeader({
  businessName,
  stationName,
  tradingDay,
  logoUrl,
}: {
  businessName: string;
  stationName: string;
  tradingDay: string;
  /** NFR-25: the business's logo, when it has one. */
  logoUrl: string | null;
}) {
  return (
    <div className="print-header">
      {/* A short-lived link to the tenant's own file, so next/image has nothing to add. */}
      {logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="print-logo" src={logoUrl} alt="" />
      ) : null}
      <div className="print-names">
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
  dayName,
  onEnter,
  corrections,
  printHeader,
}: {
  day: ShiftDay;
  /** "Ikeja, Wednesday 23 December 2026", under the first card's title (not printed: the header says it). */
  dayName?: string;
  onEnter: OnEnter;
  corrections: Corrections;
  /** NFR-16: the tenant's header, repeated on each printed page. */
  printHeader?: ReactNode;
}) {
  return (
    <>
      {printHeader}
      <Card
        title="Card terminals of the whole station"
        sub={dayName ? <span className="no-print">{dayName}</span> : undefined}
        className="report-day"
      >
        {day.openShifts > 0 ? (
          <p className="warn-box">
            <strong>
              {day.openShifts === 1
                ? '1 shift of this day is still open'
                : `${day.openShifts} shifts of this day are still open`}
            </strong>{' '}
            and not in these figures.
          </p>
        ) : null}
        <CardCheck
          card={day.card}
          salesLabel={
            day.withShop
              ? 'Card sales of the closed shifts and shop tills on these terminals'
              : 'Card sales of the closed shifts'
          }
        />
        {day.shifts.some((shift) => shift.card.terminals.length > 0) ? (
          <p className="muted sm">
            Shifts with a terminal of their own are checked in their own report and left out here.
          </p>
        ) : null}
        {day.mayEnter ? (
          <Writes>
            <TerminalForm
              name="the whole station"
              card={day.card}
              mayReplace={day.mayReplace}
              onEnter={(...typed) => onEnter(null, ...typed)}
            />
          </Writes>
        ) : null}
        {day.card.terminals.some((terminal) => terminal.id) ? (
          <SeePhotos shiftId={null} names={{ nozzles: [], terminals: day.card.terminals }} />
        ) : null}
        {day.shifts.length === 0 ? (
          <p className="report-none">No shift of this day has closed.</p>
        ) : null}
      </Card>
      {day.shifts.map((shift) => (
        <Report
          key={shift.shiftId}
          shift={shift}
          onEnter={day.mayEnter ? (...typed) => onEnter(shift.shiftId, ...typed) : undefined}
          mayReplace={day.mayReplace}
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
const STATUS_CHIP: Record<keyof typeof STATUS_TEXT, [ChipTone, string]> = {
  closed: ['closed', 'Closed'],
  pending_approval: ['wait', 'Waiting for approval'],
  reopened: ['back', 'Reopened'],
};

function Report({
  shift,
  onEnter,
  mayReplace,
  corrections,
  mayReopen,
  printHeader,
}: {
  shift: ShiftReport;
  mayReplace?: boolean;
  printHeader?: ReactNode;
  onEnter?: TerminalEnter;
  corrections?: Corrections;
  /** SHF-17: only the owner opens a shift again; a manager of the station may then correct it. */
  mayReopen: boolean;
}) {
  const name = shift.attendantName ?? 'this shift';
  const [tone, chip] = STATUS_CHIP[shift.status];
  return (
    <div className="report" id={`shift-${shift.shiftId}`}>
      {printHeader}
      <Card
        title={
          <>
            {shift.attendantName ?? 'Unknown'} <Chip tone={tone}>{chip}</Chip>
          </>
        }
        sub={
          <>
            {formatLagos(shift.openedAt)} to {formatLagos(shift.closedAt)}.{' '}
            {STATUS_TEXT[shift.status]}
            {shift.version > 1 ? ` Corrected: this is version ${shift.version}.` : ''}
          </>
        }
      >
        {shift.reopened ? (
          <p className="warn-box">
            <strong>These figures are being corrected.</strong> <ReopenedText version={shift} />
          </p>
        ) : null}
        <Figures version={shift} uncharged={shift.status === 'closed'} shop={shift.shop} />
        <CashExpenseList expenses={shift.expenses} />
        {shift.priceCorrected.length > 0 ? <PriceCorrected sales={shift.priceCorrected} /> : null}
        <SeeSales shiftId={shift.shiftId} />
        <SeePhotos
          shiftId={shift.shiftId}
          names={{ nozzles: shift.nozzles, terminals: shift.card.terminals }}
        />
        <h3>Card terminals</h3>
        <CardCheck card={shift.card} salesLabel="Card sales of this shift" />
        {onEnter ? (
          <Writes>
            <TerminalForm name={name} card={shift.card} mayReplace={mayReplace} onEnter={onEnter} />
          </Writes>
        ) : null}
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
              <details key={version.version} className="version">
                <summary>
                  Version {version.version}. <ReopenedText version={version} />
                </summary>
                <Figures version={version} uncharged={false} />
                <Counts version={version} waiting={false} />
              </details>
            ))}
          </>
        ) : null}
      </Card>
    </div>
  );
}

function ReopenedText({ version: { reopened } }: { version: ShiftVersion }) {
  return reopened ? (
    <>
      Reopened by {reopened.byName ?? 'Unknown'}, {formatLagos(reopened.at)}: {reopened.reason}
    </>
  ) : null;
}

/** Label on the left, figure on the right, as the Shifts panel writes its money (README section 7). */
function Line({
  label,
  children,
  sum = false,
  className,
}: {
  label: ReactNode;
  children: ReactNode;
  sum?: boolean;
  className?: string;
}) {
  return (
    <div className={sum ? 'line sum' : 'line'}>
      <span>{label}</span>
      <span className={className ? `r ${className}` : 'r'}>{children}</span>
    </div>
  );
}

const PRICE_CORRECTED: readonly Column<PriceCorrectedSale>[] = [
  { label: 'Nozzle', title: true, cell: (sale) => sale.label },
  { label: 'Sold at', cell: (sale) => formatLagos(sale.soldAt) },
  {
    label: 'Quantity',
    figure: true,
    cell: (sale) => formatVolume(BigInt(sale.quantityMilli)),
  },
  { label: 'Charged price', figure: true, cell: (sale) => naira(sale.chargedPriceKobo) },
  { label: 'Price in force', figure: true, cell: (sale) => naira(sale.priceInForceKobo) },
  { label: 'Charged', figure: true, cell: (sale) => naira(sale.chargedKobo) },
  { label: 'Value at price in force', figure: true, cell: (sale) => naira(sale.valueKobo) },
];

/**
 * SHF-03 (ADR 0007 item 4): sales the device made at an out-of-date price, kept as charged and valued
 * at the price in force then. The expected value above still comes from the meters (BR-SHF-05).
 */
function PriceCorrected({ sales }: { sales: PriceCorrectedSale[] }) {
  return (
    <>
      <h3>Price corrected ({sales.length})</h3>
      <p className="muted sm">
        Sold at another price than the one in force then. Each is kept as charged and valued at the
        price in force.
      </p>
      <DataTable
        caption="Price corrected"
        columns={PRICE_CORRECTED}
        rows={sales}
        rowKey={(sale) => sale.saleId}
        empty="No sale was price corrected."
      />
    </>
  );
}

function meterColumns(): readonly Column<ShiftReportNozzle>[] {
  const amount = (nozzle: ShiftReportNozzle, milli: string) =>
    `${formatVolume(BigInt(milli))} ${unitLabel(nozzle.unit)}`;
  return [
    {
      label: 'Nozzle',
      title: true,
      cell: (nozzle) => (
        <>
          {nozzle.label}
          <span className="muted sm block">{nozzle.productName}</span>
        </>
      ),
    },
    // README section 11: "1,412.5"; only the way it is written changes, a reading's other decimals stay.
    { label: 'Opening', figure: true, cell: (nozzle) => formatMeter(nozzle.openingMeter) },
    { label: 'Closing', figure: true, cell: (nozzle) => formatMeter(nozzle.closingMeter) },
    { label: 'Pump tests', figure: true, cell: (nozzle) => amount(nozzle, nozzle.testedMilli) },
    { label: 'Sold', figure: true, cell: (nozzle) => amount(nozzle, nozzle.soldMilli) },
    {
      label: 'Price',
      figure: true,
      cell: (nozzle) =>
        nozzle.prices.length === 1
          ? naira(nozzle.prices[0]!.priceKobo)
          : nozzle.prices.map((part, index) => (
              <span key={index} className="block">
                {amount(nozzle, part.soldMilli)} at {naira(part.priceKobo)}
                {part.estimated ? ' (estimate)' : ''}
              </span>
            )),
    },
    { label: 'Value', figure: true, cell: (nozzle) => naira(nozzle.valueKobo) },
  ];
}
const METERS = meterColumns();

/** The meters and the money of one version of a closing. */
function Figures({
  version,
  uncharged,
  shop,
}: {
  version: ShiftVersion;
  uncharged: boolean;
  shop?: ShopTakings;
}) {
  const last = version.declarations.at(-1);
  // POS-12: the shop's cash is in the expected cash, so the lines add up; its card and transfer are apart.
  const shopCash = last ? shopCashOf(last) : 0n;
  return (
    <>
      <DataTable
        caption="Meters"
        columns={METERS}
        rows={version.nozzles}
        rowKey={(nozzle) => nozzle.nozzleId}
        empty="No nozzle was read in this shift."
      />
      {version.latePriceReading ? (
        <p className="warn-box">
          <strong>Late price-change reading.</strong> A meter was entered more than 30 minutes after
          the price changed, so the sales at each price are an estimate.
        </p>
      ) : null}
      {last ? (
        <div className="lines money-lines">
          {(
            [
              ['Sales by the meters', last.expectedSalesKobo],
              ['Card', last.cardKobo],
              ['Transfer', last.transferKobo],
              ...(shopCash !== 0n ? [['Plus shop sales in cash', shopCash.toString()]] : []),
              // EXP1-03: approved expenses paid from the shift's cash.
              ...(BigInt(last.pettyCashKobo ?? '0') !== 0n
                ? [[LESS_EXPENSES, last.pettyCashKobo!]]
                : []),
              ['Expected cash', last.expectedCashKobo],
              ['Declared cash', last.declaredCashKobo],
              ...shopNonCashLines(shop),
            ] as [string, string][]
          ).map(([label, kobo]) => (
            <Line key={label} label={label} className="num">
              {naira(kobo)}
            </Line>
          ))}
          <Line label="Cash difference" sum>
            <strong>{varianceText(last.varianceKobo)}</strong>
            {/* BR-SHF-13: until payroll (Phase 2) a shortage is recorded and charged to nobody. EXP1-03:
                the shortage is the one that stands now, after any expense decided since the count. */}
            {uncharged && BigInt(differenceNow(last)) < 0n ? (
              <span className="muted sm block">Attendant shortage, uncharged</span>
            ) : null}
          </Line>
          <AfterExpensesLines after={last.afterExpenses} varianceKobo={last.varianceKobo} />
        </div>
      ) : null}
    </>
  );
}

function Counts({ version, waiting }: { version: ShiftVersion; waiting: boolean }) {
  return (
    <ul className="counts">
      {version.declarations.map((count) => (
        <li key={count.id}>
          {formatLagos(count.declaredAt)}: {naira(count.declaredCashKobo)} declared by{' '}
          {count.declaredByName ?? 'Unknown'}. {bothDifferences(count, varianceText)}.{' '}
          {count.decision
            ? `${count.decision.decision === 'approve' ? 'Approved' : 'Sent back'} by ${
                count.decision.decidedByName ?? 'Unknown'
              }, ${formatLagos(count.decision.decidedAt)}: ${count.decision.comment}`
            : waiting
              ? 'Waiting for approval.'
              : count.afterExpenses
                ? 'No approval needed. An expense decided after the count changed the difference.'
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
      className="report-form"
      onSubmit={(event) => {
        event.preventDefault();
        void onReopen(reason.trim());
      }}
    >
      <div className="form-row">
        <input
          className="field grow"
          aria-label={`Why reopen the shift of ${name}`}
          placeholder="What is wrong in this shift"
          required
          maxLength={300}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
        <button type="submit" className="btn alt">
          Reopen to correct
        </button>
      </div>
      <p className="muted sm">This version stays in the history.</p>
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
    <label key={label} className="form-field">
      <span>{label}</span>
      <input
        className="field num"
        required
        inputMode="decimal"
        value={value}
        onChange={(event) => set(event.target.value)}
      />
    </label>
  );
  return (
    <form
      className="report-form correct-form"
      onSubmit={(event) => {
        event.preventDefault();
        void onCorrect(typed);
      }}
    >
      <h3>Correct this shift</h3>
      {typed.nozzles.map((each, index) => (
        <div className="form-pair" key={each.nozzleId}>
          {input(`${shift.nozzles[index]!.label}, opening meter`, each.openingMeter, (value) =>
            setMeter(each.nozzleId, 'openingMeter', value),
          )}
          {input(`${shift.nozzles[index]!.label}, closing meter`, each.closingMeter, (value) =>
            setMeter(each.nozzleId, 'closingMeter', value),
          )}
        </div>
      ))}
      <div className="form-pair">
        {input('Card, fuel only (₦)', typed.card, (card) => setTyped({ ...typed, card }))}
        {input('Transfer, fuel only (₦)', typed.transfer, (transfer) =>
          setTyped({ ...typed, transfer }),
        )}
        {input('Cash counted (₦)', typed.cash, (cash) => setTyped({ ...typed, cash }))}
      </div>
      {/* POS-12: the shop's sales are the till's own records, so they are not typed here. */}
      {shopNonCashLines(shift.shop).length > 0 ? (
        <p className="muted sm">
          Card and transfer here are the fuel sales only. The shop’s are counted apart:{' '}
          {shopNonCashLines(shift.shop)
            .map(([label, kobo]) => `${label.toLowerCase()} ${naira(kobo)}`)
            .join(', ')}
          .
        </p>
      ) : null}
      <div className="form-row">
        <button type="submit" className="btn">
          Save the correction
        </button>
      </div>
      <p className="muted sm">
        The shift closes again, or waits for approval when the cash difference is above the limit.
      </p>
    </form>
  );
}

/** BR-SHF-09: shown apart from the cash difference. */
export function CardCheck({
  card,
  salesLabel,
  differenceNote = basisText,
}: {
  card: CardCheckItem;
  salesLabel: string;
  /** Which totals the difference comes from; null for nothing. */
  differenceNote?: (basis: NonNullable<CardCheckItem['basis']>) => string | null;
}) {
  return (
    <div className="lines">
      {card.terminals.map((terminal) => (
        <Fragment key={terminal.label}>
          <Line label={terminal.label} className="num">
            {naira(terminal.totalKobo)}
          </Line>
          {(terminal.changes ?? []).map((change) => (
            <p key={change.at} className="muted sm">
              {changeText(change)}
            </p>
          ))}
        </Fragment>
      ))}
      <Line label={salesLabel} className="num">
        {naira(card.cardSalesKobo)}
      </Line>
      <Line label="Card difference" sum>
        <strong className={card.alert ? 'error-text' : undefined}>{cardText(card)}</strong>
        {card.basis && card.differenceKobo !== null ? (
          <span className="muted sm block">{differenceNote(card.basis)}</span>
        ) : null}
        {card.alert ? (
          <span className="block error-text">Check the terminal’s slips against the sales.</span>
        ) : null}
      </Line>
    </div>
  );
}

/** ADR 0038: a total that replaced another, with the one before, who, when and why. */
export function changeText(change: TerminalChangeItem): string {
  return [
    `Corrected on ${formatLagos(change.at)}${change.byName ? ` by ${change.byName}` : ''}:`,
    `${naira(change.beforeKobo)} before, ${naira(change.totalKobo)} after.`,
    change.reason ? `Reason: ${change.reason}` : 'No reason was given.',
    ...(change.late ? ['It arrived after the trading day ended.'] : []),
  ].join(' ');
}

export type TerminalEnter = (
  label: string,
  total: string,
  photo: File | null,
  reason?: string,
) => Promise<boolean>;

/** ADR 0038: whether what is typed replaces this card's total of that terminal. */
export function replacesTotal(card: CardCheckItem, label: string, total: string): boolean {
  const key = label.trim().toLowerCase();
  const standing = card.terminals.find((terminal) => terminal.label.trim().toLowerCase() === key);
  return standing !== undefined && parseNaira(total)?.toString() !== standing.totalKobo;
}

/** SHF-13: entering a terminal again replaces its total. A photo of its slip may go with it (NFR-22). */
export function TerminalForm({
  name,
  card,
  mayReplace = true,
  photos = true,
  onEnter,
}: {
  name: string;
  /** Whether a photo of the slip may go with the total. */
  photos?: boolean;
  card: CardCheckItem;
  /** False once the trading day has ended, except for an owner. */
  mayReplace?: boolean;
  onEnter: TerminalEnter;
}) {
  const [reason, setReason] = useState('');
  const [label, setLabel] = useState('');
  const [total, setTotal] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  // A new key empties the file input once the total is saved.
  const [photoKey, setPhotoKey] = useState(0);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!(await onEnter(label.trim(), total, photo, reason.trim() || undefined))) return;
    setLabel('');
    setReason('');
    setTotal('');
    setPhoto(null);
    setPhotoKey((key) => key + 1);
  };
  const replaces = replacesTotal(card, label, total);
  return (
    <form onSubmit={(event) => void submit(event)} className="report-form">
      <div className="form-row">
        <input
          className="field"
          aria-label={`Terminal of ${name}`}
          placeholder="Terminal, such as POS 1"
          required
          maxLength={40}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
        />
        <input
          className="field num"
          aria-label={`Terminal’s total for ${name} (₦)`}
          placeholder="End-of-day total (₦)"
          required
          inputMode="decimal"
          value={total}
          onChange={(event) => setTotal(event.target.value)}
        />
        {replaces && mayReplace ? (
          <input
            className="field"
            aria-label={`Why the total changes for ${name}`}
            placeholder="Why the total changes"
            required
            maxLength={300}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        ) : null}
        <button type="submit" className="btn alt" disabled={replaces && !mayReplace}>
          Save total
        </button>
      </div>
      {photos ? (
        <label className="sm block">
          Photo of the slip (optional){' '}
          <input
            key={photoKey}
            type="file"
            accept="image/*"
            aria-label={`Photo of the terminal’s slip for ${name}`}
            onChange={(event) => setPhoto(event.target.files?.[0] ?? null)}
          />
        </label>
      ) : null}
      <p className="muted sm">
        {mayReplace
          ? 'To correct a total, enter the same terminal again and say why.'
          : 'The trading day has ended, so only an owner can correct a total that was entered.'}
      </p>
    </form>
  );
}
