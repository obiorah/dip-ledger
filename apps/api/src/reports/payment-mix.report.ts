import { Injectable, type OnModuleInit } from '@nestjs/common';
import { addPayments, paymentMix, reportDays, type PaymentAmounts } from '@dip-ledger/domain';
import type { ReportColumn, ReportRow } from '@dip-ledger/contracts';
import { OverviewService } from './overview.service.js';
import { ReportRegistry, type ReportBody, type ReportContext } from './report-registry.js';

const COLUMNS: ReportColumn[] = [
  { key: 'day', label: 'Day', type: 'day' },
  { key: 'station', label: 'Station', type: 'text' },
  { key: 'cash', label: 'Cash (₦)', type: 'naira' },
  { key: 'card', label: 'Card (₦)', type: 'naira' },
  { key: 'transfer', label: 'Transfer (₦)', type: 'naira' },
  { key: 'account', label: 'Account (₦)', type: 'naira' },
  { key: 'total', label: 'Total (₦)', type: 'naira' },
  { key: 'cashShare', label: 'Cash share', type: 'share' },
  { key: 'cardShare', label: 'Card share', type: 'share' },
  { key: 'transferShare', label: 'Transfer share', type: 'share' },
];

const text = (value: bigint | null) => (value === null ? null : value.toString());

function line(paid: PaymentAmounts): Omit<ReportRow, 'day' | 'station'> {
  const mix = paymentMix(paid);
  return {
    cash: text(mix.cashKobo),
    card: text(mix.cardKobo),
    transfer: text(mix.transferKobo),
    // TODO(PRD-GAP): account (credit) sales come with customer accounts in P2.6; until then not recorded.
    account: null,
    total: text(mix.totalKobo),
    cashShare: text(mix.cashShare),
    cardShare: text(mix.cardShare),
    transferShare: text(mix.transferShare),
  };
}

/**
 * RPT-07: how customers paid, by station and day. It reads the day's figures as Home does (OverviewService), so
 * the two agree to the kobo. A station and day without a shift is "Not recorded", never ₦0.00.
 *
 * TODO(P1.7 PR 2): read RPT-13's daily figures, which bring the mart and shop tills in too.
 */
@Injectable()
export class PaymentMixReport implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    private readonly overview: OverviewService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: 'payment-mix',
      title: 'Payment mix',
      description: 'Cash, card, transfer and account sales and their shares, by station and day.',
      group: 'Sales and cash',
      kind: 'cash',
      features: ['forecourt.shifts'],
      build: (context) => this.build(context),
    });
  }

  async build({ auth, stations, from, to, today, now }: ReportContext): Promise<ReportBody> {
    const chosen = new Set(stations.map((station) => station.id));
    const rows: ReportRow[] = [];
    const recorded: PaymentAmounts[] = [];
    let open = 0;
    let waiting = 0;
    for (const day of reportDays(from, to)) {
      const overview = await this.overview.day(auth, day, now);
      for (const station of overview.stations) {
        if (!chosen.has(station.stationId)) continue;
        const { totals } = station;
        open += totals.openShifts;
        waiting += totals.waitingShifts;
        const hasFigures =
          totals.countedShifts + totals.waitingShifts + totals.openShifts - totals.reportAtClose >
          0;
        if (!hasFigures) {
          rows.push({
            day,
            station: station.name,
            ...Object.fromEntries(COLUMNS.slice(2).map((column) => [column.key, null])),
          });
          continue;
        }
        const paid = {
          cashKobo: BigInt(totals.paid.cashKobo),
          cardKobo: BigInt(totals.paid.cardKobo),
          transferKobo: BigInt(totals.paid.transferKobo),
        };
        recorded.push(paid);
        rows.push({ day, station: station.name, ...line(paid) });
      }
    }
    const notes = [
      'Forecourt shifts only for now: mart and shop sales join this report with the daily figures.',
      'Account sales come with customer accounts; until then they are not recorded.',
    ];
    if (open + waiting > 0 || to === today) {
      const parts = [
        open > 0 ? `${open} shift${open === 1 ? '' : 's'} open` : null,
        waiting > 0 ? `${waiting} waiting for approval` : null,
      ].filter(Boolean);
      notes.unshift(
        parts.length > 0
          ? `Not final: ${parts.join(', ')}.`
          : 'Not final: today is not over, and a late upload can still add to it.',
      );
    }
    return {
      columns: COLUMNS,
      rows,
      totals: recorded.length === 0 ? null : { station: 'Total', ...line(addPayments(recorded)) },
      notes,
    };
  }
}
