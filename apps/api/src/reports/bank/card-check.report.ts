import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantDatabase } from '@dip-ledger/db';
import { dayPaid, hasFigures, notFinalParts } from '@dip-ledger/domain';
import type { ReportColumn } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { tenantContext } from '../../staff/staff-access.js';
import { dailyFigures } from '../daily-figures.js';
import { ReportRegistry, type ReportBody, type ReportContext } from '../report-registry.js';
import { notFinalNotes } from './not-final.js';

const COLUMNS: ReportColumn[] = [
  { key: 'station', label: 'Station', type: 'text' },
  { key: 'day', label: 'Day', type: 'day' },
  { key: 'sales', label: 'Card sales (₦)', type: 'naira' },
  { key: 'unchecked', label: 'Not checked (₦)', type: 'naira' },
  { key: 'checked', label: 'Checked (₦)', type: 'naira' },
  { key: 'terminals', label: 'Terminal totals (₦)', type: 'naira' },
  { key: 'difference', label: 'Difference (₦)', type: 'naira' },
];

/**
 * RPT-09, BR-SHF-09: the card terminals' totals against the card sales recorded, per station and day, from the daily
 * figures, the forecourt's and the shop's. Card sales no terminal's total covers are shown as not checked.
 */
@Injectable()
export class CardCheckReport implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'card-check',
      title: 'Card sales against terminals',
      description: 'The card terminals’ totals beside the card sales recorded, by station and day.',
      group: 'Sales and cash',
      kind: 'cash',
      features: ['forecourt.shifts', 'mart.pos'],
      build: (context) => this.build(context),
    });
  }

  async build({ auth, stations, from, to, today }: ReportContext): Promise<ReportBody> {
    const read = await this.db.withTenant(tenantContext(auth), (tx) =>
      dailyFigures(tx, { stationIds: stations.map((station) => station.id), from, to }),
    );
    const order = new Map(stations.map((station, i) => [station.id, i]));
    const days = [...read]
      .sort(
        (a, b) =>
          order.get(a.stationId)! - order.get(b.stationId)! ||
          a.tradingDay.localeCompare(b.tradingDay),
      )
      .map(({ stationId, tradingDay, figures }) => {
        const { checkedKobo, differenceKobo } = figures.card;
        const sales = dayPaid(figures).card;
        return {
          stationId,
          tradingDay,
          recorded: hasFigures(figures),
          notFinal: notFinalParts(figures).length > 0,
          sales,
          unchecked: sales - checkedKobo,
          checked: checkedKobo,
          terminals: differenceKobo === null ? null : checkedKobo + differenceKobo,
          difference: differenceKobo,
        };
      });
    const sum = (of: (day: (typeof days)[number]) => bigint | null) =>
      days.reduce((total, day) => total + (of(day) ?? 0n), 0n).toString();
    const anyChecked = days.some((day) => day.difference !== null);
    return {
      columns: COLUMNS,
      rows: days.map((day) => ({
        station: stations[order.get(day.stationId)!]!.name,
        day: day.tradingDay,
        sales: day.recorded ? day.sales.toString() : null,
        unchecked: day.recorded ? day.unchecked.toString() : null,
        // Without a terminal's total nothing was checked, which is not ₦0.00 checked.
        checked: day.difference === null ? null : day.checked.toString(),
        terminals: day.terminals?.toString() ?? null,
        difference: day.difference?.toString() ?? null,
      })),
      totals: days.some((day) => day.recorded)
        ? {
            station: 'Total',
            sales: sum((day) => day.sales),
            unchecked: sum((day) => day.unchecked),
            checked: anyChecked ? sum((day) => day.checked) : null,
            terminals: anyChecked ? sum((day) => day.terminals) : null,
            difference: anyChecked ? sum((day) => day.difference) : null,
          }
        : null,
      notes: [
        ...notFinalNotes(
          days.filter((day) => day.notFinal),
          to === today,
        ),
        'The difference is the terminals’ totals less the card sales they cover.',
        'A shop till is checked when its terminals’ totals are entered at its close. A terminal the forecourt and the shop shared is checked once, for the whole day.',
      ],
    };
  }
}
