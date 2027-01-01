import {
  and,
  gte,
  inArray,
  sql,
  stockCountLines,
  stockLedger,
  type TenantTx,
} from '@dip-ledger/db';
import { lateCountCorrection, type StockEntryType } from '@dip-ledger/domain';
import { lockItems, workIn } from './stock-positions.js';
import { tradingDayAt } from '../forecourt/shifts/shift-records.js';

/** One stock-ledger entry to post (INV-01). */
export interface StockEntry {
  tenantId: string;
  stationId: string;
  productId: string;
  quantityMilli: bigint;
  entryType: StockEntryType;
  sourceId: string;
  /** On a reversal: the entry it takes back, whose time it is posted at. */
  reversesId?: string | null;
  /** On opening, count and count_correction: the stock_count_lines row. */
  countLineId?: string | null;
  occurredAt: Date;
  tradingDay: string;
}

/** The entries a count posts, or its corrections: they never call for a correction themselves. */
const COUNT_TYPES: ReadonlySet<StockEntryType> = new Set(['opening', 'count', 'count_correction']);

/**
 * Takes the station's stock lock. Ordinary entries share it; posting a count holds it alone, so an entry
 * and a count never pass each other unseen: either the count's lines see the entry, or the entry sees the
 * count's lines and is corrected (BR-MRT-05). Inside a transaction, released at its end.
 */
export async function lockStationStock(
  tx: TenantTx,
  stationIds: readonly string[],
  alone = false,
): Promise<void> {
  for (const stationId of [...new Set(stationIds)].sort())
    await tx.execute(
      alone
        ? sql`SELECT pg_advisory_xact_lock(hashtext('stock_ledger'), hashtext(${stationId}))`
        : sql`SELECT pg_advisory_xact_lock_shared(hashtext('stock_ledger'), hashtext(${stationId}))`,
    );
}

/**
 * INV-01, BR-MRT-05: posts entries to the append-only stock ledger. An entry that happened before an item's
 * line of an already posted count was counted (an offline sale that arrives late, say) would be counted
 * twice, as the counter already saw its effect: a `count_correction` puts stock at that moment back to
 * what was counted, in the same transaction. A reversal is placed at its original's time, which the
 * caller passes as `occurredAt`. Every place that moves mart stock posts through here. The running positions
 * of the items are brought up to date in the same transaction (ADR 0023); postings of the same item wait for
 * each other.
 */
export async function postStock(tx: TenantTx, entries: readonly StockEntry[]): Promise<void> {
  if (entries.length === 0) return;
  await lockStationStock(
    tx,
    entries.map((entry) => entry.stationId),
  );
  const locked = await lockItems(tx, entries[0]!.tenantId, entries);
  const posted = await add(tx, entries);
  const corrections = await countCorrections(tx, posted);
  if (corrections.length > 0) posted.push(...(await add(tx, corrections)));
  await workIn(tx, locked, posted);
}

type Posted = Awaited<ReturnType<typeof add>>[number];

function add(tx: TenantTx, entries: readonly StockEntry[]) {
  return tx
    .insert(stockLedger)
    .values(entries.map((entry) => ({ ...entry })))
    .returning({
      id: stockLedger.id,
      tenantId: stockLedger.tenantId,
      stationId: stockLedger.stationId,
      productId: stockLedger.productId,
      quantityMilli: stockLedger.quantityMilli,
      entryType: stockLedger.entryType,
      occurredAt: stockLedger.occurredAt,
    });
}

/** BR-MRT-05: what puts stock back to what was counted, for entries from before a posted count line. */
async function countCorrections(tx: TenantTx, posted: readonly Posted[]): Promise<StockEntry[]> {
  const movements = posted.filter((entry) => !COUNT_TYPES.has(entry.entryType as StockEntryType));
  if (movements.length === 0) return [];
  const earliest = new Date(Math.min(...movements.map((entry) => entry.occurredAt.getTime())));
  const lines = await tx
    .select({
      id: stockCountLines.id,
      stationId: stockCountLines.stationId,
      productId: stockCountLines.productId,
      countedAt: stockCountLines.countedAt,
    })
    .from(stockCountLines)
    .where(
      and(
        inArray(stockCountLines.stationId, [...new Set(movements.map((entry) => entry.stationId))]),
        inArray(stockCountLines.productId, [...new Set(movements.map((entry) => entry.productId))]),
        gte(stockCountLines.countedAt, earliest),
      ),
    );
  if (lines.length === 0) return [];
  const corrections: StockEntry[] = [];
  for (const entry of movements) {
    const correction = lateCountCorrection(
      lines.filter((line) => line.productId === entry.productId),
      { stationId: entry.stationId, at: entry.occurredAt, quantityMilli: entry.quantityMilli },
    );
    if (!correction) continue;
    corrections.push({
      tenantId: entry.tenantId,
      stationId: entry.stationId,
      productId: entry.productId,
      quantityMilli: correction.quantityMilli,
      entryType: 'count_correction' as const,
      sourceId: entry.id,
      countLineId: correction.countLineId,
      occurredAt: correction.at,
      tradingDay: await tradingDayAt(tx, correction.at),
    });
  }
  return corrections;
}
