'use client';

// SHF-10 to SHF-12, RPT-01 (web redesign part A, README section 7): a shift's row on Shifts and Home, and
// the panel over the right edge with its meters, money, counts and the decision.
import Link from 'next/link';
import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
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
import { naira } from '../lib/setup';
import { formatClock } from '../lib/time';
import { api } from './api-client';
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
} from './ui';
import { errorText, useData } from './useData';

/** A shift as Shifts and Home list it: today's from the overview, an earlier day's from the approvals. */
export type ShiftRow = OverviewShift & { tradingDay: string; approval?: ShiftApproval };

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
  onOpen: (row: ShiftRow) => void;
}) {
  return (
    <button type="button" className="tap-row" onClick={() => onOpen(row)}>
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
    </button>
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

const UNIT: Record<string, string> = { litre: 'L', kg: 'kg', scm: 'scm' };
const unitOf = (unit: string) => UNIT[unit] ?? unit;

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
            {formatVolume(BigInt(nozzle.soldMilli))} {unitOf(nozzle.unit)}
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
            {formatVolume(BigInt(nozzle.soldMilli))} {unitOf(nozzle.unit)}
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

const minus = (kobo: string) => `−₦${formatNaira(BigInt(kobo))}`;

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
function CountedMoney({ count, closed }: { count: ShiftDeclarationItem; closed: boolean }) {
  return (
    <>
      <MoneyLine label="Sales by the meters" kobo={naira(count.expectedSalesKobo)} />
      <MoneyLine label="Less card sales" kobo={minus(count.cardKobo)} />
      <MoneyLine label="Less transfer sales" kobo={minus(count.transferKobo)} />
      <MoneyLine label="Cash expected" kobo={naira(count.expectedCashKobo)} sum />
      <MoneyLine label="Cash counted" kobo={naira(count.declaredCashKobo)} />
      <MoneyLine label="Difference" kobo={signedNaira(count.varianceKobo)} sum />
      {/* BR-SHF-13: until payroll (Phase 2) a shortage is recorded and charged to nobody. */}
      {closed && BigInt(count.varianceKobo) < 0n ? (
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

function clockOrDate(at: string, tradingDay: string, today: string): string {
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
  return last && waiting ? 'Waiting for a decision.' : 'Within the limit, no approval needed.';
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
          {naira(count.declaredCashKobo)} counted. {differenceOf(count.varianceKobo).words}.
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
    return decision
      ? `Approved by ${decision.decidedByName ?? 'Unknown'}: ${decision.comment}`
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
  onDecide,
}: {
  row: ShiftRow;
  detail: OverviewShiftDetail | null;
  owner: boolean;
  tier2Kobo: string | null;
  today: string;
  mayReport: boolean;
  error?: ReactNode;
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
        <Difference varianceKobo={row.varianceKobo} className="diff-big" />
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
          <CountedMoney count={last} closed={row.status === 'closed'} />
        ) : detail?.open ? (
          <OpenMoney open={detail.open} />
        ) : null}
      </div>
      {counted && counts.length > 0 ? (
        <div>
          <h3>Counts and decisions</h3>
          <Counts counts={counts} waiting={waiting} closed={row.status === 'closed'} when={when} />
        </div>
      ) : null}
      {error}
      {approval?.canDecide && last && !last.decision ? (
        <DecisionForm
          key={last.id}
          onDecide={(decision, comment) => onDecide(last.id, decision, comment)}
        />
      ) : null}
      {counted && mayReport ? (
        <Link
          className="btn alt"
          href={`/shift-reports?station=${row.stationId}&day=${row.tradingDay}#shift-${row.shiftId}`}
        >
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
  row,
  owner,
  tier2Kobo,
  today,
  mayReport,
  onClose,
  onDecided,
}: {
  row: ShiftRow | null;
  owner: boolean;
  tier2Kobo: string | null;
  today: string;
  mayReport: boolean;
  onClose: () => void;
  /** After a decision that worked, with the message for the toast. */
  onDecided: (message: string) => void;
}) {
  return (
    <Panel
      open={row !== null}
      onClose={onClose}
      title={row?.attendantName ?? 'Unknown'}
      sub={row ? `${placeText(row)}, ${timeText(row, today)}` : undefined}
    >
      {row ? (
        <LoadedShift
          key={row.shiftId}
          row={row}
          owner={owner}
          tier2Kobo={tier2Kobo}
          today={today}
          mayReport={mayReport}
          onDecided={onDecided}
        />
      ) : null}
    </Panel>
  );
}

function LoadedShift({
  row,
  owner,
  tier2Kobo,
  today,
  mayReport,
  onDecided,
}: {
  row: ShiftRow;
  owner: boolean;
  tier2Kobo: string | null;
  today: string;
  mayReport: boolean;
  onDecided: (message: string) => void;
}) {
  const fetcher = useCallback(() => api.overviewShift(row.shiftId), [row.shiftId]);
  const { data, loadFailed, reload } = useData(fetcher);
  const [error, setError] = useState<string | null>(null);
  // Someone who may decide but not read reports still decides, from the counts the approvals carry.
  if (!data && !(loadFailed && row.approval)) {
    return loadFailed ? (
      <LoadError onRetry={reload}>This shift could not be loaded.</LoadError>
    ) : (
      <Loading lines={6} label="Loading the shift" />
    );
  }
  const shown: ShiftRow = data ? { ...row, ...data.shift, approval: row.approval } : row;
  return (
    <ShiftDetails
      row={shown}
      detail={data}
      owner={owner}
      tier2Kobo={tier2Kobo}
      today={today}
      mayReport={mayReport}
      error={error ? <ErrorNote>{<p>{error}</p>}</ErrorNote> : null}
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

/** Today's shifts from the overview, then any shift of an earlier day that still waits (W024). */
export function shiftRows(
  overview: Overview | null,
  approvals: readonly ShiftApproval[],
): ShiftRow[] {
  const byShift = new Map(approvals.map((approval) => [approval.shiftId, approval]));
  const today: ShiftRow[] = (overview?.shifts ?? []).map((shift) => ({
    ...shift,
    tradingDay: overview!.tradingDay,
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
