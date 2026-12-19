import type { PaymentMethod, RECORDING_MODES, VoidReason } from '@dip-ledger/contracts';
import {
  meterReadingToMl,
  nonCashFromSales,
  priceSegments,
  shiftTotals,
  type NonCash,
  type PriceRecord,
  type ShiftTotals,
  type VarianceBand,
} from '@dip-ledger/domain';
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
  createdBy: string;
  decision: { approved: boolean; comment: string } | null;
}

/** A shift at this station that is open, or closed and waiting for its variance to be accepted. */
export interface ShiftState {
  id: string;
  status: 'open' | 'pending_approval';
  attendantId: string;
  attendantName: string | null;
  mode: RecordingMode;
  openedAt: Date;
  nozzleIds: string[];
  /** Nozzle id to its opening meter, such as "1000.50". */
  openingMeters: Readonly<Record<string, string>>;
  /** Oldest first; empty while the shift is open. */
  counts: CountState[];
  /** Newest first. */
  sales: SaleState[];
}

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
  mode: string;
  status: string;
  opened_at: string;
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
  /** Null when made here in a shift that records single sales: they follow from the sales. */
  card_kobo: string | null;
  transfer_kobo: string | null;
  expected_sales_kobo: string;
  expected_cash_kobo: string;
  declared_cash_kobo: string;
  variance_kobo: string;
  band: string;
  created_by: string;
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

export function shiftStates(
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
): ShiftState[] {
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
    .flatMap((row): ShiftState[] => {
      const shiftSales = (salesOf.get(row.id) ?? []).sort(
        (a, b) => b.soldAt.getTime() - a.soldAt.getTime(),
      );
      const counts = countStates(row.id, shiftSales, closed, decisionOf);
      const last = counts[counts.length - 1];
      // Closed: by itself, or its variance was accepted here. The server's copy leaves the device.
      if (last && (last.band === 'automatic' || last.decision?.approved)) return [];
      const openingMeters = Object.fromEntries([
        ...(row.nozzles
          ? (JSON.parse(row.nozzles) as { nozzle_id: string; opening_meter: string }[])
          : []
        ).map((nozzle) => [nozzle.nozzle_id, nozzle.opening_meter]),
        ...links
          .filter((link) => link.shift_id === row.id)
          .map((link) => [link.nozzle_id, link.opening_meter]),
      ]) as Record<string, string>;
      return [
        {
          id: row.id,
          status: last || row.status === 'pending_approval' ? 'pending_approval' : 'open',
          attendantId: row.attendant_id,
          attendantName: nameOf.get(row.attendant_id) ?? null,
          mode: row.mode as RecordingMode,
          openedAt: syncedTime(row.opened_at),
          nozzleIds: Object.keys(openingMeters),
          openingMeters,
          sales: shiftSales,
          counts,
        },
      ];
    })
    .sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime());
}

/** A shift's counts in the order they were made: the rows come in time order, and the server's numbers win. */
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
  const counts: CountState[] = [];
  for (const row of [...rows.values()].sort(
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
      createdBy: row.created_by,
      decision: decision
        ? { approved: decision.decision === 'approve', comment: decision.comment }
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
  | { code: 'METER_WENT_DOWN' | 'NO_PRICE' | 'NOT_HERE'; nozzle: string }
  /** BR-SHF-05: the shift can't close until the meter at the price change is known. */
  | { code: 'INTERIM_READING_MISSING'; nozzle: string; at: Date };

/**
 * SHF-09, BR-SHF-02, BR-SHF-04: what the closing meters say was sold, with the server's own formula, or
 * why the shift can't close. A preview: the server works it out again from its own records.
 */
export function closingTotals(
  shift: ShiftState,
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
    parts.push({ nozzleId, opening, closing, segments });
  }
  const outcome = shiftTotals(parts, nonCash);
  if ('totals' in outcome) return outcome;
  const problem = outcome.problems[0]!;
  const label = nozzles.find((each) => each.id === problem.nozzleId)?.label ?? '';
  return {
    problem:
      problem.code === 'INTERIM_READING_MISSING'
        ? { code: problem.code, nozzle: label, at: problem.effectiveAt }
        : { code: 'METER_WENT_DOWN', nozzle: label },
  };
}

/**
 * SHF-12, BR-SHF-08, ROLE-03: what a person who manages the station's shifts can do about a waiting
 * variance. The server checks the same; this only decides what the screen offers.
 */
export function varianceStep(
  shift: ShiftState,
  userId: string,
  isOwner: boolean,
): 'decide' | 'recount' | 'owner' | 'someone_else' {
  const last = shift.counts[shift.counts.length - 1];
  if (last?.decision) return 'recount';
  if (isOwner) return 'decide';
  if (last?.band === 'owner') return 'owner';
  return shift.attendantId === userId || last?.createdBy === userId ? 'someone_else' : 'decide';
}

/** What a shift has taken so far, without voided sales. */
export function takings(shift: ShiftState): { count: number; amountKobo: bigint } {
  const counted = shift.sales.filter((sale) => !sale.voided);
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
