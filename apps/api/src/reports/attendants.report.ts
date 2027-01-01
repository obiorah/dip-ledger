import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantDatabase } from '@dip-ledger/db';
import { addDayFigures, attendantPeriod, notFinalParts } from '@dip-ledger/domain';
import type { ReportColumn, ReportRow } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import { tenantContext } from '../staff/staff-access.js';
import { dailyFigures, figureNames } from './daily-figures.js';
import { ReportRegistry, type ReportBody, type ReportContext } from './report-registry.js';

const COLUMNS: ReportColumn[] = [
  { key: 'attendant', label: 'Attendant', type: 'text' },
  { key: 'stations', label: 'Station', type: 'text' },
  { key: 'shifts', label: 'Shifts', type: 'count' },
  { key: 'litres', label: 'Litres', type: 'quantity' },
  { key: 'sales', label: 'Fuel sales (₦)', type: 'naira' },
  { key: 'shortages', label: 'Shortages', type: 'count' },
  { key: 'short', label: 'Short (₦)', type: 'naira' },
  { key: 'over', label: 'Over (₦)', type: 'naira' },
  { key: 'net', label: 'Net (₦)', type: 'naira' },
];

const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n);

/** RPT-06: what each attendant sold and was short or over, in the period, from the daily figures (RPT-13). */
@Injectable()
export class AttendantsReport implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'attendants',
      title: 'Attendants',
      description:
        'Each attendant’s shifts, litres and sales, and how often and how much they were short.',
      group: 'Staff',
      kind: 'cash',
      features: ['forecourt.shifts'],
      build: (context) => this.build(context),
    });
  }

  async build({ auth, stations, from, to }: ReportContext): Promise<ReportBody> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const read = await dailyFigures(tx, { stationIds: stations.map(({ id }) => id), from, to });
      const shifts = read.flatMap((day) => day.shifts);
      const figures = attendantPeriod(shifts);
      const person = await namesOf(
        tx,
        figures.map(({ attendantId }) => attendantId),
      );
      const { products } = await figureNames(tx, {
        productIds: figures.flatMap(({ fuels }) => fuels.map(({ productId }) => productId)),
      });
      const workedAt = (attendantId: string) => {
        const ids = new Set(
          shifts
            .filter((shift) => shift.attendantId === attendantId)
            .map(({ stationId }) => stationId),
        );
        return stations
          .filter(({ id }) => ids.has(id))
          .map(({ name }) => name)
          .join(', ');
      };
      const litresOf = (fuels: (typeof figures)[number]['fuels']) =>
        sum(
          fuels
            .filter(({ productId }) => products.get(productId)?.unit === 'litre')
            .map(({ soldMilli }) => soldMilli),
        );
      const rows = figures
        .map((line): ReportRow => {
          // With no count yet there is no difference, which is not ₦0.00.
          const counted = (value: bigint | number) =>
            line.countedShifts > 0 ? value.toString() : null;
          const known = line.reportAtClose < line.shifts;
          return {
            attendant: person(line.attendantId) ?? 'Unknown',
            stations: workedAt(line.attendantId),
            shifts: String(line.shifts),
            litres: known ? litresOf(line.fuels).toString() : null,
            sales: known ? line.salesKobo.toString() : null,
            shortages: counted(line.shortages),
            short: counted(line.shortKobo),
            over: counted(line.overKobo),
            net: counted(line.netKobo),
          };
        })
        .sort((a, b) => a.attendant!.localeCompare(b.attendant!));
      type Line = (typeof figures)[number];
      const total = (lines: readonly Line[], pick: (line: Line) => bigint) =>
        lines.length === 0 ? null : sum(lines.map(pick)).toString();
      const reported = figures.filter((line) => line.reportAtClose < line.shifts);
      const counted = figures.filter((line) => line.countedShifts > 0);
      const notes = [
        'Short and over are the differences of counted shifts, with the expenses approved since. Every shortage counts, also within the limit.',
      ];
      if ([...products.values()].some(({ unit }) => unit !== 'litre'))
        notes.push(
          'Products not sold by the litre, such as LPG, are in the sales and not in the litres.',
        );
      const parts = notFinalParts(addDayFigures(read.map(({ figures: day }) => day)));
      if (parts.length > 0) notes.unshift(`Not final: ${parts.join(', ')}.`);
      return {
        columns: COLUMNS,
        rows,
        totals:
          figures.length === 0
            ? null
            : {
                attendant: 'Total',
                shifts: String(shifts.length),
                litres: total(reported, (line) => litresOf(line.fuels)),
                sales: total(reported, (line) => line.salesKobo),
                shortages: total(counted, (line) => BigInt(line.shortages)),
                short: total(counted, (line) => line.shortKobo),
                over: total(counted, (line) => line.overKobo),
                net: total(counted, (line) => line.netKobo),
              },
        notes,
      };
    });
  }
}
