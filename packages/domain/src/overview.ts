// RPT-01 (web redesign part A, README sections 7 and 10): a trading day's figures across the caller's stations.
// Closed shifts bring the figures of their shift report, so the overview always equals the reports.

import { meterReadingToMl } from './money.js';
import { nonCashFromSales } from './shifts.js';

/** RPT-01: a station with no sync for this long is marked, and its figures are incomplete. */
export const LATE_SYNC_MS = 6 * 3_600_000;

/**
 * RPT-01: no device of the station has synced for six hours. A station none of whose devices has ever
 * synced is not marked: there is nothing it has failed to send.
 */
// TODO(PRD-GAP): RPT-01 says "no sync in 6 hours of trading". Does the clock stop outside trading hours, and is a
// station whose device never synced marked? Meanwhile: six hours by the clock, and never-synced is not marked.
export function isLateSync(lastSyncedAt: Date | null, now: Date): boolean {
  return lastSyncedAt !== null && now.getTime() - lastSyncedAt.getTime() > LATE_SYNC_MS;
}

export type OverviewShiftStatus = 'open' | 'pending_approval' | 'closed' | 'reopened';

/** What one shift adds to the day. Kobo and thousandths of the product's unit. */
export interface ShiftFigures {
  status: OverviewShiftStatus;
  /**
   * Sales by the meters (a closed shift's report) or rung up so far (an open shift that records each sale).
   * null for an open shift recorded as totals: it has no sales until it closes.
   */
  salesKobo: bigint | null;
  /** The latest count's difference: below zero short, above zero over. null until the cash is counted. */
  varianceKobo: bigint | null;
  cardKobo: bigint;
  transferKobo: bigint;
  fuels: readonly { productId: string; soldMilli: bigint; valueKobo: bigint }[];
  /**
   * A shift of an earlier trading day, still open or reopened, listed today. Its sales stay in its own day: it
   * adds nothing to today's figures, and only an open one counts as open now.
   */
  carried?: boolean;
}

export interface DayTotals {
  salesKobo: bigint;
  /** By product, in the order each product first appears. */
  fuels: { productId: string; soldMilli: bigint; valueKobo: bigint }[];
  /** BR-SHF-07: counted shifts only, short netted against over as the shift reports do. */
  cashDifferenceKobo: bigint;
  countedShifts: number;
  waitingShifts: number;
  /** Every shift open now, an open one carried from an earlier day too. */
  openShifts: number;
  /** Open shifts recorded as totals, which report at close and are in no sales figure yet. */
  reportAtClose: number;
  /** How customers paid: cash is what the sales leave after card and transfer (BR-SHF-06). */
  paid: { cashKobo: bigint; cardKobo: bigint; transferKobo: bigint };
}

/** RPT-01: adds up a day's shifts. */
export function dayTotals(shifts: readonly ShiftFigures[]): DayTotals {
  const totals: DayTotals = {
    salesKobo: 0n,
    fuels: [],
    cashDifferenceKobo: 0n,
    countedShifts: 0,
    waitingShifts: 0,
    openShifts: 0,
    reportAtClose: 0,
    paid: { cashKobo: 0n, cardKobo: 0n, transferKobo: 0n },
  };
  for (const shift of shifts) {
    if (shift.status === 'open') totals.openShifts++;
    if (shift.carried) continue;
    if (shift.status === 'pending_approval') totals.waitingShifts++;
    if (shift.varianceKobo !== null) {
      totals.countedShifts++;
      totals.cashDifferenceKobo += shift.varianceKobo;
    }
    if (shift.salesKobo === null) {
      totals.reportAtClose++;
      continue;
    }
    totals.salesKobo += shift.salesKobo;
    totals.paid.cardKobo += shift.cardKobo;
    totals.paid.transferKobo += shift.transferKobo;
    totals.paid.cashKobo += shift.salesKobo - shift.cardKobo - shift.transferKobo;
    for (const fuel of shift.fuels) {
      const line = totals.fuels.find((each) => each.productId === fuel.productId);
      if (line) {
        line.soldMilli += fuel.soldMilli;
        line.valueKobo += fuel.valueKobo;
      } else totals.fuels.push({ ...fuel });
    }
  }
  return totals;
}

/** A fuel product's sales, with what the litres card needs to place it. */
export interface FuelLine {
  name: string;
  /** SET-02: PMS, AGO, DPK or LPG for a preset, null for a product the business added. */
  presetKey: string | null;
  /** litre, kg or scm. */
  unit: string;
  soldMilli: bigint;
}

export interface LitresSplit {
  /** Every fuel sold in litres; never a fuel sold by weight or volume of gas. */
  litresMilli: bigint;
  pmsMilli: bigint;
  agoMilli: bigint;
  /** Any other fuel sold in litres (DPK, an added one), each named; one part of the bar together. */
  otherFuels: { name: string; soldMilli: bigint }[];
  /** Fuels sold in another unit (LPG per kg), each on a line of its own and never added to litres. */
  otherUnits: { name: string; unit: string; soldMilli: bigint }[];
}

/**
 * RPT-01, CTO answer of 25 Dec 2026: the litres card. PMS and AGO have parts of their own; every other fuel
 * sold in litres is one "Other fuels" part; a fuel in another unit is never added to litres and shows on its own
 * line only when it sold something.
 */
export function litresSplit(fuels: readonly FuelLine[]): LitresSplit {
  const split: LitresSplit = {
    litresMilli: 0n,
    pmsMilli: 0n,
    agoMilli: 0n,
    otherFuels: [],
    otherUnits: [],
  };
  for (const fuel of fuels) {
    if (fuel.unit !== 'litre') {
      if (fuel.soldMilli !== 0n) {
        split.otherUnits.push({ name: fuel.name, unit: fuel.unit, soldMilli: fuel.soldMilli });
      }
      continue;
    }
    split.litresMilli += fuel.soldMilli;
    if (fuel.presetKey === 'PMS') split.pmsMilli += fuel.soldMilli;
    else if (fuel.presetKey === 'AGO') split.agoMilli += fuel.soldMilli;
    else if (fuel.soldMilli !== 0n) {
      split.otherFuels.push({ name: fuel.name, soldMilli: fuel.soldMilli });
    }
  }
  return split;
}

/**
 * BR-SHF-03, RPT-01 Needs you: how far a nozzle opened from its last closing meter, in ml; above zero is above
 * it. Null when either reading is not a meter reading.
 */
export function meterGapMl(openingMeter: string, previousMeter: string): bigint | null {
  const opening = meterReadingToMl(openingMeter);
  const previous = meterReadingToMl(previousMeter);
  return opening === null || previous === null ? null : opening - previous;
}

/** A sale an open shift has rung up, voided ones left out. Kobo and thousandths of the product's unit. */
export interface RungUpSale {
  nozzleId: string;
  productId: string;
  quantityMilli: bigint;
  amountKobo: bigint;
  method: string;
}

/** What an open shift has rung up so far (README section 7, shift panel). */
export interface RungUp {
  salesKobo: bigint;
  cardKobo: bigint;
  transferKobo: bigint;
  /** BR-SHF-06 so far: the sales less card and transfer. */
  cashExpectedKobo: bigint;
  /** In the order each first appears. */
  byNozzle: { nozzleId: string; soldMilli: bigint; valueKobo: bigint }[];
  byProduct: { productId: string; soldMilli: bigint; valueKobo: bigint }[];
}

/** RPT-01: an open shift that records each sale, added up so far. */
export function rungUp(sales: readonly RungUpSale[]): RungUp {
  const { cardKobo, transferKobo } = nonCashFromSales(sales);
  const salesKobo = sales.reduce((sum, sale) => sum + sale.amountKobo, 0n);
  const addUp = (keyOf: (sale: RungUpSale) => string) => {
    const lines = new Map<string, { soldMilli: bigint; valueKobo: bigint }>();
    for (const sale of sales) {
      const line = lines.get(keyOf(sale)) ?? { soldMilli: 0n, valueKobo: 0n };
      line.soldMilli += sale.quantityMilli;
      line.valueKobo += sale.amountKobo;
      lines.set(keyOf(sale), line);
    }
    return [...lines];
  };
  return {
    salesKobo,
    cardKobo,
    transferKobo,
    cashExpectedKobo: salesKobo - cardKobo - transferKobo,
    byNozzle: addUp((sale) => sale.nozzleId).map(([nozzleId, line]) => ({ nozzleId, ...line })),
    byProduct: addUp((sale) => sale.productId).map(([productId, line]) => ({ productId, ...line })),
  };
}

/**
 * RPT-01 How customers paid: each part's share in tenths of a per cent, by integers, rounded by largest
 * remainder so the shares always add up to 100.0% (1000 tenths). A part below zero has no share; when nothing
 * is left to share every share is 0.
 */
export function sharesInTenths(parts: readonly bigint[]): number[] {
  const kept = parts.map((part) => (part > 0n ? part : 0n));
  const whole = kept.reduce((sum, part) => sum + part, 0n);
  if (whole === 0n) return kept.map(() => 0);
  const exact = kept.map((part) => part * 1000n);
  const shares = exact.map((each) => each / whole);
  let left = 1000n - shares.reduce((sum, share) => sum + share, 0n);
  // The largest remainders take the tenths left over; on a tie, the part listed first.
  const order = exact
    .map((each, index) => ({ index, remainder: each % whole }))
    .sort((a, b) =>
      a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
    );
  for (const { index } of order) {
    if (left === 0n) break;
    shares[index]! += 1n;
    left -= 1n;
  }
  return shares.map(Number);
}

/** Tenths of a per cent as "33.4%". */
export function formatTenthsPercent(tenths: number): string {
  return `${Math.trunc(tenths / 10)}.${tenths % 10}%`;
}
