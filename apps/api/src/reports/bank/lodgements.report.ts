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
    const sum = (of: (day: (typeof days)[number]) => bigint) =>
      days.reduce((total, day) => total + of(day), 0n).toString();
    return {
      columns: COLUMNS,
      rows: days.map((day) => {
        const counted = day.toLodgeKobo !== null;
        return {
          station: name.get(day.stationId)!,
          day: day.tradingDay,
          declared: counted ? day.declaredKobo.toString() : null,
          expenses: counted ? day.cashExpensesPaidKobo.toString() : null,
          toLodge: day.toLodgeKobo?.toString() ?? null,
          lodged: day.lodgedKobo.toString(),
          difference: day.differenceKobo.toString(),
          running: day.runningKobo.toString(),
        };
      }),
      totals:
        days.length === 0
          ? null
          : {
              station: 'Total',
              declared: sum((day) => day.declaredKobo),
              expenses: sum((day) => day.cashExpensesPaidKobo),
              toLodge: sum((day) => day.toLodgeKobo ?? 0n),
              lodged: sum((day) => day.lodgedKobo),
              difference: sum((day) => day.differenceKobo),
              running: null,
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
