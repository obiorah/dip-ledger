import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantDatabase } from '@dip-ledger/db';
import type { ReportColumn } from '@dip-ledger/contracts';
import { lodgementDaysOf } from '../../banking/lodgement-days.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { tenantContext } from '../../staff/staff-access.js';
import { ReportRegistry, type ReportBody, type ReportContext } from '../report-registry.js';
import { notFinalNotes } from './not-final.js';

const COLUMNS: ReportColumn[] = [
  { key: 'station', label: 'Station', type: 'text' },
  { key: 'day', label: 'Day', type: 'day' },
  { key: 'declared', label: 'Cash counted (₦)', type: 'naira' },
  { key: 'expenses', label: 'Expenses paid in cash (₦)', type: 'naira' },
  { key: 'toLodge', label: 'To lodge (₦)', type: 'naira' },
  { key: 'lodged', label: 'Lodged (₦)', type: 'naira' },
  { key: 'difference', label: 'Difference (₦)', type: 'naira' },
  { key: 'running', label: 'Running total (₦)', type: 'naira' },
];

/** RPT-09: the cash to lodge, what was lodged, the difference per day and the running total of each station. */
@Injectable()
export class LodgementsReport implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'cash-lodged',
      title: 'Cash to lodge and lodged',
      description: 'What each day had to take to the bank, what was lodged, and the difference.',
      group: 'Sales and cash',
      kind: 'cash',
      features: ['forecourt.shifts', 'mart.pos'],
      build: (context) => this.build(context),
    });
  }

  async build({ auth, stations, from, to, today }: ReportContext): Promise<ReportBody> {
    const days = await this.db.withTenant(tenantContext(auth), (tx) =>
      lodgementDaysOf(tx, { stationIds: stations.map((station) => station.id), from, to }),
    );
    const name = new Map(stations.map((station) => [station.id, station.name]));
    type Day = (typeof days)[number];
    const counted = (day: Day) => day.toLodgeKobo !== null;
    const either = (day: Day) => counted(day) || day.lodgementRecorded;
    // Over the days that have the figure: without one it is not recorded, never ₦0.00.
    const sum = (has: (day: Day) => boolean, of: (day: Day) => bigint) => {
      const recorded = days.filter(has);
      return recorded.length === 0
        ? null
        : recorded.reduce((total, day) => total + of(day), 0n).toString();
    };
    const begun = new Set<string>();
    return {
      columns: COLUMNS,
      rows: days.map((day) => {
        // The running total starts with the station's first day that has anything.
        if (either(day)) begun.add(day.stationId);
        return {
          station: name.get(day.stationId)!,
          day: day.tradingDay,
          declared: counted(day) ? day.declaredKobo.toString() : null,
          expenses: counted(day) ? day.cashExpensesPaidKobo.toString() : null,
          toLodge: day.toLodgeKobo?.toString() ?? null,
          lodged: day.lodgementRecorded ? day.lodgedKobo.toString() : null,
          difference: either(day) ? day.differenceKobo.toString() : null,
          running: begun.has(day.stationId) ? day.runningKobo.toString() : null,
        };
      }),
      totals:
        days.length === 0
          ? null
          : {
              station: 'Total',
              declared: sum(counted, (day) => day.declaredKobo),
              expenses: sum(counted, (day) => day.cashExpensesPaidKobo),
              toLodge: sum(counted, (day) => day.toLodgeKobo!),
              lodged: sum(
                (day) => day.lodgementRecorded,
                (day) => day.lodgedKobo,
              ),
              difference: sum(either, (day) => day.differenceKobo),
            },
      notes: [
        ...notFinalNotes(
          days.filter((day) => day.notFinal.length > 0),
          to === today,
        ),
        'A difference below zero is cash still to lodge; above zero is more lodged than was counted.',
        'The running total starts at the first day shown.',
        'Expenses paid in cash came out before the cash was counted, so they are not taken off again.',
      ],
    };
  }
}
