import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantDatabase } from '@dip-ledger/db';
import { reportDays, tankPeriod } from '@dip-ledger/domain';
import type { ReportColumn, ReportRow, ReportTankTrend } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { tenantContext } from '../staff/staff-access.js';
import { wetStockDays } from './daily-figures.js';
import { ReportRegistry, type ReportBody, type ReportContext } from './report-registry.js';

const STATUS_TEXT = {
  within: 'Within limit',
  gain: 'Gain beyond limit',
  loss: 'Loss beyond limit',
} as const;

/**
 * RPT-04 (WET-08, WET-12): every tank's day as the Tanks page works it out, its loss or gain over the period, and the
 * trend chart. Litres only and no costs, so a storekeeper may open it.
 */
@Injectable()
export class WetStockReport implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'wet-stock',
      title: 'Wet stock',
      description:
        'Each tank’s dips, sales and loss or gain by day, and the trend over the period.',
      group: 'Stock',
      kind: 'stock',
      features: ['forecourt.shifts'],
      build: (context) => this.build(context),
    });
  }

  async build({ auth, stations, from, to }: ReportContext): Promise<ReportBody> {
    const read = await this.db.withTenant(tenantContext(auth), (tx) =>
      wetStockDays(tx, { stationIds: stations.map(({ id }) => id), from, to }),
    );
    const days = reportDays(from, to);
    const tanks = stations.flatMap((station) =>
      read.get(station.id)!.map((tank) => ({ ...tank, station: station.name })),
    );
    const allLitres = tanks.every((tank) => tank.unit === 'litre');
    const about = (tank: (typeof tanks)[number]) => ({
      station: tank.station,
      tank: `${tank.tankName}, ${tank.productName}`,
      unit: tank.unit,
    });
    // One station is named above the report, and one unit under it: their columns only make it wide.
    const who: ReportColumn[] = [
      ...(stations.length > 1 ? [{ key: 'station', label: 'Station', type: 'text' as const }] : []),
      { key: 'tank', label: 'Tank', type: 'text' },
      ...(allLitres ? [] : [{ key: 'unit', label: 'Unit', type: 'text' as const }]),
    ];
    let idle = 0;
    const rows = days.flatMap((day, index) =>
      tanks.flatMap((tank): ReportRow[] => {
        const at = tank.days[index]!;
        const moved = BigInt(at.transfersInMilli) - BigInt(at.transfersOutMilli);
        const nothing =
          at.openingMilli === null &&
          at.closingMilli === null &&
          at.waitingShifts === 0 &&
          [
            at.receivedMilli,
            at.transfersInMilli,
            at.transfersOutMilli,
            at.meterSalesMilli,
            at.pumpTestsMilli,
          ].every((each) => each === '0');
        if (nothing) {
          idle += 1;
          return [];
        }
        return [
          {
            day,
            ...about(tank),
            opening: at.openingMilli,
            received: at.receivedMilli,
            moved: moved.toString(),
            sold: at.meterSalesMilli,
            tested: at.pumpTestsMilli,
            expected: at.expectedClosingMilli,
            closing: at.closingMilli,
            variance: at.varianceMilli,
            share: at.varianceBp,
            result: at.status ? STATUS_TEXT[at.status] : 'Dip missing',
          },
        ];
      }),
    );
    const all = tanks.flatMap((tank) => tank.days);
    const waiting = all.filter((day) => day.waitingShifts > 0).length;
    const missing = rows.filter((row) => row.variance === null).length;
    const notes = [
      ...(allLitres ? ['Every quantity is in litres.'] : []),
      'The loss or gain is the closing dip less what the books expect. Its share is of what was sold.',
      'Pump tests went back into the tank and are already out of the sales.',
    ];
    if (missing > 0)
      notes.push(
        `${missing === 1 ? '1 tank day has' : `${missing} tank days have`} a dip missing: the loss or gain is not recorded and in no total.`,
      );
    if (idle > 0) notes.push('Days on which a tank had no dip and no movement are left out.');
    if (waiting > 0)
      notes.unshift(
        `Not final: ${waiting === 1 ? '1 tank day waits' : `${waiting} tank days wait`} for a shift to close.`,
      );
    return {
      columns: [],
      rows: [],
      totals: null,
      sections: [
        {
          title: 'Each tank over the period',
          columns: [
            ...who,
            { key: 'counted', label: 'Days counted', type: 'count' },
            { key: 'beyond', label: 'Beyond limit', type: 'count' },
            { key: 'sold', label: 'Sold', type: 'quantity' },
            { key: 'gain', label: 'Gains', type: 'quantity' },
            { key: 'loss', label: 'Losses', type: 'quantity' },
            { key: 'net', label: 'Net', type: 'quantity' },
            { key: 'share', label: 'Net share', type: 'share' },
          ],
          rows: tanks.map((tank): ReportRow => {
            const period = tankPeriod(
              tank.days.map((day) => ({
                varianceMilli: day.varianceMilli === null ? null : BigInt(day.varianceMilli),
                dispensedMilli: BigInt(day.meterSalesMilli) + BigInt(day.bulkSalesMilli),
                status: day.status,
              })),
            );
            const counted = (value: bigint) => (period.daysCounted ? value.toString() : null);
            return {
              ...about(tank),
              counted: String(period.daysCounted),
              beyond: String(period.daysBeyondLimit),
              sold: counted(period.dispensedMilli),
              gain: counted(period.gainMilli),
              loss: counted(period.lossMilli),
              net: period.netMilli?.toString() ?? null,
              share: period.netBp?.toString() ?? null,
            };
          }),
          totals: null,
          empty: 'No tank is set up yet.',
        },
        {
          title: 'Each tank by day',
          columns: [
            { key: 'day', label: 'Day', type: 'day' },
            ...who,
            { key: 'opening', label: 'Opening dip', type: 'quantity' },
            { key: 'received', label: 'Received', type: 'quantity' },
            { key: 'moved', label: 'Moved in less out', type: 'quantity' },
            { key: 'sold', label: 'Sold', type: 'quantity' },
            { key: 'tested', label: 'Pump tests', type: 'quantity' },
            { key: 'expected', label: 'Expected', type: 'quantity' },
            { key: 'closing', label: 'Closing dip', type: 'quantity' },
            { key: 'variance', label: 'Loss or gain', type: 'quantity' },
            { key: 'share', label: 'Share', type: 'share' },
            { key: 'result', label: 'Result', type: 'text' },
          ],
          rows,
          totals: null,
          empty: 'No dip or movement was recorded for these days.',
        },
      ],
      // One day is no trend.
      ...(days.length > 1
        ? {
            trends: tanks.map((tank): ReportTankTrend => ({
              tankId: tank.tankId,
              tankName: stations.length > 1 ? `${tank.station}, ${tank.tankName}` : tank.tankName,
              productName: tank.productName,
              unit: tank.unit,
              toleranceBp: tank.toleranceBp,
              days: tank.days.map((day, index) => ({
                tradingDay: days[index]!,
                varianceMilli: day.varianceMilli,
                varianceBp: day.varianceBp,
                status: day.status,
                final: day.final,
              })),
            })),
          }
        : {}),
      notes,
    };
  }
}
