import { and, eq, inArray, sql, stockCountItems, stockCounts, type TenantTx } from '@dip-ledger/db';
import { effectiveGrant } from '@dip-ledger/domain';
import type { ReportColumn } from '@dip-ledger/contracts';
import type { TenantAuth } from '../../common/http.js';
import { seesCosts } from '../margin/margin-access.js';
import { periodMoments } from '../margin/margin-figures.js';
import type { ReportContext } from '../report-registry.js';

/**
 * RPT-08 (CTO, 1 Jan 2027): managers and storekeepers see the stock reports without any cost or value. Someone who may
 * see costs at only some of the stations shown gets none here: they choose one station.
 */
export function showsValues({ auth, stations }: Pick<ReportContext, 'auth' | 'stations'>): boolean {
  return stations.every((station) => seesCosts(auth, station.id));
}

/** The columns without those that show a cost or value, for who may not see them: not even their headings. */
export function columnsFor(values: boolean, columns: (ReportColumn & { value?: true })[]) {
  return columns.flatMap(({ value, ...column }) => (value && !values ? [] : [column]));
}

/** The moment a stock report is for: the end of its last day, or now for today. */
export async function stockMoment(tx: TenantTx, { from, to, today, now }: ReportContext) {
  return to === today ? now : new Date((await periodMoments(tx, { from, to })).to.getTime() - 1);
}

/**
 * INV-05 (CTO, 29 Dec 2026): a count is blind. The items of a station's open counts, for someone who may not
 * approve counts there: their quantity stays hidden in reports too. Empty for who may.
 */
export async function hiddenItems(
  tx: TenantTx,
  auth: TenantAuth,
  stationId: string,
): Promise<Set<string>> {
  if (effectiveGrant(auth.assignments, 'stock.adjustment.approve', stationId)) return new Set();
  const rows = await tx
    .selectDistinct({ productId: stockCountItems.productId })
    .from(stockCountItems)
    .innerJoin(stockCounts, eq(stockCounts.id, stockCountItems.countId))
    .where(and(eq(stockCountItems.stationId, stationId), eq(stockCounts.status, 'open')));
  return new Set(rows.map((row) => row.productId));
}

export const hiddenNote = (count: number) =>
  count === 0
    ? []
    : [
        `${count} ${count === 1 ? 'item is' : 'items are'} being counted and left out: the stock shows after the count.`,
      ];

/** Items' names, units and categories, archived ones too. */
export async function itemDetails(tx: TenantTx, ids: readonly string[]) {
  const found = new Map<string, { name: string; unit: string; category: string }>();
  const all = [...new Set(ids)];
  for (let start = 0; start < all.length; start += 1000) {
    const { rows } = await tx.execute<{ id: string; name: string; unit: string; category: string }>(
      sql`SELECT p.id, p.name, p.unit, coalesce(c.name, ${NO_CATEGORY}) AS category
            FROM products p LEFT JOIN product_categories c ON c.tenant_id = p.tenant_id AND c.id = p.category_id
           WHERE ${inArray(sql`p.id`, all.slice(start, start + 1000))}`,
    );
    for (const row of rows) found.set(row.id, row);
  }
  return found;
}

export const NO_CATEGORY = 'No category';
