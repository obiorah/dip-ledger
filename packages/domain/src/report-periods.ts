// RPT-04, RPT-06 (P1.7): what the wet-stock and attendant reports add up over a period, from the days and shifts that the
// daily figures give (RPT-13).
import { shiftFuel, type DayShift } from './daily-figures.js';
import { divideHalfUp } from './money.js';

export interface TankDayFigures {
  varianceMilli: bigint | null;
  /** Dispensed that day, net of pump tests. */
  dispensedMilli: bigint;
  status: 'within' | 'gain' | 'loss' | null;
}

export interface TankPeriodFigures {
  /** Days with both dips; only these are in the other figures. */
  daysCounted: number;
  daysBeyondLimit: number;
  dispensedMilli: bigint;
  gainMilli: bigint;
  /** Below zero. */
  lossMilli: bigint;
  /** Null when no day had both its dips. */
  netMilli: bigint | null;
  /** BR-WET-03 over the period: net ÷ dispensed, in basis points. Null when nothing was dispensed. */
  netBp: bigint | null;
}

/**
 * RPT-04: a tank's loss and gain over a period. Example: −100 L, +40 L and a day without its closing dip, with 30,000 L
 * sold on the two counted days: gain 40, loss −100, net −60 L, −60 ÷ 30,000 = −0.20%.
 */
export function tankPeriod(days: readonly TankDayFigures[]): TankPeriodFigures {
  const found: TankPeriodFigures = {
    daysCounted: 0,
    daysBeyondLimit: 0,
    dispensedMilli: 0n,
    gainMilli: 0n,
    lossMilli: 0n,
    netMilli: null,
    netBp: null,
  };
  for (const { varianceMilli, dispensedMilli, status } of days) {
    if (varianceMilli === null) continue;
    found.daysCounted += 1;
    if (status === 'gain' || status === 'loss') found.daysBeyondLimit += 1;
    found.dispensedMilli += dispensedMilli;
    if (varianceMilli > 0n) found.gainMilli += varianceMilli;
    else found.lossMilli += varianceMilli;
    found.netMilli = (found.netMilli ?? 0n) + varianceMilli;
  }
  if (found.netMilli !== null && found.dispensedMilli > 0n)
    found.netBp = divideHalfUp(found.netMilli * 10_000n, found.dispensedMilli);
  return found;
}

export interface AttendantFigures {
  attendantId: string;
  shifts: number;
  /** Shifts whose cash was counted: only these have a difference. */
  countedShifts: number;
  /** Open shifts recorded as totals, which have no sales until they close. */
  reportAtClose: number;
  /** By product, so that litres never take in a product sold by the kilogram. */
  fuels: { productId: string; soldMilli: bigint; valueKobo: bigint }[];
  salesKobo: bigint;
  /** Below zero. */
  shortKobo: bigint;
  overKobo: bigint;
  /** shortKobo + overKobo. */
  netKobo: bigint;
  /**
   * TODO(PRD-GAP): RPT-06 does not say which shortages count. Meanwhile every counted shift that is short by any amount,
   * also within the limit.
   */
  shortages: number;
}

/**
 * RPT-06: each attendant's shifts over a period, in the order they first appear. Example: shifts −₦1,500, +₦200 and ₦0:
 * short −₦1,500, over ₦200, net −₦1,300, 1 shortage in 3 counted shifts.
 */
export function attendantPeriod(
  shifts: readonly (DayShift & { attendantId: string })[],
): AttendantFigures[] {
  const found = new Map<string, AttendantFigures>();
  for (const shift of shifts) {
    const { attendantId } = shift;
    const line: AttendantFigures = found.get(attendantId) ?? {
      attendantId,
      shifts: 0,
      countedShifts: 0,
      reportAtClose: 0,
      fuels: [],
      salesKobo: 0n,
      shortKobo: 0n,
      overKobo: 0n,
      netKobo: 0n,
      shortages: 0,
    };
    found.set(attendantId, line);
    const { salesKobo, fuels } = shiftFuel(shift);
    line.shifts += 1;
    if (salesKobo === null) line.reportAtClose += 1;
    line.salesKobo += salesKobo ?? 0n;
    for (const { productId, soldMilli, valueKobo } of fuels) {
      const held = line.fuels.find((each) => each.productId === productId);
      if (held) {
        held.soldMilli += soldMilli;
        held.valueKobo += valueKobo;
      } else line.fuels.push({ productId, soldMilli, valueKobo });
    }
    if (!shift.count) continue;
    const { varianceKobo } = shift.count;
    line.countedShifts += 1;
    line.netKobo += varianceKobo;
    if (varianceKobo < 0n) {
      line.shortKobo += varianceKobo;
      line.shortages += 1;
    } else line.overKobo += varianceKobo;
  }
  return [...found.values()];
}
