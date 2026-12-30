// WET-04 to WET-12: what the Tanks and Deliveries pages say about a figure, worked out without the screen.
import type {
  DeliveryItem,
  WetStockDayTank,
  WetStockTrendDay,
  ToleranceList,
} from '@dip-ledger/contracts';
import { formatVolume, parseNaira } from '@dip-ledger/domain';
import type { ChipTone } from '../components/ui';

/** litre as L; kg and scm as they are. */
export function unitText(unit: string): string {
  return unit === 'litre' ? 'L' : unit;
}

/** Thousandths of the tank's unit, signed, as "1,480.0 L" or "−9.5 L". Null is a figure not known yet. */
export function quantityText(milli: string | null, unit: string): string {
  if (milli === null) return '';
  const value = BigInt(milli);
  const text = `${formatVolume(value < 0n ? -value : value)} ${unitText(unit)}`;
  return value < 0n ? `−${text}` : text;
}

/** BR-WET-03: basis points, signed, as "−7.88%"; a tolerance (always above 0) as "0.5%". */
export function bpText(bp: string | number | null, signed = true): string {
  if (bp === null) return '';
  const value = BigInt(bp);
  const size = value < 0n ? -value : value;
  const whole = size / 100n;
  const rest = (size % 100n).toString().padStart(2, '0');
  const text = `${whole}.${rest}%`;
  if (!signed || value === 0n) return text;
  return value < 0n ? `−${text}` : `+${text}`;
}

export interface TankState {
  tone: ChipTone;
  words: string;
}

/**
 * WET-07, WET-08: a tank's day in a few words. A missing closing dip is never estimated (CTO default, 26 Dec
 * 2026: "Dip missing"); a day with shifts still open says how many it waits for.
 */
export function tankStates(
  tank: Pick<WetStockDayTank, 'status' | 'missing' | 'waitingShifts' | 'final'>,
): TankState[] {
  const states: TankState[] = [];
  if (tank.missing.includes('closing_dip')) states.push({ tone: 'wait', words: 'Dip missing' });
  if (tank.missing.includes('opening_dip'))
    states.push({ tone: 'wait', words: 'Opening dip missing' });
  if (tank.waitingShifts > 0)
    states.push({
      tone: 'wait',
      words: `Waiting for ${tank.waitingShifts} ${tank.waitingShifts === 1 ? 'shift' : 'shifts'}`,
    });
  if (tank.status) states.push(statusState(tank.status));
  return states;
}

export function statusState(status: 'within' | 'gain' | 'loss'): TankState {
  if (status === 'within') return { tone: 'closed', words: 'Within limit' };
  if (status === 'gain') return { tone: 'open', words: 'Gain beyond limit' };
  return { tone: 'back', words: 'Loss beyond limit' };
}

/** WET-12: a trend day in words, for the table view and the chart's tooltip. */
export function trendDayText(day: WetStockTrendDay, unit: string): string {
  if (day.status === null) return 'Dip missing';
  const parts = [quantityText(day.varianceMilli, unit)];
  if (day.varianceBp !== null) parts.push(bpText(day.varianceBp));
  else if (noSales(day)) parts.push('no sales');
  parts.push(statusState(day.status).words);
  if (!day.final) parts.push('not final');
  return parts.join(', ');
}

export interface TrendBar {
  tradingDay: string;
  /** Left edge and width in the chart's units. */
  x: number;
  width: number;
  /** Top and height, measured from the top of the plot. */
  y: number;
  height: number;
  kind: 'gain' | 'loss' | 'none' | 'missing';
  final: boolean;
  /**
   * 'no-sales': a gain or loss on a day with nothing sold has no share of sales, so it is a short mark at the
   * edge of the plot. 'cut': the bar goes past the axis and is cut at the edge. Otherwise null.
   */
  mark: 'no-sales' | 'cut' | null;
}

export interface TrendGeometry {
  width: number;
  height: number;
  /** Where zero is. */
  zeroY: number;
  /** The limit lines, above and below zero. */
  limitUpY: number;
  limitDownY: number;
  /** The largest share of sales the axis reaches, in basis points. */
  scaleBp: number;
  /** Whether any bar is cut at the edge, or any day has a gain or loss with no sales: the legend then says so. */
  anyCut: boolean;
  anyNoSales: boolean;
  bars: TrendBar[];
}

/** The dataviz marks spec: columns at most 24 wide, with a 2-unit gap between them. */
const MAX_BAR = 24;
const GAP = 2;
/** WET-12 (CTO, 30 Dec 2026): the axis reaches at most this many times the tolerance. */
const MAX_TIMES_TOLERANCE = 5n;
/** The height of the mark for a day with no sales. */
const NO_SALES_MARK = 6;

/** A gain or a loss on a day when the tank sold nothing: it has litres but no share of sales. */
function noSales(day: WetStockTrendDay): boolean {
  return (
    day.status !== null &&
    day.varianceBp === null &&
    day.varianceMilli !== null &&
    BigInt(day.varianceMilli) !== 0n
  );
}

/**
 * WET-12, BR-WET-03: the columns of one tank's trend: each day's variance as a share of its sales, above zero for
 * a gain and below it for a loss, on an axis that always shows the tolerance lines. The axis reaches at most 5
 * times the tolerance: a larger bar is cut at the edge (`mark: 'cut'`), and the tooltip and the table keep its true
 * figure. A gain or loss with nothing sold has no share, so it is a short mark at the edge (`mark: 'no-sales'`).
 * Only the drawing changes: the stored figures, the alerts and the count of days beyond the limit do not.
 * Integers only: no stored figure passes through a float, and the drawing rounds to whole units.
 */
export function trendGeometry(
  days: readonly WetStockTrendDay[],
  toleranceBp: number,
  width: number,
  height: number,
): TrendGeometry {
  const sizes = days.map((day) => (day.varianceBp === null ? 0n : abs(BigInt(day.varianceBp))));
  const largest = sizes.reduce((max, size) => (size > max ? size : max), 0n);
  // Headroom over the limit, so the limit lines never sit on the edge; and at most 5 times the limit.
  const limit = BigInt(Math.max(1, toleranceBp));
  const ceiling = limit * MAX_TIMES_TOLERANCE;
  const scale = largest > limit * 2n ? (largest > ceiling ? ceiling : largest) : limit * 2n;
  const half = BigInt(Math.floor(height / 2));
  const zeroY = Number(half);
  const toY = (bp: bigint) => Number(((bp > scale ? scale : bp) * half) / scale);
  const slot = days.length > 0 ? Math.floor(width / days.length) : width;
  const barWidth = Math.max(1, Math.min(MAX_BAR, slot - GAP));
  const bars = days.map((day, i): TrendBar => {
    const base = { tradingDay: day.tradingDay, x: i * slot + Math.floor((slot - barWidth) / 2) };
    const common = { ...base, width: barWidth, final: day.final };
    if (day.status === null)
      return { ...common, y: zeroY - 2, height: 4, kind: 'missing', mark: null };
    if (noSales(day)) {
      const gain = BigInt(day.varianceMilli!) > 0n;
      return {
        ...common,
        y: gain ? 0 : zeroY * 2 - NO_SALES_MARK,
        height: NO_SALES_MARK,
        kind: gain ? 'gain' : 'loss',
        mark: 'no-sales',
      };
    }
    const bp = day.varianceBp === null ? 0n : BigInt(day.varianceBp);
    const size = Math.max(bp === 0n ? 0 : 1, toY(abs(bp)));
    const mark = abs(bp) > scale ? 'cut' : null;
    if (bp > 0n) return { ...common, y: zeroY - size, height: size, kind: 'gain', mark };
    if (bp < 0n) return { ...common, y: zeroY, height: size, kind: 'loss', mark };
    return { ...common, y: zeroY, height: 0, kind: 'none', mark: null };
  });
  return {
    width,
    height,
    zeroY,
    limitUpY: zeroY - toY(limit),
    limitDownY: zeroY + toY(limit),
    scaleBp: Number(scale),
    anyCut: bars.some((bar) => bar.mark === 'cut'),
    anyNoSales: bars.some((bar) => bar.mark === 'no-sales'),
    bars,
  };
}

function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

/** WET-12: a trend's summary for a screen reader, and the chart's caption. */
export function trendSummary(days: readonly WetStockTrendDay[]): string {
  const counted = days.filter((day) => day.status !== null);
  if (counted.length === 0) return 'No day with both dips yet.';
  const beyond = counted.filter((day) => day.status !== 'within').length;
  const missing = days.length - counted.length;
  const parts = [
    `${counted.length} ${counted.length === 1 ? 'day' : 'days'} counted`,
    `${beyond} beyond the limit`,
  ];
  if (missing > 0) parts.push(`${missing} with a dip missing`);
  return `${parts.join(', ')}.`;
}

/** WET-04: a claim's state in words. */
export function claimState(claim: NonNullable<DeliveryItem['claim']>): TankState {
  if (claim.status === 'open') return { tone: 'wait', words: 'Claim open' };
  if (claim.status === 'settled') return { tone: 'closed', words: 'Claim settled' };
  return { tone: 'stale', words: 'Claim written off' };
}

/** WET-06: the cost form as typed, as the API takes it. Throws a message for the person. */
export function costInputOf(form: {
  perUnit: string;
  freight: string;
  other: string;
  note: string;
}): {
  productCostPerUnitKobo: string;
  freightKobo: string;
  otherCostsKobo: string;
  note: string | null;
} {
  const read = (text: string, label: string, required: boolean): string => {
    const trimmed = text.trim();
    if (!trimmed) {
      if (required) throw new Error(`Type the ${label}.`);
      return '0';
    }
    const kobo = parseNaira(trimmed.replace(/,/g, ''));
    if (kobo === null || kobo < 0n)
      throw new Error(`Type the ${label} in naira, such as 1,250.50.`);
    return kobo.toString();
  };
  const perUnit = read(form.perUnit, 'product cost per unit', true);
  if (perUnit === '0') throw new Error('The product cost per unit is more than zero.');
  return {
    productCostPerUnitKobo: perUnit,
    freightKobo: read(form.freight, 'freight', false),
    otherCostsKobo: read(form.other, 'other costs', false),
    note: form.note.trim() || null,
  };
}

/** WET-04: a claim decision as typed. An amount only goes with a settled claim. */
export function claimInputOf(form: {
  status: 'settled' | 'written_off';
  amount: string;
  note: string;
}): { status: 'settled' | 'written_off'; amountKobo: string | null; note: string } {
  const note = form.note.trim();
  if (!note) throw new Error('Type a note.');
  if (form.status === 'written_off') return { status: 'written_off', amountKobo: null, note };
  const amount = form.amount.trim();
  if (!amount) return { status: 'settled', amountKobo: null, note };
  const kobo = parseNaira(amount.replace(/,/g, ''));
  if (kobo === null || kobo < 0n) throw new Error('Type the amount in naira, such as 1,250.50.');
  return { status: 'settled', amountKobo: kobo.toString(), note };
}

/** WET-09: "0.5" or "0.5%" as basis points; null when not above 0% and at most 100% with 2 decimals. */
export function toleranceBpOf(text: string): number | null {
  const match = /^\s*(\d{1,3})(?:\.(\d{1,2}))?\s*%?\s*$/.exec(text);
  if (!match) return null;
  const bp = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return bp < 1 || bp > 10_000 ? null : bp;
}

/** WET-09: each tank override beside its product, for the tolerances card. */
export function overridesOf(list: ToleranceList, productId: string): ToleranceList['tanks'] {
  return list.tanks.filter((tank) => tank.productId === productId);
}
