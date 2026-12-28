// P1.4 wet stock: dips, deliveries, transfers, the daily reconciliation and fuel cost (WET-01 to WET-13,
// BR-WET-01 to 07). Pure maths, shared by the station app (previews) and the API (the figures that count).
// Quantities are thousandths of the product's own unit (`_milli`): millilitres, or grams for LPG in kg.
// No floating point: every division rounds half-up once, through `divideHalfUp`.

import { divideHalfUp, lineAmountKobo, meterReadingToMl } from './money.js';
import type { CalibrationRow } from './setup-rules.js';

/** One whole percent in basis points. Tolerances and variance percentages are kept in basis points. */
const BP_PER_WHOLE = 10_000n;

// ---------------------------------------------------------------------------------------------------
// BR-WET-01: a dip in mm as a volume, from the tank's calibration chart.
// ---------------------------------------------------------------------------------------------------

export type DipVolume =
  | { ok: true; volumeMilli: bigint }
  | { ok: false; reason: 'no_chart' }
  | { ok: false; reason: 'outside_chart'; minMm: number; maxMm: number }
  | { ok: false; reason: 'not_a_dip' };

/**
 * BR-WET-01: the volume at `dipMm`, interpolated in a straight line between the two chart rows around it.
 * A dip outside the chart's range is refused, never extended. Whole millimetres only.
 *
 * Example: rows 1,000 mm → 9,000 L and 1,100 mm → 10,000 L; a dip of 1,050 mm is 9,500 L.
 */
export function dipVolume(chart: readonly CalibrationRow[], dipMm: number): DipVolume {
  if (!Number.isSafeInteger(dipMm) || dipMm < 0) return { ok: false, reason: 'not_a_dip' };
  if (chart.length < 2) return { ok: false, reason: 'no_chart' };
  const rows = [...chart].sort((a, b) => a.dipMm - b.dipMm);
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  if (dipMm < first.dipMm || dipMm > last.dipMm)
    return { ok: false, reason: 'outside_chart', minMm: first.dipMm, maxMm: last.dipMm };
  for (let i = 1; i < rows.length; i++) {
    const below = rows[i - 1]!;
    const above = rows[i]!;
    if (dipMm === below.dipMm) return { ok: true, volumeMilli: below.volumeMilli };
    if (dipMm <= above.dipMm) {
      const rise = above.volumeMilli - below.volumeMilli;
      const share = divideHalfUp(
        rise * BigInt(dipMm - below.dipMm),
        BigInt(above.dipMm - below.dipMm),
      );
      return { ok: true, volumeMilli: below.volumeMilli + share };
    }
  }
  return { ok: true, volumeMilli: last.volumeMilli };
}

/** WET-02: the dips that make a tank's day. */
export type DayDipPurpose = 'opening' | 'closing';

/** The parts of a dip that say which one counts. */
export interface DipTaken {
  tankId: string;
  purpose: string;
  tradingDay: string;
  /** ISO time. */
  dippedAt: string;
}

/**
 * WET-02: the dip of a tank, day and purpose that counts. Taken again, a dip is a new record and the latest
 * counts (dips are never changed, hard rule 4). Null when none was taken: "Dip missing", never estimated.
 */
export function dipThatCounts<T extends DipTaken>(
  dips: readonly T[],
  tankId: string,
  tradingDay: string,
  purpose: DayDipPurpose,
): T | null {
  let latest: T | null = null;
  for (const dip of dips) {
    if (dip.tankId !== tankId || dip.tradingDay !== tradingDay || dip.purpose !== purpose) continue;
    if (!latest || Date.parse(dip.dippedAt) >= Date.parse(latest.dippedAt)) latest = dip;
  }
  return latest;
}

/** WET-02: each active tank's opening and closing dip of the day, or null where it is missing. */
export function dayDips<T extends DipTaken>(
  tankIds: readonly string[],
  dips: readonly T[],
  tradingDay: string,
): { tankId: string; opening: T | null; closing: T | null }[] {
  return tankIds.map((tankId) => ({
    tankId,
    opening: dipThatCounts(dips, tankId, tradingDay, 'opening'),
    closing: dipThatCounts(dips, tankId, tradingDay, 'closing'),
  }));
}

// ---------------------------------------------------------------------------------------------------
// Low level (WET-10) and ullage (WET-05).
// ---------------------------------------------------------------------------------------------------

export interface TankLimits {
  capacityMilli: bigint;
  /** SET-03: a quantity or a whole percentage of capacity, never both; neither means no alert. */
  lowLevelMilli: bigint | null;
  lowLevelPercent: number | null;
}

/** SET-03, WET-10: the tank's low-level alert as a quantity, or null when it has none. */
export function lowLevelMilli(tank: TankLimits): bigint | null {
  if (tank.lowLevelMilli !== null) return tank.lowLevelMilli;
  if (tank.lowLevelPercent !== null)
    return divideHalfUp(tank.capacityMilli * BigInt(tank.lowLevelPercent), 100n);
  return null;
}

/** WET-10: the stock is below the tank's low-level alert. */
export function isBelowLowLevel(stockMilli: bigint, tank: TankLimits): boolean {
  const level = lowLevelMilli(tank);
  return level !== null && stockMilli < level;
}

/** WET-05: room left in the tank, never below zero. */
export function ullageMilli(capacityMilli: bigint, stockMilli: bigint): bigint {
  const room = capacityMilli - stockMilli;
  return room > 0n ? room : 0n;
}

// ---------------------------------------------------------------------------------------------------
// BR-WET-04: deliveries.
// ---------------------------------------------------------------------------------------------------

/** BR-WET-04, assumption: a short delivery above 0.3% of the waybill raises a claim. */
export const DELIVERY_TOLERANCE_BP = 30;

export interface NozzleMeters {
  /** Meter readings as entered, litres with at most 2 decimals (BR-NUM-03). */
  before: string;
  after: string;
}

/**
 * BR-WET-04: what the tank's nozzles sold while the truck discharged, from their meters before and after.
 * Null when a reading is not a meter reading or goes down.
 *
 * TODO(PRD-GAP): how sales during a discharge are known. Default (CTO, 26 Dec 2026): the person enters
 * the tank's nozzle meters before and after, or says "Nothing was sold" (an empty list).
 */
export function soldDuringMilli(meters: readonly NozzleMeters[]): bigint | null {
  let total = 0n;
  for (const reading of meters) {
    const before = meterReadingToMl(reading.before);
    const after = meterReadingToMl(reading.after);
    if (before === null || after === null || after < before) return null;
    total += after - before;
  }
  return total;
}

export interface DischargeTank {
  capacityMilli: bigint;
  /** Volumes of the dips before and after the discharge (BR-WET-01). */
  beforeMilli: bigint;
  afterMilli: bigint;
  soldDuringMilli: bigint;
}

export interface DischargeResult {
  /** BR-WET-04: (after − before) + sold during the discharge. */
  receivedMilli: bigint;
  /** WET-05: room the discharge had: the room before it, plus what was sold from the tank meanwhile. */
  ullageMilli: bigint;
  /** WET-05: more was received than the tank had room for. */
  overUllage: boolean;
}

export interface DeliveryCheck {
  tanks: DischargeResult[];
  receivedMilli: bigint;
  /** BR-WET-04: waybill − received. Below zero when more arrived than the waybill says. */
  shortMilli: bigint;
  /** WET-04: the short delivery is above the tolerance, so a claim note is needed. */
  claimNeeded: boolean;
  /** WET-05: any tank received more than its room. The delivery is refused. */
  overUllage: boolean;
}

/** BR-WET-04: received litres of one tank. */
export function receivedMilli(tank: Omit<DischargeTank, 'capacityMilli'>): bigint {
  return tank.afterMilli - tank.beforeMilli + tank.soldDuringMilli;
}

/**
 * WET-03 to WET-05, BR-WET-04: a truck's discharge into one or more tanks, checked against its waybill.
 *
 * Example: waybill 33,000 L into a 45,000 L tank holding 10,000 L; it holds 42,700 L after, and 200 L
 * were sold meanwhile. Received = 42,700 − 10,000 + 200 = 32,900 L; short 100 L, which is 0.303% of the
 * waybill: just above the 0.3% tolerance, so a claim note is needed. 99 L short would not need one.
 */
export function deliveryCheck(input: {
  waybillMilli: bigint;
  tanks: readonly DischargeTank[];
  toleranceBp?: number;
}): DeliveryCheck {
  const toleranceBp = BigInt(input.toleranceBp ?? DELIVERY_TOLERANCE_BP);
  const tanks = input.tanks.map((tank) => {
    const received = receivedMilli(tank);
    // TODO(PRD-GAP): WET-05 says "ullage"; fuel sold while the truck discharged made room as it went.
    // Default (CTO, 28 Dec 2026): room = capacity − dip before + sold during, so only a dip after above
    // the capacity is refused.
    const room = ullageMilli(tank.capacityMilli, tank.beforeMilli) + tank.soldDuringMilli;
    return { receivedMilli: received, ullageMilli: room, overUllage: received > room };
  });
  const received = tanks.reduce((sum, tank) => sum + tank.receivedMilli, 0n);
  const shortMilli = input.waybillMilli - received;
  return {
    tanks,
    receivedMilli: received,
    shortMilli,
    claimNeeded: shortMilli * BP_PER_WHOLE > input.waybillMilli * toleranceBp,
    overUllage: tanks.some((tank) => tank.overUllage),
  };
}

// ---------------------------------------------------------------------------------------------------
// BR-WET-02, BR-WET-03, WET-07 to WET-09: the daily reconciliation of a tank.
// ---------------------------------------------------------------------------------------------------

/** BR-WET-03, assumption A2: product tolerances in basis points (0.5% = 50). */
export const WET_STOCK_TOLERANCE_BP: Readonly<Record<'PMS' | 'AGO' | 'DPK' | 'LPG', number>> = {
  PMS: 50,
  AGO: 30,
  DPK: 30,
  LPG: 100,
};

/**
 * TODO(PRD-GAP): the tolerance of a fuel the business added itself, which A2 does not name. Default:
 * PMS's 0.5% until the business sets one (WET-09).
 */
export const OTHER_FUEL_TOLERANCE_BP = 50;

export interface ToleranceSetting {
  productId: string;
  /** Null for the product's tolerance in the business; a tank's own overrides it (WET-09). */
  tankId: string | null;
  toleranceBp: number;
  /** When it was set: the latest one for the same product and tank counts. */
  setAt: string;
}

/**
 * WET-09: the tolerance for a tank. The tank's own setting wins, then the product's in the business,
 * then assumption A2 by the product's preset, then `OTHER_FUEL_TOLERANCE_BP`.
 */
export function toleranceFor(
  tank: { id: string; productId: string; presetKey: string | null },
  settings: readonly ToleranceSetting[],
): number {
  const latest = (tankId: string | null) =>
    settings
      .filter((s) => s.productId === tank.productId && s.tankId === tankId)
      .reduce<ToleranceSetting | null>(
        (best, s) => (best && best.setAt >= s.setAt ? best : s),
        null,
      );
  const own = latest(tank.id) ?? latest(null);
  if (own) return own.toleranceBp;
  const preset = tank.presetKey as keyof typeof WET_STOCK_TOLERANCE_BP | null;
  return (preset && WET_STOCK_TOLERANCE_BP[preset]) ?? OTHER_FUEL_TOLERANCE_BP;
}

export interface DayMovements {
  /** BR-WET-02: the previous day's closing dip. Null when there is none. */
  openingMilli: bigint | null;
  receivedMilli: bigint;
  transfersInMilli: bigint;
  /**
   * Meter sales from the tank's nozzles, already net of pump tests: `shift_closing_segments.sold_milli`
   * leaves them out, so they count once.
   */
  meterSalesMilli: bigint;
  /** Shown beside the sales, never taken off again (WET-08). */
  pumpTestsMilli: bigint;
  /** Phase 2 (ORD-04); 0 until then. */
  bulkSalesMilli: bigint;
  transfersOutMilli: bigint;
  /** The day's closing dip. Null when it is missing: never estimated. */
  closingMilli: bigint | null;
  /**
   * Shifts of the day that are not closed yet. TODO(PRD-GAP): does a waiting shift hold the day?
   * Default (CTO, 26 Dec 2026): yes, the day says "Waiting for 1 shift" and shows the figures so far.
   */
  openShifts: number;
}

export type WetStockStatus = 'within' | 'gain' | 'loss';

export interface DayReconciliation {
  /** BR-WET-02. Null without an opening dip. */
  expectedClosingMilli: bigint | null;
  /** BR-WET-03: closing − expected. Null when a dip is missing. */
  varianceMilli: bigint | null;
  /** BR-WET-03: variance ÷ litres dispensed, in basis points. Null when nothing was dispensed. */
  varianceBp: bigint | null;
  status: WetStockStatus | null;
  /** WET-07: the closing dip is in and every shift of the day is closed. */
  final: boolean;
  missing: ('opening_dip' | 'closing_dip')[];
}

/**
 * BR-WET-02, BR-WET-03, WET-07, WET-08: one tank's day.
 *
 * Example: opening 20,000 L, received 32,900 L, sold 30,000 L, closing 22,800 L. Expected
 * 20,000 + 32,900 − 30,000 = 22,900 L; variance −100 L; −100 ÷ 30,000 = −0.33% (−33 bp). PMS's
 * tolerance is 0.5%, so the day is within tolerance.
 */
export function reconcileDay(day: DayMovements, toleranceBp: number): DayReconciliation {
  const missing: DayReconciliation['missing'] = [];
  if (day.openingMilli === null) missing.push('opening_dip');
  if (day.closingMilli === null) missing.push('closing_dip');
  const expected =
    day.openingMilli === null
      ? null
      : day.openingMilli +
        day.receivedMilli +
        day.transfersInMilli -
        day.meterSalesMilli -
        day.bulkSalesMilli -
        day.transfersOutMilli;
  const variance =
    expected === null || day.closingMilli === null ? null : day.closingMilli - expected;
  const dispensed = day.meterSalesMilli + day.bulkSalesMilli;
  const varianceBp =
    variance === null || dispensed <= 0n ? null : divideHalfUp(variance * BP_PER_WHOLE, dispensed);
  return {
    expectedClosingMilli: expected,
    varianceMilli: variance,
    varianceBp,
    status: variance === null ? null : statusOf(variance, dispensed, toleranceBp),
    final: missing.length === 0 && day.openShifts === 0,
    missing,
  };
}

/**
 * BR-WET-03: outside tolerance when |variance| ÷ dispensed is above it, compared exactly (no rounding).
 * TODO(PRD-GAP): a day with nothing dispensed has no percentage. Default: any variance then is a gain or
 * a loss, as a leak with no sales should still show.
 */
function statusOf(variance: bigint, dispensed: bigint, toleranceBp: number): WetStockStatus {
  const size = variance < 0n ? -variance : variance;
  if (size * BP_PER_WHOLE <= dispensed * BigInt(toleranceBp) && (dispensed > 0n || size === 0n))
    return 'within';
  return variance > 0n ? 'gain' : 'loss';
}

// ---------------------------------------------------------------------------------------------------
// Tank ledger (BR-WET-02, BR-WET-07, SHF-17 carried from P1.3).
// ---------------------------------------------------------------------------------------------------

export const TANK_LEDGER_TYPES = [
  'sale',
  'delivery',
  'transfer_out',
  'transfer_in',
  /** The negative twin of an entry whose source changed (a reopened shift's earlier closing). */
  'reversal',
] as const;
export type TankLedgerType = (typeof TANK_LEDGER_TYPES)[number];

/** A closing's sold litres of one nozzle, with the tank the shift drew it from (`shift_nozzles.tank_id`). */
export interface NozzleSold {
  tankId: string;
  /** `shift_closing_segments.sold_milli`: already net of pump tests. */
  soldMilli: bigint;
}

/** BR-WET-02: a closing's meter sales by tank, to post as one `sale` entry per tank (a negative quantity). */
export function salesByTank(sold: readonly NozzleSold[]): Map<string, bigint> {
  const byTank = new Map<string, bigint>();
  for (const row of sold) byTank.set(row.tankId, (byTank.get(row.tankId) ?? 0n) + row.soldMilli);
  return byTank;
}

/** A tank ledger row as the reconciliation reads it. */
export interface LedgerMovement {
  entryType: string;
  /** For a reversal, the type of the entry it reverses; otherwise null. */
  reversesType: string | null;
  /** Signed: sales and transfers out are below zero. */
  quantityMilli: bigint;
}

/**
 * BR-WET-02, WET-07: a tank day's movements from its ledger rows. A reversal counts against the type it
 * reverses, so a reopened shift's earlier sales leave the day and its corrected ones count (SHF-17).
 *
 * Example: sales of −100 L (version 1), its reversal +100 L, sales of −90 L (version 2): 90 L sold.
 */
export function movementsOf(
  entries: readonly LedgerMovement[],
): Pick<
  DayMovements,
  'receivedMilli' | 'transfersInMilli' | 'meterSalesMilli' | 'transfersOutMilli'
> {
  const sums = {
    receivedMilli: 0n,
    transfersInMilli: 0n,
    meterSalesMilli: 0n,
    transfersOutMilli: 0n,
  };
  for (const entry of entries) {
    const type = entry.entryType === 'reversal' ? entry.reversesType : entry.entryType;
    if (type === 'delivery') sums.receivedMilli += entry.quantityMilli;
    else if (type === 'transfer_in') sums.transfersInMilli += entry.quantityMilli;
    else if (type === 'sale') sums.meterSalesMilli -= entry.quantityMilli;
    else if (type === 'transfer_out') sums.transfersOutMilli -= entry.quantityMilli;
    else throw new RangeError(`Unknown tank ledger entry: ${entry.entryType}`);
  }
  return sums;
}

/** The trading day before `tradingDay` (YYYY-MM-DD). */
export function dayBefore(tradingDay: string): string {
  const day = new Date(`${tradingDay}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}

/** WET-12: the `count` trading days that end on `to`, oldest first. */
export function daysEndingOn(to: string, count: number): string[] {
  if (!Number.isInteger(count) || count < 1)
    throw new RangeError(`count must be a whole number above 0`);
  const days = [to];
  while (days.length < count) days.unshift(dayBefore(days[0]!));
  return days;
}

/**
 * BR-WET-02: a day's opening stock is the previous day's closing dip.
 * TODO(PRD-GAP): a tank with no closing dip the day before (its first day, or a day missed). Default: the
 * day's own opening dip counts; without either the opening is missing ("Dip missing"), never estimated, and
 * an older closing dip is not carried forward.
 */
export function openingDipOf<T extends DipTaken>(
  dips: readonly T[],
  tankId: string,
  tradingDay: string,
): T | null {
  return (
    dipThatCounts(dips, tankId, dayBefore(tradingDay), 'closing') ??
    dipThatCounts(dips, tankId, tradingDay, 'opening')
  );
}

/** BR-WET-07: book stock can go below zero, and every negative balance raises an alert. */
export function isNegativeStock(stockMilli: bigint): boolean {
  return stockMilli < 0n;
}

// ---------------------------------------------------------------------------------------------------
// BR-WET-06, WET-11: weighted average fuel cost per station and product.
// ---------------------------------------------------------------------------------------------------

/**
 * Costs per unit are kept in thousandths of a kobo per whole litre or kg (`_millikobo`, ADR 0012), as a
 * landed cost divided by litres is rarely a whole kobo. Values of stock are rounded to kobo once.
 */
const MILLIKOBO_PER_KOBO = 1000n;
const THOUSANDTHS = 1000n;

export interface DeliveryCost {
  /** WET-03: the product's cost per whole litre or kg, in kobo. */
  productCostPerUnitKobo: bigint;
  freightKobo: bigint;
  otherCostsKobo: bigint;
}

/**
 * BR-WET-06: the delivered cost, (product cost + freight + other landed costs).
 * TODO(PRD-GAP): is the product cost per litre paid on the waybill litres or the received ones? Default:
 * the waybill litres, which is what the supplier bills; a short delivery so raises the delivered unit cost.
 */
export function landedCostKobo(cost: DeliveryCost, waybillMilli: bigint): bigint {
  return (
    lineAmountKobo(waybillMilli, cost.productCostPerUnitKobo) +
    cost.freightKobo +
    cost.otherCostsKobo
  );
}

/** BR-WET-06: delivered unit cost = landed cost ÷ received litres, in millikobo per whole unit. */
export function deliveredUnitCostMillikobo(landedKobo: bigint, receivedMilli: bigint): bigint {
  if (receivedMilli <= 0n) throw new RangeError('A delivery must receive something');
  return divideHalfUp(landedKobo * MILLIKOBO_PER_KOBO * THOUSANDTHS, receivedMilli);
}

/** Value of a quantity at a unit cost, rounded half-up to kobo once. */
export function stockValueKobo(quantityMilli: bigint, unitCostMillikobo: bigint): bigint {
  return divideHalfUp(quantityMilli * unitCostMillikobo, MILLIKOBO_PER_KOBO * THOUSANDTHS);
}

export type CostEvent =
  | {
      kind: 'delivery';
      id: string;
      receivedMilli: bigint;
      /** The landed cost as it stands now (the latest cost entered), or null while it is missing. */
      landedKobo: bigint | null;
    }
  /** Any other change of stock in order: sales (negative), transfers, reversals. */
  | { kind: 'movement'; quantityMilli: bigint };

export interface CostAfterDelivery {
  deliveryId: string;
  /** The average after this delivery; null while no delivery so far has a cost. */
  averageMillikobo: bigint | null;
  /** WET-11: this delivery has no cost yet; it kept the last known average. */
  costMissing: boolean;
}

/**
 * BR-WET-06, WET-11: the average cost after each delivery, from the station and product's stock changes
 * in the order they happened. Recalculated from the start each time, so a cost entered later moves every
 * later average and never changes a litre.
 *
 * TODO(PRD-GAP): the average when stock on hand is zero or below. Default (CTO, 26 Dec 2026): the
 * delivered unit cost.
 *
 * Example: 10,000 L at ₦800.000; 30,000 L arrive at ₦830.000 delivered. New average =
 * (10,000 × 800 + 30,000 × 830) ÷ 40,000 = ₦822.500 per litre.
 */
export function averageCosts(events: readonly CostEvent[]): CostAfterDelivery[] {
  let stock = 0n;
  let average: bigint | null = null;
  const out: CostAfterDelivery[] = [];
  for (const event of events) {
    if (event.kind === 'movement') {
      stock += event.quantityMilli;
      continue;
    }
    if (event.landedKobo === null || event.receivedMilli <= 0n) {
      stock += event.receivedMilli;
      out.push({ deliveryId: event.id, averageMillikobo: average, costMissing: true });
      continue;
    }
    const delivered = deliveredUnitCostMillikobo(event.landedKobo, event.receivedMilli);
    average =
      stock <= 0n || average === null
        ? delivered
        : divideHalfUp(
            stock * average + event.receivedMilli * delivered,
            stock + event.receivedMilli,
          );
    stock += event.receivedMilli;
    out.push({ deliveryId: event.id, averageMillikobo: average, costMissing: false });
  }
  return out;
}
