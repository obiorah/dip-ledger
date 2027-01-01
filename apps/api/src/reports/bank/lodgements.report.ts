import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantDatabase } from '@dip-ledger/db';
import type { ReportColumn, ReportRow } from '@dip-ledger/contracts';
import { lodgementDaysOf, runningTotals } from '../../banking/lodgement-days.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { tenantContext } from '../../staff/staff-access.js';
import { reportDayText } from '../report-pdf.js';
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
    const stationIds = stations.map((station) => station.id);
    const { days, totals } = await this.db.withTenant(tenantContext(auth), async (tx) => {
      const totals = await runningTotals(tx, { stationIds, from });
      return { totals, days: await lodgementDaysOf(tx, { stationIds, from, to }, totals) };
    });
    const name = new Map(stations.map((station) => [station.id, station.name]));
    const broughtForward = new Map(
      totals.flatMap(({ stationId, broughtForwardKobo }) =>
        broughtForwardKobo === null ? [] : [[stationId, broughtForwardKobo] as const],
      ),
    );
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
    return {
      columns: COLUMNS,
      rows: days.flatMap((day): ReportRow[] => {
        const before = day.tradingDay === from ? broughtForward.get(day.stationId) : undefined;
        const line: ReportRow = {
          station: name.get(day.stationId)!,
          day: day.tradingDay,
          declared: counted(day) ? day.declaredKobo.toString() : null,
          expenses: counted(day) ? day.cashExpensesPaidKobo.toString() : null,
          toLodge: day.toLodgeKobo?.toString() ?? null,
          lodged: day.lodgementRecorded ? day.lodgedKobo.toString() : null,
          difference: either(day) ? day.differenceKobo.toString() : null,
          // Left out, a cell is blank: there is no total before the start day.
          ...(day.runningKobo === null ? {} : { running: day.runningKobo.toString() }),
        };
        return before === undefined
          ? [line]
          : [
              {
                station: `${name.get(day.stationId)!}: brought forward`,
                running: before.toString(),
              },
              line,
            ];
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
        startNote(totals.map((total) => ({ name: name.get(total.stationId)!, ...total }))),
        '"Brought forward" is the running total at the end of the day before this period.',
        'Expenses paid in cash came out before the cash was counted, so they are not taken off again.',
      ],
    };
  }
}

/** One sentence, also for a business of many stations. */
function startNote(totals: readonly { name: string; startDay: string | null }[]): string {
  const starts = totals.map(({ name, startDay }) =>
    startDay === null ? `${name} (no lodgement yet)` : `${name} on ${reportDayText(startDay)}`,
  );
  return `The running total starts at the first day a lodgement is for, or a later day the owner chose: ${starts.join(', ')}.`;
}
