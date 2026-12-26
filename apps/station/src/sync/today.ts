import {
  dayTotals,
  litresSplit,
  rungUp,
  tradingDayOf,
  type DayTotals,
  type ShiftFigures,
} from '@dip-ledger/domain';
import type { ReportState } from './reports';
import type { NozzleState, ShiftState } from './shifts';

// NFR-16, NFR-03 (station redesign, Home): "Today so far" adds up what this phone holds for the trading day,
// with the same sum as the web's overview (RPT-01): closed and waiting shifts from their reports, open shifts
// from their sales. A preview: the server's figures win.

export interface TodaySoFar extends DayTotals {
  /** Every fuel sold in litres, as the web's litres card. */
  litresMilli: bigint;
}

/** What an open or waiting shift has rung up, voided sales left out. */
function rungUpOf(shift: ShiftState) {
  return rungUp(shift.sales.filter((sale) => !sale.voided));
}

export function todaySoFar({
  day,
  dayStart,
  shifts,
  reports,
  nozzles,
}: {
  /** The trading day, such as "2026-12-26". */
  day: string;
  /** BR-NUM-04: when the trading day starts, such as "06:00". */
  dayStart: string;
  shifts: readonly ShiftState[];
  reports: readonly ReportState[];
  nozzles: readonly NozzleState[];
}): TodaySoFar {
  const nozzleById = new Map(nozzles.map((nozzle) => [nozzle.id, nozzle]));
  const units = new Map<string, string>();
  for (const nozzle of nozzles) units.set(nozzle.productId, nozzle.unit);
  const figures: ShiftFigures[] = [];
  const reported = new Set<string>();

  for (const report of reports) {
    if (report.tradingDay !== day) continue;
    reported.add(report.shiftId);
    const last = report.counts.at(-1)!;
    figures.push({
      status: report.status,
      salesKobo: report.nozzles.reduce((sum, nozzle) => sum + nozzle.valueKobo, 0n),
      varianceKobo: last.varianceKobo,
      cardKobo: last.cardKobo,
      transferKobo: last.transferKobo,
      fuels: report.nozzles.map((nozzle) => {
        // A nozzle archived since keeps its product by name, so its litres still count.
        const productId = nozzleById.get(nozzle.nozzleId)?.productId ?? nozzle.productName;
        if (!units.has(productId)) units.set(productId, nozzle.unit);
        return { productId, soldMilli: nozzle.soldMilli, valueKobo: nozzle.valueKobo };
      }),
    });
  }

  for (const shift of shifts) {
    if (reported.has(shift.id)) continue;
    const carried = tradingDayOf(shift.openedAt, dayStart) !== day;
    // A closing made on this phone whose report has not come down yet: what was counted here.
    if (shift.status === 'pending_approval') {
      if (carried) continue;
      const last = shift.counts.at(-1);
      const sold = rungUpOf(shift);
      figures.push({
        status: 'pending_approval',
        salesKobo: last?.expectedSalesKobo ?? sold.salesKobo,
        varianceKobo: last?.varianceKobo ?? null,
        cardKobo: last?.cardKobo ?? sold.cardKobo,
        transferKobo: last?.transferKobo ?? sold.transferKobo,
        fuels: shift.mode === 'per_transaction' ? sold.byProduct : [],
      });
      continue;
    }
    const totals = shift.mode !== 'per_transaction';
    const sold = rungUpOf(shift);
    figures.push({
      status: 'open',
      carried,
      // An open shift recorded as totals has no sales until it closes: it reports at close.
      salesKobo: totals ? null : sold.salesKobo,
      varianceKobo: null,
      cardKobo: sold.cardKobo,
      transferKobo: sold.transferKobo,
      fuels: sold.byProduct,
    });
  }

  const totals = dayTotals(figures);
  const { litresMilli } = litresSplit(
    totals.fuels.map((fuel) => ({
      name: fuel.productId,
      presetKey: null,
      unit: units.get(fuel.productId) ?? 'litre',
      soldMilli: fuel.soldMilli,
    })),
  );
  return { ...totals, litresMilli };
}
