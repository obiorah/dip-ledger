import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { sql, type TenantDatabase, type TenantTx } from '@dip-ledger/db';
import { formatNaira, isSlowMover, SLOW_MOVER_DAYS, tradingDayOf } from '@dip-ledger/domain';
import type { ReportRow } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { stationValuation } from '../../mart/stock-levels.service.js';
import { tenantContext } from '../../staff/staff-access.js';
import { periodMoments, TENANT } from '../margin/margin-figures.js';
import { ReportRegistry, type ReportBody, type ReportContext } from '../report-registry.js';
import {
  columnsFor,
  hiddenItems,
  hiddenNote,
  itemDetails,
  showsValues,
  stockMoment,
} from './shop-access.js';

const text = (value: bigint | null | undefined) => value?.toString() ?? null;

/** RPT-08: the shop's stock at the end of the last day chosen, and what of it does not sell. */
@Injectable()
export class ShopStockReports implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onModuleInit(): void {
    const shared = { group: 'Stock', kind: 'stock', features: ['mart.pos'] } as const;
    this.registry.register({
      ...shared,
      key: 'shop-stock',
      title: 'Shop stock',
      description:
        'What is in stock at the end of a day. Owners and accountants also see its value.',
      build: (context) => this.stock(context),
    });
    this.registry.register({
      ...shared,
      key: 'slow-movers',
      title: 'Slow movers',
      description: `Shop items in stock that sold nothing for ${SLOW_MOVER_DAYS} days.`,
      build: (context) => this.slowMovers(context),
    });
  }

  /** INV-13, RPT-08: the Stock value page's figures, in the report frame. */
  private stock(context: ReportContext): Promise<ReportBody> {
    const values = showsValues(context);
    return this.db.withTenant(tenantContext(context.auth), async (tx) => {
      const until = await stockMoment(tx, context);
      const rows: ReportRow[] = [];
      let total: bigint | null = null;
      let costMissing = 0;
      let hidden = 0;
      let awayKobo = 0n;
      let awayItems = 0;
      for (const station of context.stations) {
        const { valued, away } = await stationValuation(tx, station.id, until);
        const blind = await hiddenItems(tx, context.auth, station.id);
        if ([...valued.items.values()].some(({ valueKobo }) => valueKobo !== null))
          total = (total ?? 0n) + valued.totalKobo;
        costMissing += valued.costMissing;
        awayKobo += away.totalKobo;
        awayItems += away.items.size;
        const details = await itemDetails(tx, [...valued.items.keys()]);
        for (const [productId, position] of byCategory(valued.items, details)) {
          if (blind.has(productId)) {
            hidden += 1;
            continue;
          }
          const item = details.get(productId)!;
          rows.push({
            station: station.name,
            category: item.category,
            item: item.name,
            onHand: position.onHandMilli.toString(),
            unit: item.unit,
            ...(values ? { value: text(position.valueKobo) } : {}),
          });
        }
      }
      return {
        columns: columnsFor(values, [
          { key: 'station', label: 'Station', type: 'text' },
          { key: 'category', label: 'Category', type: 'text' },
          { key: 'item', label: 'Item', type: 'text' },
          { key: 'onHand', label: 'In stock', type: 'quantity' },
          { key: 'unit', label: 'Unit', type: 'text' },
          { key: 'value', label: 'Value at average cost (₦)', type: 'naira', value: true },
        ]),
        rows,
        totals: values && rows.length > 0 ? { station: 'Total', value: text(total) } : null,
        notes: [
          atTheEnd(context),
          ...hiddenNote(hidden),
          ...(values && costMissing > 0
            ? [
                `Cost missing on ${costMissing} ${costMissing === 1 ? 'item' : 'items'}: not in the total.`,
              ]
            : []),
          ...(awayItems > 0
            ? [
                `${awayItems} ${awayItems === 1 ? 'item was' : 'items were'} on the way to another station${values ? `, worth ₦${formatNaira(awayKobo)}` : ''}: not in these figures.`,
              ]
            : []),
        ],
      };
    });
  }

  private slowMovers(context: ReportContext): Promise<ReportBody> {
    const values = showsValues(context);
    return this.db.withTenant(tenantContext(context.auth), async (tx) => {
      const until = await stockMoment(tx, context);
      const { dayStart } = await periodMoments(tx, context);
      const rows: ReportRow[] = [];
      let total: bigint | null = null;
      let hidden = 0;
      let inStock = 0;
      for (const station of context.stations) {
        const { valued } = await stationValuation(tx, station.id, until);
        inStock += [...valued.items.values()].filter(({ onHandMilli }) => onHandMilli > 0n).length;
        const last = await lastMoves(tx, station.id, until);
        const blind = await hiddenItems(tx, context.auth, station.id);
        const slow = [...valued.items].filter(([productId, { onHandMilli }]) =>
          isSlowMover({ onHandMilli, ...(last.get(productId) ?? NEVER) }, until),
        );
        const details = await itemDetails(
          tx,
          slow.map(([productId]) => productId),
        );
        const soldAt = (productId: string) => last.get(productId)?.lastSaleAt?.getTime() ?? 0;
        slow.sort(
          ([a], [b]) =>
            soldAt(a) - soldAt(b) ||
            details.get(a)!.name.localeCompare(details.get(b)!.name) ||
            a.localeCompare(b),
        );
        for (const [productId, position] of slow) {
          if (blind.has(productId)) {
            hidden += 1;
            continue;
          }
          if (position.valueKobo !== null) total = (total ?? 0n) + position.valueKobo;
          const item = details.get(productId)!;
          const sold = last.get(productId)?.lastSaleAt ?? null;
          rows.push({
            station: station.name,
            category: item.category,
            item: item.name,
            onHand: position.onHandMilli.toString(),
            unit: item.unit,
            lastSale: sold === null ? 'Never sold' : dayText(tradingDayOf(sold, dayStart)),
            ...(values ? { value: text(position.valueKobo) } : {}),
          });
        }
      }
      return {
        columns: columnsFor(values, [
          { key: 'station', label: 'Station', type: 'text' },
          { key: 'category', label: 'Category', type: 'text' },
          { key: 'item', label: 'Item', type: 'text' },
          { key: 'onHand', label: 'In stock', type: 'quantity' },
          { key: 'unit', label: 'Unit', type: 'text' },
          { key: 'lastSale', label: 'Last sale', type: 'text' },
          { key: 'value', label: 'Value at average cost (₦)', type: 'naira', value: true },
        ]),
        rows,
        totals: values && rows.length > 0 ? { station: 'Total', value: text(total) } : null,
        empty:
          inStock === 0
            ? 'No shop item was in stock.'
            : hidden > 0
              ? 'Every other item was sold in this period.'
              : 'Every item was sold in this period.',
        notes: [
          atTheEnd(context),
          `In stock and no sale in the ${SLOW_MOVER_DAYS} days before. An item that received goods in those days is not listed yet.`,
          ...hiddenNote(hidden),
        ],
      };
    });
  }
}

const NEVER = { lastSaleAt: null, lastReceivedAt: null };

const atTheEnd = ({ to, today }: ReportContext) =>
  to === today
    ? 'The stock as it is now. The first day chosen makes no difference here.'
    : `The stock at the end of ${dayText(to)}. The first day chosen makes no difference here.`;

const DAY_TEXT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const dayText = (day: string) => DAY_TEXT.format(new Date(`${day}T00:00:00Z`));

function byCategory<T>(
  items: ReadonlyMap<string, T>,
  details: ReadonlyMap<string, { name: string; category: string }>,
): [string, T][] {
  return [...items].sort(([a], [b]) => {
    const [one, two] = [details.get(a)!, details.get(b)!];
    return (
      one.category.localeCompare(two.category) ||
      one.name.localeCompare(two.name) ||
      a.localeCompare(b)
    );
  });
}

/** When each item last sold (a voided sale is none) and last came in, by a moment. */
async function lastMoves(tx: TenantTx, stationId: string, until: Date) {
  const { rows } = await tx.execute<{
    product_id: string;
    sold: string | null;
    received: string | null;
  }>(sql`
    SELECT g.product_id,
           max(g.occurred_at) FILTER (WHERE g.entry_type = 'sale')::text AS sold,
           max(g.occurred_at) FILTER (WHERE g.entry_type <> 'sale')::text AS received
      FROM stock_ledger g
     WHERE g.tenant_id = ${TENANT} AND g.station_id = ${stationId}
       AND g.entry_type IN ('sale', 'receipt', 'opening', 'transfer_in', 'drum_in')
       AND g.occurred_at <= ${until.toISOString()}::timestamptz
       AND NOT EXISTS (SELECT 1 FROM stock_ledger v WHERE v.tenant_id = g.tenant_id
                          AND v.entry_type = 'sale_void' AND v.source_id = g.source_id)
       AND NOT EXISTS (SELECT 1 FROM stock_ledger r WHERE r.tenant_id = g.tenant_id AND r.reverses_id = g.id)
     GROUP BY g.product_id`);
  return new Map(
    rows.map((row) => [
      row.product_id,
      {
        lastSaleAt: row.sold === null ? null : new Date(row.sold),
        lastReceivedAt: row.received === null ? null : new Date(row.received),
      },
    ]),
  );
}
