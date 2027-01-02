'use client';

// SHF-10 to SHF-12, RPT-01 (web redesign part A, README section 7): a shift's row on Shifts and Home, and
// the panel over the right edge with its meters, money, counts and the decision.
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type {
  MeterMismatch,
  Overview,
  OverviewShift,
  OverviewShiftDetail,
  ShiftApproval,
  ShiftDeclarationItem,
  ShiftReportNozzle,
  VarianceDecisionInput,
} from '@dip-ledger/contracts';
import { formatMeter, formatNaira, formatVolume } from '@dip-ledger/domain';
import {
  AfterExpensesLines,
  AtCloseNote,
  CashExpenseList,
  LESS_EXPENSES,
  bothDifferences,
  differenceNow,
} from './cash-expenses';
import { naira, unitLabel } from '../lib/setup';
import { formatClock } from '../lib/time';
import { api } from './api-client';
import { SeeSales } from './shift-sales';
import { shopCashOf, shopNonCashLines, type ShopTakings } from './shop-takings';
import {
  Chip,
  Difference,
  ErrorNote,
  Loading,
  LoadError,
  Mark,
  Panel,
  differenceOf,
  type ChipTone,
  type Column,
} from './ui';
import { errorText, useData } from './useData';
import { Writes } from './plan-access';

/** A shift as Shifts and Home list it: today's from the overview, an earlier day's from the approvals. */
export type ShiftRow = OverviewShift & { approval?: ShiftApproval };

/** A shift of an earlier day that still waits: its row from its latest count. */
export function rowOfApproval(approval: ShiftApproval): ShiftRow {
  const last = approval.declarations.at(-1);
  return {
    shiftId: approval.shiftId,
    stationId: approval.stationId,
    stationName: approval.stationName,
    attendantName: approval.attendantName,
    pumps: approval.pumps,
    openedAt: approval.openedAt,
    closedAt: approval.closedAt,
    mode: approval.mode,
    status: 'pending_approval',
    salesKobo: last?.expectedSalesKobo ?? null,
    varianceKobo: last?.varianceKobo ?? null,
    cardAlertKobo: null,
    cardAmounts: null,
    tradingDay: approval.tradingDay,
    approval,
  };
}

export interface ShiftState {
  tone: ChipTone;
  mark: string | null;
  label: string;
  /** Waiting first, then sent back or reopened, then open, then closed. */
  rank: 0 | 1 | 2 | 3;
}

/** SHF-11: the status chip, which says who decides next. `owner` holds the owner's approval limit. */
export function shiftState(row: ShiftRow, owner: boolean): ShiftState {
  if (row.status === 'open') return { tone: 'open', mark: '●', label: 'Open', rank: 2 };
  if (row.status === 'closed') return { tone: 'closed', mark: '✓', label: 'Closed', rank: 3 };
  if (row.status === 'reopened') return { tone: 'back', mark: '↩', label: 'Reopened', rank: 1 };
  const approval = row.approval;
  if (!approval) return { tone: 'wait', mark: null, label: 'Waiting for a decision', rank: 0 };
  if (approval.waitingFor === 'recount')
    return { tone: 'back', mark: '↩', label: 'Sent back for recount', rank: 1 };
  const label = approval.canDecide
    ? owner && approval.band === 'manager'
      ? 'Waiting for manager'
      : 'Waiting for you'
    : approval.waitingFor === 'owner'
      ? 'Waiting for owner'
      : approval.waitingFor === 'someone_else'
        ? 'Waiting for another manager'
        : 'Waiting for a decision';
  return { tone: 'wait', mark: null, label, rank: 0 };
}

export function StateChip({ state }: { state: ShiftState }) {
  return (
    <Chip tone={state.tone}>
      {state.mark ? <Mark>{state.mark}</Mark> : null}
      {state.label}
    </Chip>
  );
}

/** "Ikeja, Pump 2": the station and the pumps the shift held. */
export function placeText(row: Pick<ShiftRow, 'stationName' | 'pumps'>): string {
  return row.pumps.length > 0 ? `${row.stationName}, ${joinWords(row.pumps)}` : row.stationName;
}

/** "Pump 2" without the station, where one station is shown. */
export function pumpText(row: Pick<ShiftRow, 'stationName' | 'pumps'>, withStation: boolean) {
  if (withStation) return placeText(row);
  return row.pumps.length > 0 ? joinWords(row.pumps) : row.stationName;
}

function joinWords(words: readonly string[]): string {
  return words.length < 2
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

const shortDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
});

/** "6:05 am to 2:11 pm", "6:05 am to now"; a shift of an earlier day starts with its day: "19 Dec, …". */
export function timeText(
  row: Pick<ShiftRow, 'openedAt' | 'closedAt' | 'tradingDay'>,
  today: string,
): string {
  const span = `${formatClock(new Date(row.openedAt))} to ${
    row.closedAt ? formatClock(new Date(row.closedAt)) : 'now'
  }`;
  return row.tradingDay === today
    ? span
    : `${shortDate.format(new Date(`${row.tradingDay}T00:00:00Z`))}, ${span}`;
}

/** The sales value of a row; an open shift recorded as totals has none until it closes. */
export function SalesValue({ row }: { row: ShiftRow }) {
  return row.salesKobo === null ? (
    <span className="muted">Shown at close</span>
  ) : (
    <span className="num">{naira(row.salesKobo)}</span>
  );
}

/** NFR-18: a shift on a phone in three lines: name and value; pump and time; status and difference. */
export function ShiftPhoneRow({
  row,
  owner,
  today,
  onOpen,
}: {
  row: ShiftRow;
  owner: boolean;
  today: string;
  /** null: the row goes to the shift's report instead (someone who reads reports but does not decide). */
  onOpen: ((row: ShiftRow) => void) | null;
}) {
  const lines = (
    <>
      <span className="tap-row-line">
        <b>{row.attendantName ?? 'Unknown'}</b>
        <SalesValue row={row} />
      </span>
      <span className="muted tap-row-sub">
        {placeText(row)}, {timeText(row, today)}
      </span>
      <span className="tap-row-line tap-row-foot">
        <StateChip state={shiftState(row, owner)} />
        <Difference varianceKobo={row.varianceKobo} />
      </span>
    </>
  );
  return onOpen ? (
    <button type="button" className="tap-row" onClick={() => onOpen(row)}>
      {lines}
    </button>
  ) : (
    <Link className="tap-row" href={reportHref(row)}>
      {lines}
    </Link>
  );
}

const MISMATCH_REASON = {
  last_reading_wrong: 'The last reading was wrong',
  sold_between_shifts: 'Fuel was sold between shifts',
  pump_repaired: 'The pump was repaired',
  other: 'Other',
} as const;

function reasonText(mismatch: MeterMismatch): string {
  if (!mismatch.reason) return 'No reason given.';
  const words = MISMATCH_REASON[mismatch.reason];
  return mismatch.note ? `“${words}: ${mismatch.note}”.` : `“${words}”.`;
}

/** BR-SHF-03, SHF-14: a nozzle that opened at another reading than it last closed at. */
function MismatchNote({ mismatch, name }: { mismatch: MeterMismatch; name: string }) {
  const reason = reasonText(mismatch);
  return (
    <div className="mismatch">
      <b>Opening meter does not match</b>
      <p>
        {mismatch.label} closed at{' '}
        <span className="num">{formatMeter(mismatch.previousMeter)}</span> and opened at{' '}
        <span className="num">{formatMeter(mismatch.openingMeter)}</span>.{' '}
        {mismatch.reason ? `${name}’s reason: ${reason}` : reason}
      </p>
    </div>
  );
}

function MeterLine({
  name,
  meters,
  amount,
  price,
}: {
  name: string;
  meters: ReactNode;
  amount: ReactNode;
  price: ReactNode;
}) {
  return (
    <div className="line">
      <span>
        <b>{name}</b>
        <span className="muted sm block">{meters}</span>
      </span>
      <span className="r">
        {amount}
        {price ? <span className="muted sm block">{price}</span> : null}
      </span>
    </div>
  );
}

/** "at ₦950.00"; a price change in the shift lists each price once, and says when the split is estimated. */
function PricesText({ prices }: { prices: ShiftReportNozzle['prices'] }) {
  const each = [...new Set(prices.map((part) => part.priceKobo))];
  if (each.length === 0) return null;
  return (
    <>
      at{' '}
      {each.map((kobo, index) => (
        <span key={kobo}>
          {index === 0 ? '' : index === each.length - 1 ? ' and ' : ', '}
          <span className="num">{naira(kobo)}</span>
        </span>
      ))}
      {prices.some((part) => part.estimated) ? ', split estimated' : ''}
    </>
  );
}

function Meters({ detail }: { detail: OverviewShiftDetail }) {
  if (detail.report) {
    return detail.report.nozzles.map((nozzle) => (
      <MeterLine
        key={nozzle.nozzleId}
        name={`${nozzle.label}, ${nozzle.productName}`}
        meters={
          <>
            <span className="num">{formatMeter(nozzle.openingMeter)}</span> to{' '}
            <span className="num">{formatMeter(nozzle.closingMeter)}</span>
          </>
        }
        amount={
          <span className="num">
            {formatVolume(BigInt(nozzle.soldMilli))} {unitLabel(nozzle.unit)}
          </span>
        }
        price={<PricesText prices={nozzle.prices} />}
      />
    ));
  }
  return (detail.open?.nozzles ?? []).map((nozzle) => (
    <MeterLine
      key={nozzle.nozzleId}
      name={`${nozzle.label}, ${nozzle.productName}`}
      meters={
        <>
          <span className="num">{formatMeter(nozzle.openingMeter)}</span> at opening
        </>
      }
      amount={
        nozzle.soldMilli === null ? (
          <span className="muted">Shown at close</span>
        ) : (
          <span className="num">
            {formatVolume(BigInt(nozzle.soldMilli))} {unitLabel(nozzle.unit)}
          </span>
        )
      }
      price={
        nozzle.priceKobo ? (
          <>
            at <span className="num">{naira(nozzle.priceKobo)}</span>
          </>
        ) : null
      }
    />
  ));
}

function MoneyLine({ label, kobo, sum }: { label: string; kobo: ReactNode; sum?: boolean }) {
  return (
    <div className={sum ? 'line sum' : 'line'}>
      <span>{label}</span>
      <span className="num">{kobo}</span>
    </div>
  );
}

/** "−₦9,500.00" taken off; nothing taken off is "₦0.00", never "−₦0.00". */
export const minus = (kobo: string) =>
  BigInt(kobo) === 0n ? '₦0.00' : `−₦${formatNaira(BigInt(kobo))}`;

/** "−₦5,000.00", "+₦250.00", "₦0.00": the difference as a figure. */
export function signedNaira(kobo: string): string {
  const value = BigInt(kobo);
  return value === 0n
    ? '₦0.00'
    : value < 0n
      ? `−₦${formatNaira(-value)}`
      : `+₦${formatNaira(value)}`;
}

/** SHF-10: how the difference comes about, by the latest count. */
function CountedMoney({
  count,
  closed,
  shop,
}: {
  count: ShiftDeclarationItem;
  closed: boolean;
  shop?: ShopTakings;
}) {
  // POS-12: the cash of the shift's forecourt mart sales, on its own line.
  const martCashKobo = shopCashOf(count);
  const pettyCashKobo = count.pettyCashKobo ?? '0';
  return (
    <>
      <MoneyLine label="Sales by the meters" kobo={naira(count.expectedSalesKobo)} />
      <MoneyLine label="Less card sales" kobo={minus(count.cardKobo)} />
      <MoneyLine label="Less transfer sales" kobo={minus(count.transferKobo)} />
      {martCashKobo !== 0n ? (
        <MoneyLine label="Plus shop sales in cash" kobo={naira(martCashKobo.toString())} />
      ) : null}
      {/* EXP1-03: approved expenses paid from the shift's cash. */}
      {BigInt(pettyCashKobo) !== 0n ? (
        <MoneyLine label={LESS_EXPENSES} kobo={minus(pettyCashKobo)} />
      ) : null}
      <MoneyLine label="Cash expected" kobo={naira(count.expectedCashKobo)} sum />
      <MoneyLine label="Cash counted" kobo={naira(count.declaredCashKobo)} />
      <MoneyLine label="Difference" kobo={signedNaira(count.varianceKobo)} sum />
      <AfterExpensesLines after={count.afterExpenses} varianceKobo={count.varianceKobo} />
      {shopNonCashLines(shop).map(([label, kobo]) => (
        <MoneyLine key={label} label={label} kobo={naira(kobo)} />
      ))}
      {/* BR-SHF-13: until payroll (Phase 2) a shortage is recorded and charged to nobody. EXP1-03: the
          shortage is the one that stands now, after any expense decided since the count. */}
      {closed && BigInt(differenceNow(count)) < 0n ? (
        <p className="muted sm">Attendant shortage, uncharged</p>
      ) : null}
    </>
  );
}

function OpenMoney({ open }: { open: NonNullable<OverviewShiftDetail['open']> }) {
  if (open.salesKobo === null)
    return (
      <p className="muted">
        This shift is recorded as totals: its sales are worked out from the meters when it closes.
      </p>
    );
  return (
    <>
      <MoneyLine label="Sales rung up so far" kobo={naira(open.salesKobo)} />
      <MoneyLine label="Less card sales" kobo={minus(open.cardKobo ?? '0')} />
      <MoneyLine label="Less transfer sales" kobo={minus(open.transferKobo ?? '0')} />
      <MoneyLine label="Cash expected so far" kobo={naira(open.cashExpectedKobo ?? '0')} sum />
    </>
  );
}

export function clockOrDate(at: string, tradingDay: string, today: string): string {
  const time = formatClock(new Date(at));
  return tradingDay === today ? time : `${shortDate.format(new Date(at))}, ${time}`;
}

function decisionText(
  count: ShiftDeclarationItem,
  last: boolean,
  waiting: boolean,
  when: (at: string) => string,
): string {
  if (count.decision)
    return `${count.decision.decision === 'approve' ? 'Approved' : 'Sent back'} by ${
      count.decision.decidedByName ?? 'Unknown'
    }, ${when(count.decision.decidedAt)}: ${count.decision.comment}`;
  if (last && waiting) return 'Waiting for a decision.';
  // EXP1-03: an expense decided after the count changed the difference; the count stays as it was.
  return count.afterExpenses
    ? 'No approval needed. An expense decided after the count changed the difference.'
    : 'Within the limit, no approval needed.';
}

/** SHF-12 (W026, W027): every count with its decision; with several, each count's figures fold out. */
function Counts({
  counts,
  waiting,
  closed,
  when,
}: {
  counts: readonly ShiftDeclarationItem[];
  waiting: boolean;
  closed: boolean;
  when: (at: string) => string;
}) {
  return counts.map((count, index) => {
    const last = index === counts.length - 1;
    return (
      <div key={count.id} className="line count-line">
        <span>
          Count {index + 1}, {when(count.declaredAt)} by {count.declaredByName ?? 'Unknown'}:{' '}
          {naira(count.declaredCashKobo)} counted.{' '}
          {bothDifferences(count, (kobo) => differenceOf(kobo).words)}.
          <span className="muted sm block">{decisionText(count, last, waiting, when)}</span>
          {counts.length > 1 ? (
            <details>
              <summary>The figures of count {index + 1}</summary>
              <CountedMoney count={count} closed={closed && last} />
            </details>
          ) : null}
        </span>
      </div>
    );
  });
}

/** The sentence under the difference: what happened, or who decides and why. */
export function explainText({
  row,
  approval,
  last,
  owner,
  tier2Kobo,
  reopenedReason,
}: {
  row: ShiftRow;
  approval?: ShiftApproval;
  last?: ShiftDeclarationItem;
  owner: boolean;
  tier2Kobo: string | null;
  reopenedReason?: string | null;
}): string {
  if (row.status === 'open') return 'Meters are read and cash is counted when the shift closes.';
  if (row.status === 'reopened')
    return reopenedReason
      ? `Opened again to correct it: ${reopenedReason}`
      : 'Opened again to correct it.';
  if (row.status === 'closed') {
    const decision = last?.decision;
    if (decision) return `Approved by ${decision.decidedByName ?? 'Unknown'}: ${decision.comment}`;
    // EXP1-03: the difference at the close is not the one that stands, so do not call it "within the limit".
    return last?.afterExpenses
      ? 'Closed with no approval needed. An expense was decided after the count, so the difference after expenses is shown.'
      : 'Within the limit, so the shift closed by itself.';
  }
  if (!approval) return 'Waiting for a decision.';
  if (approval.waitingFor === 'recount') {
    const decision = last?.decision;
    return decision
      ? `Sent back by ${decision.decidedByName ?? 'Unknown'}: ${decision.comment}`
      : 'Sent back: waiting for a recount on the station app.';
  }
  if (approval.canDecide)
    return owner && approval.band === 'manager'
      ? 'The station manager can approve this. You can too.'
      : 'Check the figures below, then approve it or ask for a recount.';
  if (approval.waitingFor === 'owner')
    return tier2Kobo
      ? `Above your ₦${wholeNaira(tier2Kobo)} limit: an owner decides this one.`
      : 'Above your limit: an owner decides this one.';
  return 'You sold or counted this shift. Waiting for another manager or the owner to approve.';
}

/** "10,000" when there is no kobo, "10,000.50" when there is. */
export function wholeNaira(kobo: string): string {
  const text = formatNaira(BigInt(kobo));
  return text.endsWith('.00') ? text.slice(0, -3) : text;
}

/** SHF-12: approve, or send back for a recount. Both need a comment. */
export function DecisionForm({
  onDecide,
}: {
  onDecide: (decision: VarianceDecisionInput['decision'], comment: string) => Promise<unknown>;
}) {
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const missing = !comment.trim();
  const decide = async (decision: VarianceDecisionInput['decision']) => {
    if (missing || busy) return;
    setBusy(true);
    try {
      await onDecide(decision, comment.trim());
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void decide('approve');
  };
  return (
    <form className="decide" onSubmit={submit}>
      <label htmlFor="shift-comment">
        Comment <span className="muted">(needed for both choices)</span>
      </label>
      <input
        id="shift-comment"
        className="field"
        placeholder="What did you find?"
        required
        maxLength={300}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
      />
      <div className="buttons">
        <button type="submit" className="btn" disabled={missing || busy}>
          Approve difference
        </button>
        <button
          type="button"
          className="btn alt"
          disabled={missing || busy}
          onClick={() => void decide('reject')}
        >
          Send back for recount
        </button>
      </div>
    </form>
  );
}

/** The panel's content for one shift. `detail` is null for someone who may decide but not read reports. */
export function ShiftDetails({
  row,
  detail,
  owner,
  tier2Kobo,
  today,
  mayReport,
  error,
  seen,
  onDecide,
}: {
  row: ShiftRow;
  detail: OverviewShiftDetail | null;
  owner: boolean;
  tier2Kobo: string | null;
  today: string;
  mayReport: boolean;
  error?: ReactNode;
  /** "Mark as seen" under the mismatches, while the person has not seen them. */
  seen?: ReactNode;
  onDecide: (
    declarationId: string,
    decision: VarianceDecisionInput['decision'],
    comment: string,
  ) => Promise<unknown>;
}) {
  const approval = row.approval;
  const report = detail?.report ?? null;
  const counts = report?.declarations ?? approval?.declarations ?? [];
  const last = counts.at(-1);
  const state = shiftState(row, owner);
  const name = row.attendantName ?? 'The attendant';
  const firstName = name.split(' ')[0] ?? name;
  const tested = report
    ? report.nozzles.reduce((sum, nozzle) => sum + BigInt(nozzle.testedMilli), 0n)
    : BigInt(approval?.testedMilli ?? '0');
  const latePrice = report?.latePriceReading ?? approval?.latePriceReading ?? false;
  const when = (at: string) => clockOrDate(at, row.tradingDay, today);
  const counted = row.status !== 'open';
  const waiting = row.status === 'pending_approval';
  return (
    <>
      <div className="shift-box">
        {/* EXP1-03: the difference that stands now, after any expense decided since the count. */}
        <Difference
          varianceKobo={last ? differenceNow(last) : row.varianceKobo}
          className="diff-big"
        />
        <AtCloseNote count={last} words={(kobo) => differenceOf(kobo).words} />
        <p>
          {explainText({
            row,
            approval,
            last,
            owner,
            tier2Kobo,
            reopenedReason: report?.reopened?.reason,
          })}
        </p>
        <StateChip state={state} />
      </div>
      {detail?.mismatches.map((mismatch) => (
        <MismatchNote key={mismatch.nozzleId} mismatch={mismatch} name={firstName} />
      ))}
      {seen}
      {detail ? (
        <div>
          <h3>Meters</h3>
          <Meters detail={detail} />
        </div>
      ) : null}
      {latePrice ? (
        <p>
          <strong>Late price-change reading.</strong> A meter was entered more than 30 minutes after
          the price changed, so the sales at each price are an estimate.
        </p>
      ) : null}
      {counted && tested > 0n ? (
        <div className="line">
          <span>Pump tests, left out of the sales</span>
          <span className="num">{formatVolume(tested)} L</span>
        </div>
      ) : null}
      <div>
        <h3>Money</h3>
        {last ? (
          <CountedMoney count={last} closed={row.status === 'closed'} shop={report?.shop} />
        ) : detail?.open ? (
          <OpenMoney open={detail.open} />
        ) : null}
      </div>
      <CashExpenseList expenses={report?.expenses} />
      {/* SHF-15: the panel loads only for someone who reads the station's shift reports. */}
      {detail ? <SeeSales key={row.shiftId} shiftId={row.shiftId} /> : null}
      {counted && counts.length > 0 ? (
        <div>
          <h3>Counts and decisions</h3>
          <Counts counts={counts} waiting={waiting} closed={row.status === 'closed'} when={when} />
        </div>
      ) : null}
      {error}
      {approval?.canDecide && last && !last.decision ? (
        <Writes needs={['forecourt.shifts']}>
          <DecisionForm
            key={last.id}
            onDecide={(decision, comment) => onDecide(last.id, decision, comment)}
          />
        </Writes>
      ) : null}
      {counted && mayReport ? (
        <Link className="btn alt" href={reportHref(row)}>
          Open the full shift report
        </Link>
      ) : null}
    </>
  );
}

/**
 * The panel itself. It loads the shift's figures when it opens; a decision that works closes it and
 * hands the message to the page (which shows it once the panel is gone); one that fails stays inside.
 */
export function ShiftPanel({
  shiftId,
  row,
  owner,
  tier2Kobo,
  today,
  mayReport,
  unseen = [],
  onSeen,
  onClose,
  onDecided,
}: {
  /** The shift in the address (`?shift=`), or null while the panel is closed. */
  shiftId: string | null;
  /** Its row, when the page lists it; otherwise the panel builds it from the shift once loaded. */
  row?: ShiftRow;
  owner: boolean;
  tier2Kobo: string | null;
  today: string;
  mayReport: boolean;
  /** BR-SHF-03: the person's unread notifications of a meter mismatch on this shift. */
  unseen?: readonly string[];
  onSeen?: (ids: string[]) => Promise<void>;
  onClose: () => void;
  /** After a decision that worked, with the message for the toast. */
  onDecided: (message: string) => void;
}) {
  const [loaded, setLoaded] = useState<ShiftRow | null>(null);
  const shown = row ?? (loaded?.shiftId === shiftId ? loaded : null);
  return (
    <Panel
      open={shiftId !== null}
      onClose={onClose}
      title={shown ? (shown.attendantName ?? 'Unknown') : 'Shift'}
      sub={shown ? `${placeText(shown)}, ${timeText(shown, today)}` : undefined}
    >
      {shiftId ? (
        <LoadedShift
          key={shiftId}
          shiftId={shiftId}
          row={row}
          owner={owner}
          tier2Kobo={tier2Kobo}
          today={today}
          mayReport={mayReport}
          unseen={unseen}
          onSeen={onSeen}
          onLoaded={setLoaded}
          onDecided={onDecided}
        />
      ) : null}
    </Panel>
  );
}

function LoadedShift({
  shiftId,
  row,
  owner,
  tier2Kobo,
  today,
  mayReport,
  unseen,
  onSeen,
  onLoaded,
  onDecided,
}: {
  shiftId: string;
  row: ShiftRow | undefined;
  owner: boolean;
  tier2Kobo: string | null;
  today: string;
  mayReport: boolean;
  unseen: readonly string[];
  onSeen?: (ids: string[]) => Promise<void>;
  onLoaded: (row: ShiftRow) => void;
  onDecided: (message: string) => void;
}) {
  const fetcher = useCallback(() => api.overviewShift(shiftId), [shiftId]);
  const { data, loadFailed, reload } = useData(fetcher);
  const [error, setError] = useState<string | null>(null);
  const shown: ShiftRow | null = data ? { ...data.shift, approval: row?.approval } : (row ?? null);
  useEffect(() => {
    if (data) onLoaded({ ...data.shift, approval: row?.approval });
  }, [data, row, onLoaded]);
  // Someone who may decide but not read reports still decides, from the counts the approvals carry.
  if (!shown || (!data && !(loadFailed && row?.approval))) {
    return loadFailed ? (
      <LoadError onRetry={reload}>This shift could not be loaded.</LoadError>
    ) : (
      <Loading lines={6} label="Loading the shift" />
    );
  }
  return (
    <ShiftDetails
      row={shown}
      detail={data}
      owner={owner}
      tier2Kobo={tier2Kobo}
      today={today}
      mayReport={mayReport}
      error={error ? <ErrorNote>{<p>{error}</p>}</ErrorNote> : null}
      seen={
        unseen.length > 0 && onSeen ? (
          <SeenButton
            onSeen={async () => {
              setError(null);
              try {
                await onSeen([...unseen]);
              } catch (failure) {
                setError(errorText(failure));
              }
            }}
          />
        ) : null
      }
      onDecide={async (declarationId, decision, comment) => {
        setError(null);
        try {
          await api.decideVariance(declarationId, { decision, comment });
        } catch (failure) {
          setError(errorText(failure));
          reload();
          return;
        }
        onDecided(
          decision === 'approve' ? 'Approved. The shift is closed.' : 'Sent back for a recount.',
        );
      }}
    />
  );
}

/** BR-SHF-03, CTO answer of 25 Dec 2026: the mismatch stays under Needs you until the person marks it seen. */
export function SeenButton({ onSeen }: { onSeen: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="seen">
      <p className="sm muted">It stays under Needs you until you mark it as seen.</p>
      <button
        type="button"
        className="btn alt"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void onSeen().finally(() => setBusy(false));
        }}
      >
        Mark as seen
      </button>
    </div>
  );
}

/**
 * Today's shifts from the overview (with any still open, or reopened, from an earlier day, each with its own
 * day), then any shift of an earlier day that still waits (W024).
 */
export function shiftRows(
  overview: Overview | null,
  approvals: readonly ShiftApproval[],
): ShiftRow[] {
  const byShift = new Map(approvals.map((approval) => [approval.shiftId, approval]));
  const today: ShiftRow[] = (overview?.shifts ?? []).map((shift) => ({
    ...shift,
    approval: byShift.get(shift.shiftId),
  }));
  const seen = new Set(today.map((row) => row.shiftId));
  return [
    ...today,
    ...approvals.filter((approval) => !seen.has(approval.shiftId)).map(rowOfApproval),
  ];
}

/** SHF-11: waiting first, then sent back, open and closed; within each, the largest shortage first. */
export function sortRows(rows: readonly ShiftRow[], owner: boolean): ShiftRow[] {
  const variance = (row: ShiftRow) => (row.varianceKobo === null ? 0n : BigInt(row.varianceKobo));
  return [...rows].sort((a, b) => {
    const rank = shiftState(a, owner).rank - shiftState(b, owner).rank;
    if (rank !== 0) return rank;
    const [x, y] = [variance(a), variance(b)];
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

/** Home, README section 7: up to six, waiting first (largest shortage first), then open, then closed, newest first. */
export const SHIFTS_ON_HOME = 6;
export function homeRows(rows: readonly ShiftRow[], owner: boolean): ShiftRow[] {
  const variance = (row: ShiftRow) => (row.varianceKobo === null ? 0n : BigInt(row.varianceKobo));
  return [...rows]
    .sort((a, b) => {
      const [first, second] = [shiftState(a, owner).rank, shiftState(b, owner).rank];
      if (first !== second) return first - second;
      if (first < 2) {
        const [x, y] = [variance(a), variance(b)];
        if (x !== y) return x < y ? -1 : 1;
      }
      return a.openedAt < b.openedAt ? 1 : a.openedAt > b.openedAt ? -1 : 0;
    })
    .slice(0, SHIFTS_ON_HOME);
}

/**
 * The shift table on Shifts and Home. `open` opens the panel; without it (someone who reads reports but does
 * not decide) the name goes to the shift's report.
 */
export function shiftColumns({
  open,
  several,
  today,
  owner,
}: {
  open: ((row: ShiftRow) => void) | null;
  several: boolean;
  today: string;
  owner: boolean;
}): Column<ShiftRow>[] {
  return [
    {
      label: 'Attendant',
      title: true,
      cell: (row) =>
        open ? (
          <button type="button" className="name-button" onClick={() => open(row)}>
            {row.attendantName ?? 'Unknown'}
          </button>
        ) : (
          <Link className="name-button" href={reportHref(row)}>
            {row.attendantName ?? 'Unknown'}
          </Link>
        ),
    },
    { label: 'Pump', cell: (row) => pumpText(row, several) },
    { label: 'Time', cell: (row) => <span className="muted">{timeText(row, today)}</span> },
    { label: 'Sales value', figure: true, cell: (row) => <SalesValue row={row} /> },
    { label: 'Cash difference', cell: (row) => <Difference varianceKobo={row.varianceKobo} /> },
    { label: 'Status', cell: (row) => <StateChip state={shiftState(row, owner)} /> },
  ];
}

/** W040: the shift's report on Shift reports, at its station and day. */
export function reportHref(row: Pick<ShiftRow, 'stationId' | 'tradingDay' | 'shiftId'>): string {
  return `/shift-reports?station=${row.stationId}&day=${row.tradingDay}#shift-${row.shiftId}`;
}

/** BR-SHF-08 in a sentence, from the limits in force. */
export function limitsText(tier1Kobo: string, tier2Kobo: string): string {
  return `A difference up to ₦${wholeNaira(tier1Kobo)} closes by itself. Above that and up to ₦${wholeNaira(
    tier2Kobo,
  )} the station manager approves it. Above ₦${wholeNaira(tier2Kobo)} the owner does.`;
}

/** Section 9 and W034: what an empty list says. */
export function emptyText(show: string, filtered: boolean): string {
  return show === 'waiting' && !filtered
    ? 'No shift is waiting for approval.'
    : 'No shift matches. Change the filter or the name.';
}
