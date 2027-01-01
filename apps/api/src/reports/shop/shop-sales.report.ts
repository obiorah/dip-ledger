import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, eq, gte, inArray, lte, sql, tillSessions, type TenantDatabase } from '@dip-ledger/db';
import { shareOf } from '@dip-ledger/domain';
import type { ReportColumn, ReportRow } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { tenantContext } from '../../staff/staff-access.js';
import { periodTills, TENANT } from '../margin/margin-figures.js';
import { ReportRegistry, type ReportBody, type ReportContext } from '../report-registry.js';
import { itemDetails } from './shop-access.js';

const AMOUNTS: ReportColumn[] = [
  { key: 'sales', label: 'Sales (₦)', type: 'naira' },
  { key: 'vat', label: 'VAT in them (₦)', type: 'naira' },
  { key: 'share', label: 'Share of sales', type: 'share' },
];
const BY_ITEM: ReportColumn[] = [
  { key: 'station', label: 'Station', type: 'text' },
  { key: 'category', label: 'Category', type: 'text' },
  { key: 'item', label: 'Item', type: 'text' },
  { key: 'sold', label: 'Sold', type: 'quantity' },
  { key: 'unit', label: 'Unit', type: 'text' },
  ...AMOUNTS,
];
const BY_CATEGORY: ReportColumn[] = [
  { key: 'station', label: 'Station', type: 'text' },
  { key: 'category', label: 'Category', type: 'text' },
  { key: 'items', label: 'Items sold', type: 'count' },
  ...AMOUNTS,
];

interface Amounts {
  salesKobo: bigint;
  vatKobo: bigint;
}

/**
 * RPT-08: shop sales by item and by category: what was sold less what came back, at what customers paid, VAT
 * included, so the total is the tills' (RPT-13). A sale counts on its till's trading day; a voided one not at all.
 */
@Injectable()
export class ShopSalesReports implements OnModuleInit {
  constructor(
    private readonly registry: ReportRegistry,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  onModuleInit(): void {
    const shared = { group: 'Sales and cash', kind: 'cash', features: ['mart.pos'] } as const;
    this.registry.register({
      ...shared,
      key: 'shop-sales-by-item',
      title: 'Shop sales by item',
      description: 'How many of each shop item were sold, and for how much.',
      build: (context) => this.build(context, 'item'),
    });
    this.registry.register({
      ...shared,
      key: 'shop-sales-by-category',
      title: 'Shop sales by category',
      description: 'Shop sales of each category, such as drinks or snacks.',
      build: (context) => this.build(context, 'category'),
    });
  }

  private build(context: ReportContext, by: 'item' | 'category'): Promise<ReportBody> {
    const { auth, stations, from, to, today } = context;
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const sold: (Amounts & { station: string; productId: string; quantityMilli: bigint })[] = [];
      for (const station of stations) {
        const { rows } = await tx.execute<{
          product_id: string;
          quantity: string;
          sales: string;
          vat: string;
        }>(sql`
          WITH tills AS (${periodTills(station.id, { from, to })}),
          moved AS (
            SELECT l.product_id, l.base_quantity_milli AS quantity, l.net_kobo AS sales, l.vat_kobo AS vat
              FROM mart_sales s
              JOIN tills ON tills.id = s.till_session_id
              JOIN mart_sale_lines l ON l.tenant_id = s.tenant_id AND l.sale_id = s.id
             WHERE s.tenant_id = ${TENANT}
               AND NOT EXISTS (SELECT 1 FROM mart_sale_voids v WHERE v.sale_id = s.id)
            UNION ALL
            SELECT l.product_id, -l.base_quantity_milli, -l.refund_kobo, -l.vat_kobo
              FROM mart_returns r
              JOIN tills ON tills.id = r.till_session_id
              JOIN mart_return_lines l ON l.tenant_id = r.tenant_id AND l.return_id = r.id
             WHERE r.tenant_id = ${TENANT})
          SELECT product_id, sum(quantity)::text AS quantity, sum(sales)::text AS sales, sum(vat)::text AS vat
            FROM moved GROUP BY product_id`);
        for (const row of rows)
          sold.push({
            station: station.name,
            productId: row.product_id,
            quantityMilli: BigInt(row.quantity),
            salesKobo: BigInt(row.sales),
            vatKobo: BigInt(row.vat),
          });
      }
      const details = await itemDetails(
        tx,
        sold.map((line) => line.productId),
      );
      const total = sold.reduce<Amounts>(add, { salesKobo: 0n, vatKobo: 0n });
      const amounts = (of: Amounts) => ({
        sales: of.salesKobo.toString(),
        vat: of.vatKobo.toString(),
        share: shareOf(of.salesKobo, total.salesKobo)?.toString() ?? null,
      });
      const rows: ReportRow[] = [];
      for (const station of stations) {
        const own = sold
          .filter((line) => line.station === station.name)
          .map((line) => ({ ...line, ...details.get(line.productId)! }))
          .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
        if (by === 'item')
          for (const line of own)
            rows.push({
              station: station.name,
              category: line.category,
              item: line.name,
              sold: line.quantityMilli.toString(),
              unit: line.unit,
              ...amounts(line),
            });
        else
          for (const category of new Set(own.map((line) => line.category))) {
            const lines = own.filter((line) => line.category === category);
            rows.push({
              station: station.name,
              category,
              items: lines.filter((line) => line.quantityMilli !== 0n).length.toString(),
              ...amounts(lines.reduce<Amounts>(add, { salesKobo: 0n, vatKobo: 0n })),
            });
          }
      }
      const [open] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(tillSessions)
        .where(
          and(
            inArray(
              tillSessions.stationId,
              stations.map((station) => station.id),
            ),
            eq(tillSessions.status, 'open'),
            gte(tillSessions.tradingDay, from),
            lte(tillSessions.tradingDay, to),
          ),
        );
      return {
        columns: by === 'item' ? BY_ITEM : BY_CATEGORY,
        rows,
        totals: rows.length === 0 ? null : { station: 'Total', ...amounts(total) },
        notes: [
          ...(open!.count > 0
            ? [`Not final: ${open!.count} ${open!.count === 1 ? 'till' : 'tills'} still open.`]
            : to === today
              ? ['Not final: today is not over, and a late upload can still add to it.']
              : []),
          'Sales are what customers paid, VAT included, less what was refunded. Voided sales are left out.',
          ...(by === 'category' ? ['An item counts in the category it has now.'] : []),
        ],
      };
    });
  }
}

const add = (total: Amounts, line: Amounts): Amounts => ({
  salesKobo: total.salesKobo + line.salesKobo,
  vatKobo: total.vatKobo + line.vatKobo,
});
