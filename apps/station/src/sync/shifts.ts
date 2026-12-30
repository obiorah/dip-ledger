import type { PaymentMethod, RECORDING_MODES, VoidReason } from '@dip-ledger/contracts';
import {
  isLateReading,
  meterReadingToMl,
  nonCashFromSales,
  priceSegments,
  readingFor,
  shiftTotals,
  standingTests,
  type NonCash,
  type PriceRecord,
  type ShiftTotals,
  type VarianceBand,
} from '@dip-ledger/domain';
import { t } from '../i18n';
import { syncedTime } from './station-setup';

// SHF-01 to SHF-06: how the shift rows on the device become what the screens show: what was downloaded
// together with what was made here and not uploaded yet. Pure, so it is tested without native SQLite.

export type RecordingMode = (typeof RECORDING_MODES)[number];

/** A nozzle of this station that has not been archived. */
export interface NozzleState {
  id: string;
  /** "Pump 1 A" */
  label: string;
  pumpName: string;
  productId: string;
  productName: string;
  unit: string;
  /** The last reading known here, as the server sent it: "1000.00". */
  meterReading: string;
  outOfService: boolean;
}

export interface SaleState {
  id: string;
  nozzleId: string;
  productId: string;
  quantityMilli: bigint;
  amountKobo: bigint;
  method: PaymentMethod;
  reference: string | null;
  soldAt: Date;
  /** SHF-06: why it was voided; null while it counts. */
  voided: VoidReason | null;
}

/** SHF-10, SHF-12: one count of a shift's cash. A recount comes after the count it replaces. */
export interface CountState {
  id: string;
  expectedSalesKobo: bigint;
  cardKobo: bigint;
  transferKobo: bigint;
  expectedCashKobo: bigint;
  declaredCashKobo: bigint;
  varianceKobo: bigint;
  band: VarianceBand;
  /** EXP1-03: the approved expenses paid from the shift's cash, taken off the expected cash. */
  pettyCashKobo: bigint;
  /** EXP1-03: the figures after expenses decided since this count; the count stays as it was. */
  afterExpenses?: { expectedCashKobo: bigint; varianceKobo: bigint } | null;
  createdBy: string;
  declaredAt: Date;
  /** The name comes with the server's copy. */
  decision: { approved: boolean; comment: string; byName: string | null } | null;
}

/** BR-SHF-05: what a nozzle's meter showed at a price change, such as "1040.50". */
export interface ReadingState {
  nozzleId: string;
  effectiveAt: Date;
  readAt: Date;
  meter: string;
}

/** SHF-08: a pump test, also one that was taken back. */
export interface PumpTestState {
  id: string;
  nozzleId: string;
  dispensedMilli: bigint;
  returnedMilli: bigint;
  witness: string;
  at: Date;
  takenBack: boolean;
}

/** SET-05: a meter replaced during the shift, in the back office. */
export interface ResetState {
  nozzleId: string;
  at: Date;
  oldFinal: string;
  newStart: string;
}

/** A shift at this station that is open, or closed and waiting for its variance to be accepted. */
export interface ShiftState {
  id: string;
  status: 'open' | 'pending_approval';
  attendantId: string;
  attendantName: string | null;
  /** SHF-15: the worker's role at this station when the shift opened, such as `station_manager`. */
  attendantRole: string | null;
  mode: RecordingMode;
  openedAt: Date;
  nozzleIds: string[];
  /** Nozzle id to its opening meter, such as "1000.50". */
  openingMeters: Readonly<Record<string, string>>;
  /** Oldest first; empty while the shift is open. */
  counts: CountState[];
  /** Newest first. */
  sales: SaleState[];
  /** In the order they were entered; the last one for a price change counts. */
  readings: ReadingState[];
  /** Newest first. */
  tests: PumpTestState[];
  resets: ResetState[];
}

/** SHF-15: also a closed shift, whose report stays on the device for a day or two. */
export type KnownShift = Omit<ShiftState, 'status'> & {
  /** SHF-17: 'reopened' while an owner corrects it in the back office. */
  status: ShiftState['status'] | 'closed' | 'reopened';
  /** Null until the server has answered. */
  tradingDay: string | null;
};

/** SHF-01: someone who can be given a shift at this station. */
export interface AttendantState {
  userId: string;
  name: string;
}

export interface ShiftNozzleRow {
  id: string;
  name: string;
  pump_name: string;
  product_id: string;
  product_name: string;
  unit: string;
  meter_reading: string;
  /** Whether its pump is out of service comes from `pumpStates`, which knows changes made here. */
  pump_id: string;
}
export interface ShiftRow {
  id: string;
  attendant_id: string;
  /** SHF-15: set by the server when it accepts the shift. */
  attendant_name?: string | null;
  attendant_role?: string | null;
  mode: string;
  status: string;
  opened_at: string;
  trading_day?: string | null;
  /** Only until the server has answered: the nozzles as uploaded, in JSON. */
  nozzles: string | null;
}
export interface ShiftNozzleLink {
  shift_id: string;
  nozzle_id: string;
  opening_meter: string;
}
/** A count of the cash, downloaded or made here. Amounts are text. */
export interface CountRow {
  id: string;
  shift_id: string;
  /** Null until the server has numbered it. */
  attempt: number | null;
  /** SHF-17: the version of the closing it belongs to; null or absent until the server has answered. */
  version?: number | null;
  /** Null when made here in a shift that records single sales: they follow from the sales. */
  card_kobo: string | null;
  transfer_kobo: string | null;
  expected_sales_kobo: string;
  expected_cash_kobo: string;
  declared_cash_kobo: string;
  variance_kobo: string;
  band: string;
  created_by: string;
  declared_at: string;
  /** EXP1-03: null on a count made before P1.6. */
  petty_cash_kobo?: string | null;
}
/** A closing made here and not answered by the server yet. It is also the shift's first count. */
export interface ClosingRow extends CountRow {
  /** The closing meters as uploaded, in JSON. */
  nozzles: string;
}
export interface DecisionRow {
  declaration_id: string;
  decision: string;
  comment: string;
  decided_by_name?: string | null;
}
export interface SaleRow {
  id: string;
  shift_id: string;
  nozzle_id: string;
  product_id: string;
  /** Amounts and quantities are read as text (BR-NUM-01). */
  quantity_milli: string;
  amount_kobo: string;
  method: string;
  reference: string | null;
  sold_at: string;
}
export interface VoidRow {
  sale_id: string;
  reason: string;
}

export interface ReadingRow {
  shift_id: string;
  nozzle_id: string;
  effective_at: string;
  read_at: string;
  meter: string;
}
/** An entry that takes a test back, made here, has only `reverses_id` until the server's copy comes. */
export interface PumpTestRow {
  id: string;
  shift_id: string | null;
  nozzle_id: string | null;
  dispensed_milli: string | null;
  returned_milli: string | null;
  witness: string | null;
  /** SHF-08: kept on the device until the server's row, with the witness's name, replaces it. */
  witness_staff_number?: string | null;
  reverses_id: string | null;
  tested_at: string;
}
export interface ResetRow {
  nozzle_id: string;
  old_final: string;
  new_start: string;
  created_at: string;
}
export interface MeterRows {
  readings: readonly ReadingRow[];
  tests: readonly PumpTestRow[];
  resets: readonly ResetRow[];
}

export function nozzleStates(
  rows: readonly ShiftNozzleRow[],
  pumps: readonly { id: string; outOfService: boolean }[],
  /** Oldest first. BR-SHF-03: a shift closed here sets the reading the next one starts from. */
  closings: readonly Pick<ClosingRow, 'nozzles'>[] = [],
): NozzleState[] {
  const closed = new Map(
    closings
      .flatMap((row) => JSON.parse(row.nozzles) as { nozzle_id: string; closing_meter: string }[])
      .map((nozzle) => [nozzle.nozzle_id, nozzle.closing_meter]),
  );
  const out = new Set(pumps.filter((pump) => pump.outOfService).map((pump) => pump.id));
  return rows.map((row) => ({
    id: row.id,
    label: `${row.pump_name} ${row.name}`,
    pumpName: row.pump_name,
    productId: row.product_id,
    productName: row.product_name,
    unit: row.unit,
    meterReading: closed.get(row.id) ?? row.meter_reading,
    outOfService: out.has(row.pump_id),
  }));
}

/** The shifts the screens work with: open, or waiting for their variance to be accepted. */
export function shiftStates(...rows: Parameters<typeof knownShifts>): ShiftState[] {
  return workingShifts(knownShifts(...rows));
}
export function workingShifts(shifts: readonly KnownShift[]): ShiftState[] {
  return shifts.filter(
    (shift): shift is KnownShift & ShiftState =>
      shift.status === 'open' || shift.status === 'pending_approval',
  );
}

export function knownShifts(
  shifts: readonly ShiftRow[],
  links: readonly ShiftNozzleLink[],
  sales: readonly SaleRow[],
  voids: readonly VoidRow[],
  attendants: readonly AttendantState[],
  closed: {
    closings: readonly ClosingRow[];
    counts: readonly CountRow[];
    decisions: readonly DecisionRow[];
  } = { closings: [], counts: [], decisions: [] },
  meters: MeterRows = { readings: [], tests: [], resets: [] },
): KnownShift[] {
  const voidOf = new Map(voids.map((row) => [row.sale_id, row.reason as VoidReason]));
  const nameOf = new Map(attendants.map((person) => [person.userId, person.name]));
  const salesOf = new Map<string, SaleState[]>();
  for (const row of sales) {
    const list = salesOf.get(row.shift_id) ?? [];
    list.push({
      id: row.id,
      nozzleId: row.nozzle_id,
      productId: row.product_id,
      quantityMilli: BigInt(row.quantity_milli),
      amountKobo: BigInt(row.amount_kobo),
      method: row.method as PaymentMethod,
      reference: row.reference,
      soldAt: syncedTime(row.sold_at),
      voided: voidOf.get(row.id) ?? null,
    });
    salesOf.set(row.shift_id, list);
  }
  const decisionOf = new Map(closed.decisions.map((row) => [row.declaration_id, row]));
  return shifts
    .map((row): KnownShift => {
      const shiftSales = (salesOf.get(row.id) ?? []).sort(
        (a, b) => b.soldAt.getTime() - a.soldAt.getTime(),
      );
      const counts = countStates(row.id, shiftSales, closed, decisionOf);
      const last = counts[counts.length - 1];
      // Closed by itself, or its variance was accepted here, before the server says so.
      const closedHere = last && (last.band === 'automatic' || last.decision?.approved);
      const openingMeters = Object.fromEntries([
        ...(row.nozzles
          ? (JSON.parse(row.nozzles) as { nozzle_id: string; opening_meter: string }[])
          : []
        ).map((nozzle) => [nozzle.nozzle_id, nozzle.opening_meter]),
        ...links
          .filter((link) => link.shift_id === row.id)
          .map((link) => [link.nozzle_id, link.opening_meter]),
      ]) as Record<string, string>;
      const openedAt = syncedTime(row.opened_at);
      return {
        id: row.id,
        status:
          row.status === 'reopened'
            ? 'reopened'
            : closedHere || row.status === 'closed'
              ? 'closed'
              : last || row.status === 'pending_approval'
                ? 'pending_approval'
                : 'open',
        tradingDay: row.trading_day ?? null,
        attendantId: row.attendant_id,
        // SHF-15 (ADR 0007 item 12): the server's record of who worked the shift; before it has synced,
        // the station's attendant list, which holds only pump attendants.
        attendantName: row.attendant_name ?? nameOf.get(row.attendant_id) ?? null,
        attendantRole:
          row.attendant_role ?? (nameOf.has(row.attendant_id) ? 'pump_attendant' : null),
        mode: row.mode as RecordingMode,
        openedAt,
        nozzleIds: Object.keys(openingMeters),
        openingMeters,
        sales: shiftSales,
        counts,
        ...meterStates(row.id, openedAt, Object.keys(openingMeters), meters),
      };
    })
    .sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime());
}

/** BR-SHF-05, SHF-08, SET-05: what was read, tested and replaced while the shift ran. */
function meterStates(
  shiftId: string,
  openedAt: Date,
  nozzleIds: readonly string[],
  rows: MeterRows,
): Pick<ShiftState, 'readings' | 'tests' | 'resets'> {
  const standing = new Set(
    standingTests(rows.tests.map((row) => ({ id: row.id, reversesId: row.reverses_id }))).map(
      ({ id }) => id,
    ),
  );
  return {
    readings: rows.readings
      .filter((row) => row.shift_id === shiftId)
      .map((row) => ({
        nozzleId: row.nozzle_id,
        effectiveAt: syncedTime(row.effective_at),
        readAt: syncedTime(row.read_at),
        meter: row.meter,
      }))
      .sort((a, b) => a.readAt.getTime() - b.readAt.getTime()),
    tests: rows.tests
      .filter((row) => row.shift_id === shiftId && !row.reverses_id)
      .map((row) => ({
        id: row.id,
        nozzleId: row.nozzle_id!,
        dispensedMilli: BigInt(row.dispensed_milli!),
        returnedMilli: BigInt(row.returned_milli!),
        witness:
          row.witness ??
          (row.witness_staff_number
            ? t('tests.staffNo', { number: row.witness_staff_number })
            : ''),
        at: syncedTime(row.tested_at),
        takenBack: !standing.has(row.id),
      }))
      .sort((a, b) => b.at.getTime() - a.at.getTime()),
    resets: rows.resets
      .map((row) => ({
        nozzleId: row.nozzle_id,
        at: syncedTime(row.created_at),
        oldFinal: row.old_final,
        newStart: row.new_start,
      }))
      .filter((reset) => nozzleIds.includes(reset.nozzleId) && reset.at >= openedAt),
  };
}

/** BR-SHF-05: a nozzle whose price changed during the shift, with the reading that counts for it. */
export interface PriceChangeState {
  nozzle: NozzleState;
  effectiveAt: Date;
  priceKobo: bigint;
  reading: ReadingState | null;
}

/** BR-SHF-05: every price change of the shift up to `at`, for each of its nozzles, oldest first. */
export function priceChanges(
  shift: ShiftState,
  nozzles: readonly NozzleState[],
  prices: readonly PriceRecord[],
  stationId: string,
  at: Date,
): PriceChangeState[] {
  return nozzles
    .filter((nozzle) => shift.nozzleIds.includes(nozzle.id))
    .flatMap((nozzle) =>
      (priceSegments(prices, nozzle.productId, stationId, shift.openedAt, at) ?? [])
        .slice(1)
        .map(({ from, priceKobo }) => ({
          nozzle,
          effectiveAt: from,
          priceKobo,
          reading:
            readingFor(
              shift.readings.filter(({ nozzleId }) => nozzleId === nozzle.id),
              from,
            ) ?? null,
        })),
    )
    .sort((a, b) => a.effectiveAt.getTime() - b.effectiveAt.getTime());
}

/** BR-SHF-05: the shift is flagged when a reading that counts was entered more than 30 minutes late. */
export function hasLateReading(shift: ShiftState): boolean {
  return shift.readings.some(
    (reading) =>
      isLateReading(reading) &&
      readingFor(
        shift.readings.filter(({ nozzleId }) => nozzleId === reading.nozzleId),
        reading.effectiveAt,
      ) === reading,
  );
}

/** SHF-08: what pump tests put back in the tank. */
export function testedMilli(shift: ShiftState): bigint {
  return shift.tests
    .filter((test) => !test.takenBack)
    .reduce((total, test) => total + test.returnedMilli, 0n);
}

/**
 * A shift's counts in the order they were made: the rows come in time order, and the server's numbers win.
 * SHF-17: only those of the latest version; the back office shows the earlier ones.
 */
function countStates(
  shiftId: string,
  sales: readonly SaleState[],
  closed: { closings: readonly ClosingRow[]; counts: readonly CountRow[] },
  decisionOf: ReadonlyMap<string, DecisionRow>,
): CountState[] {
  // The server's copy of a closing's count has the closing's id, and replaces it.
  const rows = new Map(
    [...closed.closings, ...closed.counts]
      .filter((row) => row.shift_id === shiftId)
      .map((row) => [row.id, row]),
  );
  const latest = Math.max(0, ...[...rows.values()].map((row) => row.version ?? 0));
  const standing = [...rows.values()].filter((row) => (row.version ?? latest) === latest);
  const counts: CountState[] = [];
  for (const row of standing.sort(
    (a, b) => (a.attempt ?? Infinity) - (b.attempt ?? Infinity) || 0,
  )) {
    const known = counts[counts.length - 1] ?? nonCashOf(sales);
    const decision = decisionOf.get(row.id);
    counts.push({
      id: row.id,
      expectedSalesKobo: BigInt(row.expected_sales_kobo),
      cardKobo: row.card_kobo === null ? known.cardKobo : BigInt(row.card_kobo),
      transferKobo: row.transfer_kobo === null ? known.transferKobo : BigInt(row.transfer_kobo),
      expectedCashKobo: BigInt(row.expected_cash_kobo),
      declaredCashKobo: BigInt(row.declared_cash_kobo),
      varianceKobo: BigInt(row.variance_kobo),
      band: row.band as VarianceBand,
      pettyCashKobo: BigInt(row.petty_cash_kobo ?? '0'),
      createdBy: row.created_by,
      declaredAt: syncedTime(row.declared_at),
      decision: decision
        ? {
            approved: decision.decision === 'approve',
            comment: decision.comment,
            byName: decision.decided_by_name ?? null,
          }
        : null,
    });
  }
  return counts;
}

/** BR-SHF-06: what the sales that stand say was paid by card and by transfer. */
export function nonCashOf(sales: readonly SaleState[]): Pick<NonCash, 'cardKobo' | 'transferKobo'> {
  return nonCashFromSales(sales.filter((sale) => !sale.voided));
}

export type ClosingProblem =
  | { code: 'METER_WENT_DOWN' | 'TESTS_ABOVE_METER' | 'NO_PRICE' | 'NOT_HERE'; nozzle: string }
  /** BR-SHF-05: the shift can't close until the meter at the price change is known. */
  | { code: 'INTERIM_READING_MISSING'; nozzle: string; at: Date };

/**
 * SHF-09, BR-SHF-02, BR-SHF-04: what the closing meters say was sold, with the server's own formula, or
 * why the shift can't close. A preview: the server works it out again from its own records.
 */
export function closingTotals(
  shift: Omit<ShiftState, 'status'>,
  nozzles: readonly NozzleState[],
  prices: readonly PriceRecord[],
  stationId: string,
  closingMeters: Readonly<Record<string, string>>,
  closedAt: Date,
  nonCash: NonCash,
): { totals: ShiftTotals } | { problem: ClosingProblem } {
  const parts = [];
  // In the station's own nozzle order, which is how the screens list them.
  const place = (id: string) => nozzles.findIndex((each) => each.id === id);
  for (const nozzleId of [...shift.nozzleIds].sort((a, b) => place(a) - place(b))) {
    const nozzle = nozzles.find((each) => each.id === nozzleId);
    const opening = meterReadingToMl(shift.openingMeters[nozzleId] ?? '');
    const closing = meterReadingToMl(closingMeters[nozzleId] ?? '');
    if (!nozzle || opening === null || closing === null)
      return { problem: { code: 'NOT_HERE', nozzle: nozzle?.label ?? '' } };
    const segments = priceSegments(prices, nozzle.productId, stationId, shift.openedAt, closedAt);
    if (!segments) return { problem: { code: 'NO_PRICE', nozzle: nozzle.label } };
    const ml = (meter: string) => meterReadingToMl(meter) ?? 0n;
    const mine = (each: { nozzleId: string }) => each.nozzleId === nozzleId;
    parts.push({
      nozzleId,
      opening,
      closing,
      segments,
      interimReadings: shift.readings
        .filter(mine)
        .map((reading) => ({ ...reading, meter: ml(reading.meter) })),
      pumpTests: shift.tests
        .filter((test) => mine(test) && !test.takenBack)
        .map((test) => ({ at: test.at, returned: test.returnedMilli })),
      meterResets: shift.resets.filter(mine).map((reset) => ({
        at: reset.at,
        oldFinal: ml(reset.oldFinal),
        newStart: ml(reset.newStart),
      })),
    });
  }
  const outcome = shiftTotals(parts, nonCash);
  if ('totals' in outcome) return outcome;
  const problem = outcome.problems[0]!;
  const label = nozzles.find((each) => each.id === problem.nozzleId)?.label ?? '';
  return {
    problem:
      problem.code === 'INTERIM_READING_MISSING'
        ? { code: problem.code, nozzle: label, at: problem.effectiveAt }
        : { code: problem.code, nozzle: label },
  };
}

/**
 * SHF-12, BR-SHF-08, ROLE-03: what a person who manages the station's shifts can do about a waiting
 * variance. The server checks the same; this only decides what the screen offers. An owner nobody else can
 * stand in for decides their own in the back office, where the server knows who else there is.
 */
export function varianceStep(
  shift: ShiftState,
  userId: string,
  isOwner: boolean,
): 'decide' | 'recount' | 'owner' | 'someone_else' {
  const last = shift.counts[shift.counts.length - 1];
  if (last?.decision) return 'recount';
  if (last?.band === 'owner' && !isOwner) return 'owner';
  return shift.attendantId === userId || last?.createdBy === userId ? 'someone_else' : 'decide';
}

/**
 * What a shift has taken so far, without voided sales; with a method, only what was paid that way (the
 * Sales screen's switch). Without one it is the figure Home shows, to the kobo.
 */
export function takings(
  shift: ShiftState,
  method?: PaymentMethod,
): { count: number; amountKobo: bigint } {
  const counted = shift.sales.filter(
    (sale) => !sale.voided && (method === undefined || sale.method === method),
  );
  return {
    count: counted.length,
    amountKobo: counted.reduce((total, sale) => total + sale.amountKobo, 0n),
  };
}

/** SHF-02: the open shifts a person sells in: only their own, and only ones that record every sale. */
export function sellingShifts(shifts: readonly ShiftState[], userId: string): ShiftState[] {
  return shifts.filter(
    (shift) =>
      shift.status === 'open' && shift.attendantId === userId && shift.mode === 'per_transaction',
  );
}
