import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { TenantDatabase } from '@dip-ledger/db';
import {
  addDayFigures,
  addPayments,
  dayPaid,
  hasFigures,
  notFinalParts,
  paymentMix,
  type PaymentAmounts,
} from '@dip-ledger/domain';
import type { ReportColumn, ReportRow } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { tenantContext } from '../staff/staff-access.js';
import { dailyFigures } from './daily-figures.js';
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
 * RPT-07: how customers paid, by station and day: the day's fuel and its mart and forecourt tills, from the daily
 * figures (RPT-13), so it agrees with every other report to the kobo. A station and day without a shift or a till
 * is "Not recorded", never ₦0.00.
 */
@Injectable()
export class PaymentMixReport implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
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

  async build({ auth, stations, from, to, today }: ReportContext): Promise<ReportBody> {
    const read = await this.db.withTenant(tenantContext(auth), (tx) =>
      dailyFigures(tx, { stationIds: stations.map((station) => station.id), from, to }),
    );
    const name = new Map(stations.map((station) => [station.id, station.name]));
    // By day, then by station as they are listed.
    const ordered = [...read].sort((a, b) => a.tradingDay.localeCompare(b.tradingDay));
    const recorded: PaymentAmounts[] = [];
    const rows = ordered.map(({ stationId, tradingDay, figures }): ReportRow => {
      const about = { day: tradingDay, station: name.get(stationId)! };
      if (!hasFigures(figures))
        return {
          ...about,
          ...Object.fromEntries(COLUMNS.slice(2).map((column) => [column.key, null])),
        };
      const { cash, card, transfer } = dayPaid(figures);
      const paid = { cashKobo: cash, cardKobo: card, transferKobo: transfer };
      recorded.push(paid);
      return { ...about, ...line(paid) };
    });
    const notes = [
      'Fuel and shop sales together; what the shop gave back is taken off.',
      'Account sales come with customer accounts; until then they are not recorded.',
    ];
    const parts = notFinalParts(addDayFigures(read.map(({ figures }) => figures)));
    if (parts.length > 0) notes.unshift(`Not final: ${parts.join(', ')}.`);
    else if (to === today)
      notes.unshift('Not final: today is not over, and a late upload can still add to it.');
    return {
      columns: COLUMNS,
      rows,
      totals: recorded.length === 0 ? null : { station: 'Total', ...line(addPayments(recorded)) },
      notes,
    };
  }
}
