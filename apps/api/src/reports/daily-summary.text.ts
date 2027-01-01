import type { Overview, OverviewFigures, OverviewTotals } from '@dip-ledger/contracts';
import { alertsText, formatNaira, formatVolume } from '@dip-ledger/domain';

// NOT-04: the daily summary in words, from the day's overview. Nothing is added up here.

const money = (kobo: string | null) =>
  kobo === null ? 'Not recorded' : `₦${formatNaira(BigInt(kobo))}`;
const fuelSales = (totals: OverviewTotals, figures: OverviewFigures) =>
  money(figures.fuelRecorded ? totals.salesKobo : null);

function difference(kobo: string | null, none: string): string {
  if (kobo === null) return none;
  const value = BigInt(kobo);
  if (value === 0n) return 'No difference';
  return value < 0n ? `Short ₦${formatNaira(-value)}` : `Over ₦${formatNaira(value)}`;
}

function quantity(milli: string, unit: string): string {
  const value = BigInt(milli);
  return `${value < 0n ? '−' : ''}${formatVolume(value < 0n ? -value : value)} ${unit === 'litre' ? 'L' : unit}`;
}

function wetStock({ varianceMilli, missing, otherUnits }: OverviewFigures['wetStock']): string {
  const parts = [
    ...(varianceMilli === null ? [] : [quantity(varianceMilli, 'litre')]),
    ...otherUnits.map((each) => quantity(each.varianceMilli, each.unit)),
  ];
  const undipped = missing > 0 ? `${missing} ${missing === 1 ? 'tank' : 'tanks'} not dipped` : '';
  if (parts.length === 0) return undipped || 'No dips yet';
  return `${parts.join(', ')}${undipped ? ` (${undipped})` : ''}`;
}

/** NOT-04: litres by product, fuel and shop sales, cash and card differences, stock, expenses and open alerts. */
function lines(totals: OverviewTotals, figures: OverviewFigures): string[] {
  const { approvedKobo, pendingKobo } = figures.expenses;
  return [
    ...totals.fuels.map((fuel) => `${fuel.name}: ${quantity(fuel.soldMilli, fuel.unit)}`),
    `Fuel sales: ${fuelSales(totals, figures)}`,
    `Shop sales: ${money(figures.shopKobo)}`,
    `Cash difference: ${difference(figures.cashDifferenceKobo, 'Not counted yet')}`,
    `Card difference: ${difference(figures.cardDifferenceKobo, 'No total entered')}`,
    `Stock loss or gain: ${wetStock(figures.wetStock)}`,
    `Expenses: ${money(approvedKobo)}${pendingKobo === '0' ? '' : `, and ${money(pendingKobo)} waiting for a decision`}`,
    `Open alerts: ${alertsText(figures.alerts)}`,
  ];
}

export interface SummaryWords {
  business: string;
  /** "Friday 1 January 2027". */
  dayText: string;
  /** "10:00 pm". */
  clock: string;
  /** When a station last synced, as people read it. */
  when: (iso: string) => string;
  link: string;
}

/** What makes the figures incomplete: shifts still open, and stations that have not synced. */
export function incomplete(overview: Overview, when: SummaryWords['when']): string[] {
  // A shift of another day that is still open is listed with today; it is not in this day's figures.
  const open = overview.shifts.filter(
    (shift) => shift.status === 'open' && shift.tradingDay === overview.tradingDay,
  );
  return [
    ...open.map(
      (shift) =>
        `${shift.stationName}: ${shift.attendantName ?? 'Unknown'}’s shift (${shift.pumps.join(', ')}) is still open.`,
    ),
    ...overview.stations
      .filter((station) => station.lateSync)
      .map(
        (station) =>
          `${station.name} has not synced since ${when(station.lastSyncedAt!)}, so its figures may be incomplete.`,
      ),
  ];
}

/** The inbox's one line. */
export function summaryLine(overview: Overview, when: SummaryWords['when']): string {
  const { totals, figures } = overview;
  const missing = incomplete(overview, when);
  return [
    `Fuel sales: ${fuelSales(totals, figures)}. Shop sales: ${money(figures.shopKobo)}.`,
    `Cash difference: ${difference(figures.cashDifferenceKobo, 'not counted yet')}.`,
    ...missing,
  ].join(' ');
}

/** The email. Several stations come after their total. */
export function summaryEmail(overview: Overview, words: SummaryWords): string {
  const missing = incomplete(overview, words.when);
  const several = overview.stations.length > 1;
  return [
    `${words.business}: daily summary`,
    overview.today
      ? `${words.dayText}, so far today (at ${words.clock})`
      : `${words.dayText}, the whole day`,
    ...(missing.length > 0 ? [['Not complete yet:', ...missing].join('\n')] : []),
    ...(several ? [['ALL STATIONS', ...lines(overview.totals, overview.figures)].join('\n')] : []),
    ...overview.stations.map((station) =>
      [station.name.toUpperCase(), ...lines(station.totals, station.figures)].join('\n'),
    ),
    `See this day in Dip Ledger: ${words.link}`,
    'You get this because you own the business. Change the time, or turn it off for yourself, under Settings.',
  ].join('\n\n');
}
