import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  and,
  asc,
  deliveries,
  gte,
  inArray,
  isNotNull,
  lte,
  tanks,
  tenants,
  tradingDays,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  productDay,
  productMonth,
  reportDays,
  reportingMonths,
  shownColumns,
  tankCounts,
  tradingDayOf,
  type RecordTankDay,
  type StockRecordLayout,
  type StockRecordTable,
} from '@dip-ledger/domain';
import type { ReportColumn, ReportRow } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { tenantContext } from '../../staff/staff-access.js';
import { wetStockDays } from '../daily-figures.js';
import { reportDayText } from '../report-pdf.js';
import { ReportRegistry, type ReportBody, type ReportContext } from '../report-registry.js';
import { readLayout } from './layout.js';

/** Listed after the frame's own groups. */
export const RECORDS_GROUP = 'NMDPRA and logs';

/** One product at one station, with its tanks on each day. */
interface Stock {
  station: string;
  stationId: string;
  productId: string;
  product: string;
  unit: string;
  days: RecordTankDay[][];
  /** Tanks that wait for a shift to close, over the days. */
  waiting: number;
}

/**
 * RPT-10 (P1.7, ADR 0027): the daily stock record and the monthly product summary for NMDPRA. The figures are those of
 * the Tanks page, by product. Litres only, no money: a storekeeper may open them.
 * TODO(PRD-GAP): what does NMDPRA's own form look like? Until there is a sample: this layout, which a business changes.
 */
@Injectable()
export class StockRecordReports implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onModuleInit(): void {
    const about = {
      group: RECORDS_GROUP,
      kind: 'stock',
      features: ['forecourt.shifts'],
    } as const;
    this.registry.register({
      ...about,
      key: 'nmdpra-daily',
      title: 'Daily stock record (NMDPRA)',
      description:
        'Each product by day: opening stock, receipts with waybill and depot, sales, closing dip and variance.',
      build: (context) => this.daily(context),
    });
    this.registry.register({
      ...about,
      key: 'nmdpra-monthly',
      title: 'Monthly product summary (NMDPRA)',
      description: 'Each product over each month of the period. Choose whole months.',
      build: (context) => this.monthly(context),
    });
  }

  private read(context: ReportContext) {
    return this.db.withTenant(tenantContext(context.auth), async (tx) => ({
      layout: await readLayout(tx),
      stocks: await stocksOf(tx, context),
      receipts: await receiptsOf(tx, context),
    }));
  }

  async daily(context: ReportContext): Promise<ReportBody> {
    const { layout, stocks, receipts } = await this.read(context);
    const days = reportDays(context.from, context.to);
    const rows = days.flatMap((day, index) =>
      stocks.flatMap((stock): ReportRow[] => {
        // The station no longer kept the product that day: its only tank was archived.
        if (stock.days[index]!.length === 0) return [];
        const figures = productDay(stock.days[index]!);
        const received = receipts.get(receiptKey(stock, day)) ?? [];
        return [
          {
            station: stock.station,
            day,
            product: stock.product,
            unit: stock.unit,
            opening: text(figures.openingMilli),
            received: text(figures.receivedMilli),
            waybills: received.map((each) => each.waybillNo).join(', '),
            depots: [...new Set(received.map((each) => each.depot))].join(', '),
            moved: text(figures.movedMilli),
            sold: text(figures.soldMilli),
            closing: text(figures.closingMilli),
            variance: text(figures.varianceMilli),
            dips: figures.dips,
          },
        ];
      }),
    );
    return {
      columns: columnsOf('daily', layout, context),
      rows,
      totals: null,
      notes: [
        ...waitingNote(stocks),
        'The variance is the closing dip less opening stock, receipts and fuel moved in, plus sales and fuel moved out.',
        'A stock figure is given only when every tank of the product was dipped. "Not recorded" means no dip.',
      ],
    };
  }

  async monthly(context: ReportContext): Promise<ReportBody> {
    const { layout, stocks, receipts } = await this.read(context);
    const days = reportDays(context.from, context.to);
    const rows = reportingMonths(days, layout.monthStartDay).flatMap(({ from, to }) =>
      stocks.map((stock): ReportRow => {
        const figures = productMonth(stock.days.slice(from, to + 1));
        const deliveryCount = days
          .slice(from, to + 1)
          .reduce((sum, day) => sum + (receipts.get(receiptKey(stock, day))?.length ?? 0), 0);
        return {
          station: stock.station,
          month: `${reportDayText(days[from]!)} to ${reportDayText(days[to]!)}`,
          product: stock.product,
          unit: stock.unit,
          opening: text(figures.openingMilli),
          deliveries: String(deliveryCount),
          received: text(figures.receivedMilli),
          moved: text(figures.movedMilli),
          sold: text(figures.soldMilli),
          closing: text(figures.closingMilli),
          variance: text(figures.varianceMilli),
          noDip: String(figures.daysWithoutDip),
        };
      }),
    );
    return {
      columns: columnsOf('monthly', layout, context),
      rows,
      totals: null,
      notes: [
        ...waitingNote(stocks),
        'The variance is the sum of the days and tanks with both dips, as on the Tanks page. Days without a dip are in no variance.',
        'The opening stock is the first day’s and the closing dip the last day’s. "Not recorded" means no dip that day.',
      ],
    };
  }
}

const text = (value: bigint | null) => value?.toString() ?? null;
const receiptKey = (stock: Pick<Stock, 'stationId' | 'productId'>, day: string) =>
  `${stock.stationId} ${stock.productId} ${day}`;

function columnsOf(
  table: StockRecordTable,
  layout: StockRecordLayout,
  { stations }: ReportContext,
): ReportColumn[] {
  return [
    // One station is named above the report. Of several, the rows could not be told apart without it.
    ...(stations.length > 1 ? [{ key: 'station', label: 'Station', type: 'text' as const }] : []),
    ...shownColumns(table, layout),
  ];
}

function waitingNote(stocks: readonly Stock[]): string[] {
  const waiting = stocks.reduce((sum, stock) => sum + stock.waiting, 0);
  return waiting === 0
    ? []
    : [
        `Not final: ${waiting === 1 ? '1 tank day waits' : `${waiting} tank days wait`} for a shift to close.`,
      ];
}

async function stocksOf(
  tx: TenantTx,
  { stations, from, to }: Pick<ReportContext, 'stations' | 'from' | 'to'>,
): Promise<Stock[]> {
  const stationIds = stations.map(({ id }) => id);
  const read = await wetStockDays(tx, { stationIds, from, to });
  const [tenant] = await tx.select({ dayStart: tradingDays }).from(tenants);
  const archivedDays = new Map(
    (
      await tx
        .select({ id: tanks.id, at: tanks.archivedAt })
        .from(tanks)
        .where(and(inArray(tanks.stationId, stationIds), isNotNull(tanks.archivedAt)))
    ).map(({ id, at }) => [id, tradingDayOf(at!, tenant!.dayStart)]),
  );
  const days = reportDays(from, to);
  return stations.flatMap((station) => {
    const byProduct = new Map<string, Stock>();
    for (const tank of read.get(station.id)!) {
      const stock = byProduct.get(tank.productId) ?? {
        station: station.name,
        stationId: station.id,
        productId: tank.productId,
        product: tank.productName,
        unit: tank.unit,
        days: tank.days.map((): RecordTankDay[] => []),
        waiting: 0,
      };
      byProduct.set(tank.productId, stock);
      for (const [index, day] of tank.days.entries()) {
        stock.waiting += day.waitingShifts > 0 ? 1 : 0;
        const record: RecordTankDay = {
          tankName: tank.tankName,
          openingMilli: big(day.openingMilli),
          receivedMilli: BigInt(day.receivedMilli),
          transfersInMilli: BigInt(day.transfersInMilli),
          transfersOutMilli: BigInt(day.transfersOutMilli),
          soldMilli: BigInt(day.meterSalesMilli) + BigInt(day.bulkSalesMilli),
          closingMilli: big(day.closingMilli),
          varianceMilli: big(day.varianceMilli),
        };
        if (tankCounts(record, days[index]!, archivedDays.get(tank.tankId) ?? null))
          stock.days[index]!.push(record);
      }
    }
    return [...byProduct.values()].sort((a, b) => a.product.localeCompare(b.product));
  });
}

const big = (value: string | null) => (value === null ? null : BigInt(value));

async function receiptsOf(
  tx: TenantTx,
  { stations, from, to }: Pick<ReportContext, 'stations' | 'from' | 'to'>,
): Promise<Map<string, { waybillNo: string; depot: string }[]>> {
  const rows = await tx
    .select({
      stationId: deliveries.stationId,
      productId: deliveries.productId,
      day: deliveries.tradingDay,
      waybillNo: deliveries.waybillNo,
      depot: deliveries.depot,
    })
    .from(deliveries)
    .where(
      and(
        inArray(
          deliveries.stationId,
          stations.map(({ id }) => id),
        ),
        gte(deliveries.tradingDay, from),
        lte(deliveries.tradingDay, to),
      ),
    )
    .orderBy(asc(deliveries.dischargeEndedAt), asc(deliveries.id));
  const found = new Map<string, { waybillNo: string; depot: string }[]>();
  for (const row of rows) {
    const key = receiptKey(row, row.day);
    const same = found.get(key);
    if (same) same.push(row);
    else found.set(key, [row]);
  }
  return found;
}
