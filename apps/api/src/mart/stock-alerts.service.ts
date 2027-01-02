import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  goodsReceiptLines,
  goodsReceipts,
  inArray,
  isNull,
  products,
  productReorderLevels,
  stations,
  stockCountItems,
  stockCounts,
  stockLedger,
  stockTransferArrivalLines,
  suppliers,
  tenants,
  tradingDays,
  type SQL,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  DEFAULT_NEAR_EXPIRY_DAYS,
  DEFAULT_TRADING_DAY_START,
  dueStockDigests,
  effectiveGrant,
  isLowStock,
  nearExpiry,
  nextStockDigest,
  quantityWithUnit,
  reorderPacks,
  replayBatches,
  tradingDayOf,
  type BatchEvent,
  type Permission,
  type DayStart,
} from '@dip-ledger/domain';
import type {
  NearExpiryList,
  NearExpiryRow,
  ReorderList,
  ReorderRow,
  StockAlertSettings,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { assertInScope } from '../setup/setup-access.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { goodsOnTheWay } from './stock-levels.service.js';
import { positionOf, positionsAt } from './stock-positions.js';

/** INV-08: who hears that items are low: whoever receives goods at the station. */
const LOW_STOCK_TO: Permission = 'goods.receive';
/** INV-09: who hears of stock near expiry: whoever may write it off at the station. */
const NEAR_EXPIRY_TO: Permission = 'stock.writeoff.request';
/** A digest names this many items or batches; the rest are counted. */
const DIGEST_NAMES = 10;
const BASE_FACTOR_MILLI = 1000n;

/**
 * INV-08: the reorder list and the low-stock digest. INV-09: the batches near expiry and their digest.
 * Everything is worked out on read from the stock ledger (ADR 0021); nothing is stored but the tenant's
 * near-expiry window.
 */
@Injectable()
export class StockAlertsService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  /** INV-08: the station's items at or below their reorder level, with what to order. */
  reorder(auth: TenantAuth, stationId: string): Promise<ReorderList> {
    assertInScope(auth, 'purchase.order.create', stationId);
    // INV-05 (CTO, 29 Dec): a count is blind, so an item in an open count is left out for its counters.
    const seesCounted =
      effectiveGrant(auth.assignments, 'stock.adjustment.approve', stationId) !== null;
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertStation(tx, stationId);
      const rows = await lowStock(tx, stationId);
      const counting = seesCounted ? new Set<string>() : await beingCounted(tx, stationId);
      return {
        stationId,
        rows: rows.filter((row) => !counting.has(row.productId)),
        beingCounted: rows.filter((row) => counting.has(row.productId)).length,
      };
    });
  }

  /** INV-09: the station's batches in stock that expire within the tenant's window, or have expired. */
  nearExpiry(auth: TenantAuth, stationId: string, now = new Date()): Promise<NearExpiryList> {
    assertInScope(auth, 'purchase.order.create', stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertStation(tx, stationId);
      const { dayStart, days } = await alertSettings(tx);
      const today = tradingDayOf(now, dayStart);
      return { stationId, today, days, rows: await batchesNearExpiry(tx, stationId, today, days) };
    });
  }

  /** INV-09: every member may read the window, as /settings. */
  settings(auth: TenantAuth): Promise<StockAlertSettings> {
    return this.db.withTenant(tenantContext(auth), async (tx) => ({
      nearExpiryDays: (await alertSettings(tx)).days,
    }));
  }

  /** INV-09: company settings, audited with the old and new value. */
  updateSettings(auth: TenantAuth, input: StockAlertSettings): Promise<StockAlertSettings> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const before = (await alertSettings(tx)).days;
      if (before !== input.nearExpiryDays) {
        await tx
          .update(tenants)
          .set({ nearExpiryDays: input.nearExpiryDays, updatedAt: new Date() })
          .where(eq(tenants.id, auth.tenantId));
        await this.audit.record(tx, actorOf(auth), {
          action: 'settings.stock_alerts',
          entityType: 'tenant',
          entityId: auth.tenantId,
          before: { nearExpiryDays: before },
          after: { nearExpiryDays: input.nearExpiryDays },
        });
      }
      return { nearExpiryDays: input.nearExpiryDays };
    });
  }
}

/**
 * INV-08, INV-09: the digests, for the background job (apps/worker), which has no audit or HTTP: raised
 * from what is recorded, so nothing is missed when records sync late.
 */
@Injectable()
export class StockDigestsService {
  constructor(private readonly notifications: NotificationsService) {}

  /**
   * INV-08, INV-09: raises the digests due at `now`, at every station, and returns when the next ones fall
   * due. Each tells nobody twice (its dedupe key, by station and trading day), so it may run at any time.
   * Nothing is raised when there is nothing to say.
   */
  async check(tx: TenantTx, tenantId: string, now: Date): Promise<Date> {
    const { dayStart, days, found } = await alertSettings(tx);
    if (!found) return nextStockDigest(now, DEFAULT_TRADING_DAY_START);
    const due = dueStockDigests(now, dayStart);
    if (!due.lowStock && !due.nearExpiry) return nextStockDigest(now, dayStart);
    const live = await tx
      .select({ id: stations.id })
      .from(stations)
      .where(isNull(stations.archivedAt))
      .orderBy(asc(stations.id));
    for (const { id: stationId } of live) {
      if (due.lowStock) {
        const low = await lowStock(tx, stationId);
        if (low.length > 0)
          await this.notifications.raise(tx, {
            tenantId,
            stationId,
            type: 'stock_low',
            entityType: 'station',
            entityId: stationId,
            dedupeKey: `stock_low:${stationId}:${due.tradingDay}`,
            params: {
              tradingDay: due.tradingDay,
              count: String(low.length),
              items: listed(
                low.map((row) => `${row.productName} ${quantity(row.onHandMilli, row.unit)}`),
              ),
            },
            to: await this.notifications.holders(tx, LOW_STOCK_TO, stationId),
          });
      }
      if (due.nearExpiry) {
        const batches = await batchesNearExpiry(tx, stationId, due.tradingDay, days);
        if (batches.length > 0)
          await this.notifications.raise(tx, {
            tenantId,
            stationId,
            type: 'stock_near_expiry',
            entityType: 'station',
            entityId: stationId,
            dedupeKey: `stock_near_expiry:${stationId}:${due.tradingDay}`,
            params: {
              tradingDay: due.tradingDay,
              count: String(batches.length),
              items: listed(
                batches.map(
                  (row) =>
                    `${row.productName} ${quantity(row.remainingMilli, row.unit)} ${row.expired ? 'expired' : 'expiring'} ${row.expiresOn}`,
                ),
              ),
            },
            to: await this.notifications.holders(tx, NEAR_EXPIRY_TO, stationId),
          });
      }
    }
    return nextStockDigest(now, dayStart);
  }
}

async function assertStation(tx: TenantTx, stationId: string): Promise<void> {
  const [station] = await tx
    .select({ id: stations.id })
    .from(stations)
    .where(eq(stations.id, stationId));
  if (!station) throw new NotFoundException('No such station');
}

async function alertSettings(
  tx: TenantTx,
): Promise<{ dayStart: DayStart; days: number; found: boolean }> {
  const [tenant] = await tx
    .select({ dayStart: tradingDays, days: tenants.nearExpiryDays })
    .from(tenants);
  if (!tenant)
    return { dayStart: DEFAULT_TRADING_DAY_START, days: DEFAULT_NEAR_EXPIRY_DAYS, found: false };
  return { dayStart: tenant.dayStart, days: tenant.days, found: true };
}

/** "3 pieces", "1 piece" (CTO, 1 Jan 2027): the one helper, in packages/domain. */
function quantity(milli: string, unit: string): string {
  return quantityWithUnit(BigInt(milli), unit);
}

function listed(names: string[]): string {
  const shown = names.slice(0, DIGEST_NAMES).join(', ');
  const more = names.length - DIGEST_NAMES;
  return more > 0 ? `${shown} and ${more} more` : shown;
}

async function beingCounted(tx: TenantTx, stationId: string): Promise<Set<string>> {
  const rows = await tx
    .selectDistinct({ productId: stockCountItems.productId })
    .from(stockCountItems)
    .innerJoin(stockCounts, eq(stockCounts.id, stockCountItems.countId))
    .where(and(eq(stockCountItems.stationId, stationId), eq(stockCounts.status, 'open')));
  return new Set(rows.map((row) => row.productId));
}

/**
 * INV-08: the items with a reorder level at the station whose stock on hand is at or below it, by name.
 * The suggestion is in the pack the item was last received in there (else its base unit), rounded up to
 * whole packs. TODO(PRD-GAP): INV-08 does not say which pack an item is ordered in. Meanwhile the pack of
 * its last receipt at the station.
 * TODO(PRD-GAP): INV-08 does not say whether open purchase orders and goods on the way count towards the
 * target. Meanwhile the suggestion is from stock on hand only (as INV-08 reads), and goods on the way are
 * shown beside it.
 */
async function lowStock(tx: TenantTx, stationId: string): Promise<ReorderRow[]> {
  const levels = await tx
    .select({
      productId: products.id,
      name: products.name,
      unit: products.unit,
      levelMilli: productReorderLevels.levelMilli,
    })
    .from(productReorderLevels)
    .innerJoin(products, eq(products.id, productReorderLevels.productId))
    .where(
      and(
        eq(productReorderLevels.stationId, stationId),
        eq(products.kind, 'mart'),
        isNull(products.archivedAt),
      ),
    );
  if (levels.length === 0) return [];
  const ids = levels.map((row) => row.productId);
  const positions = await positionsAt(tx, stationId, { productIds: ids });
  const low = levels
    .map((row) => ({
      ...row,
      onHandMilli: positionOf(positions, row.productId).onHandMilli,
    }))
    .filter((row) => isLowStock(row.onHandMilli, row.levelMilli));
  if (low.length === 0) return [];
  const lastReceived = new Map(
    (
      await tx
        .selectDistinctOn([goodsReceiptLines.productId], {
          productId: goodsReceiptLines.productId,
          unitName: goodsReceiptLines.unitName,
          factorMilli: goodsReceiptLines.factorMilli,
          supplierId: goodsReceipts.supplierId,
          supplierName: suppliers.name,
        })
        .from(goodsReceiptLines)
        .innerJoin(goodsReceipts, eq(goodsReceipts.id, goodsReceiptLines.receiptId))
        .leftJoin(suppliers, eq(suppliers.id, goodsReceipts.supplierId))
        .where(
          and(
            eq(goodsReceipts.stationId, stationId),
            eq(goodsReceipts.status, 'posted'),
            inArray(
              goodsReceiptLines.productId,
              low.map((row) => row.productId),
            ),
          ),
        )
        .orderBy(
          goodsReceiptLines.productId,
          desc(goodsReceipts.receivedAt),
          desc(goodsReceiptLines.lineNo),
        )
    ).map((row) => [row.productId, row]),
  );
  const { incoming } = await goodsOnTheWay(tx, stationId);
  return low
    .map((row) => {
      const last = lastReceived.get(row.productId);
      const packFactorMilli = last && last.factorMilli > 0n ? last.factorMilli : BASE_FACTOR_MILLI;
      const target = row.levelMilli * 2n;
      const packs = reorderPacks({
        onHandMilli: row.onHandMilli,
        reorderLevelMilli: row.levelMilli,
        targetLevelMilli: null,
        packFactorMilli,
      });
      return {
        productId: row.productId,
        productName: row.name,
        unit: row.unit,
        onHandMilli: row.onHandMilli.toString(),
        reorderLevelMilli: row.levelMilli.toString(),
        targetLevelMilli: target.toString(),
        incomingMilli: (incoming.get(row.productId) ?? 0n).toString(),
        packName: last && last.factorMilli > 0n ? last.unitName : row.unit,
        packFactorMilli: packFactorMilli.toString(),
        suggestedPacks: packs.toString(),
        // A pack's factor is its size in base thousandths, so packs × factor is base thousandths.
        suggestedBaseMilli: (packs * packFactorMilli).toString(),
        lastSupplierId: last?.supplierId ?? null,
        lastSupplierName: last?.supplierName ?? null,
      };
    })
    .sort((a, b) => a.productName.toLowerCase().localeCompare(b.productName.toLowerCase()));
}

interface BatchRow {
  id: string;
  stationId: string;
  productId: string;
  type: string;
  at: Date;
  quantityMilli: bigint;
  reversesId: string | null;
  sourceId: string;
  batchNo: string | null;
  expiresOn: string | null;
  transferLineId: string | null;
}

async function batchRows(tx: TenantTx, where: SQL | undefined): Promise<BatchRow[]> {
  return tx
    .select({
      id: stockLedger.id,
      stationId: stockLedger.stationId,
      productId: stockLedger.productId,
      type: stockLedger.entryType,
      at: stockLedger.occurredAt,
      quantityMilli: stockLedger.quantityMilli,
      reversesId: stockLedger.reversesId,
      sourceId: stockLedger.sourceId,
      batchNo: goodsReceiptLines.batchNo,
      expiresOn: goodsReceiptLines.expiresOn,
      transferLineId: stockTransferArrivalLines.transferLineId,
    })
    .from(stockLedger)
    .leftJoin(
      goodsReceiptLines,
      and(eq(stockLedger.entryType, 'receipt'), eq(goodsReceiptLines.id, stockLedger.sourceId)),
    )
    .leftJoin(
      stockTransferArrivalLines,
      and(
        eq(stockLedger.entryType, 'transfer_in'),
        eq(stockTransferArrivalLines.id, stockLedger.sourceId),
      ),
    )
    .where(where);
}

/**
 * INV-09, INV-10: stock that comes back from a sending (an arrival at the other station, or a take back
 * at the sender) carries the batches that sending took, in that order, up to its quantity; anything over
 * is unbatched.
 */
function splitAsTaken(
  row: BatchRow,
  sendingId: string | null,
  replay: ReturnType<typeof replayBatches> | undefined,
): BatchEvent[] {
  const took = sendingId && replay ? (replay.taken.get(sendingId) ?? []) : [];
  const expiry = new Map(replay?.batches.map((batch) => [batch.key, batch.expiresOn]) ?? []);
  let left = row.quantityMilli;
  const split: BatchEvent[] = [];
  for (const [index, part] of took.entries()) {
    if (left <= 0n) break;
    const expiresOn = expiry.get(part.key);
    if (!expiresOn) continue;
    const quantityMilli = part.quantityMilli < left ? part.quantityMilli : left;
    split.push({
      id: `${row.id}:${index}`,
      at: row.at,
      quantityMilli,
      batch: { key: part.key, expiresOn },
    });
    left -= quantityMilli;
  }
  // A negative arrival (none is posted today) or what came over the batches sent is unbatched.
  if (left !== 0n || split.length === 0)
    split.push({ id: `${row.id}:rest`, at: row.at, quantityMilli: left });
  return split;
}

const keyOf = (batchNo: string | null, expiresOn: string) => `${batchNo ?? ''}\u0000${expiresOn}`;

/**
 * INV-09: the batch events of one station's rows. A receipt brings its batch; its reversal takes that
 * batch back, at the receipt's time (ADR 0021). An arrival by transfer brings what `arrived` says it
 * brought (the sender's batches); anything else moves unbatched stock or takes first-expiry-first.
 */
function batchEvents(
  rows: readonly BatchRow[],
  arrived: ReadonlyMap<string, BatchEvent[]> = new Map(),
): Map<string, BatchEvent[]> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const byItem = new Map<string, BatchEvent[]>();
  const push = (productId: string, event: BatchEvent) =>
    byItem.set(productId, [...(byItem.get(productId) ?? []), event]);
  for (const row of rows) {
    const split = arrived.get(row.id);
    if (split) {
      for (const event of split) push(row.productId, event);
      continue;
    }
    const reversed = row.reversesId ? byId.get(row.reversesId) : undefined;
    const source = reversed ?? row;
    push(row.productId, {
      id: row.id,
      at: reversed ? reversed.at : row.at,
      quantityMilli: row.quantityMilli,
      ...(source.expiresOn
        ? { batch: { key: keyOf(source.batchNo, source.expiresOn), expiresOn: source.expiresOn } }
        : {}),
    });
  }
  return byItem;
}

/**
 * INV-09, INV-10: the station's batches of the items that track expiry, worked out on read. What arrived
 * by transfer carries the batches the sending took (first-expiry-first at the sender), in that order, up
 * to what arrived; anything over is unbatched.
 * TODO(PRD-GAP): INV-10 says nothing of batches on a transfer. Meanwhile one step back only: what the
 * sender had itself received by transfer is unbatched at the sender for this.
 */
async function batchesNearExpiry(
  tx: TenantTx,
  stationId: string,
  today: string,
  days: number,
): Promise<NearExpiryRow[]> {
  const tracked = await tx
    .select({ id: products.id, name: products.name, unit: products.unit })
    .from(products)
    .where(
      and(eq(products.kind, 'mart'), eq(products.trackExpiry, true), isNull(products.archivedAt)),
    );
  if (tracked.length === 0) return [];
  const ids = tracked.map((item) => item.id);
  const rows = await batchRows(
    tx,
    and(eq(stockLedger.stationId, stationId), inArray(stockLedger.productId, ids)),
  );
  const arrivals = rows.filter((row) => row.type === 'transfer_in' && row.transferLineId);
  const arrived = new Map<string, BatchEvent[]>();
  if (arrivals.length > 0) {
    const lineIds = arrivals.map((row) => row.transferLineId!);
    const sendings = await tx
      .select({
        id: stockLedger.id,
        stationId: stockLedger.stationId,
        sourceId: stockLedger.sourceId,
      })
      .from(stockLedger)
      .where(
        and(eq(stockLedger.entryType, 'transfer_out'), inArray(stockLedger.sourceId, lineIds)),
      );
    const senders = [...new Set(sendings.map((row) => row.stationId))];
    const senderRows = await batchRows(
      tx,
      and(
        inArray(stockLedger.stationId, senders),
        inArray(stockLedger.productId, [...new Set(arrivals.map((row) => row.productId))]),
      ),
    );
    const replays = new Map<string, ReturnType<typeof replayBatches>>();
    for (const sender of senders) {
      const own = senderRows.filter((row) => row.stationId === sender);
      for (const [productId, events] of batchEvents(own))
        replays.set(`${sender}:${productId}`, replayBatches(events));
    }
    for (const row of arrivals) {
      const sending = sendings.find((one) => one.sourceId === row.transferLineId);
      const replay = sending ? replays.get(`${sending.stationId}:${row.productId}`) : undefined;
      arrived.set(row.id, splitAsTaken(row, sending && replay ? sending.id : null, replay));
    }
  }
  // INV-10 (CTO, 1 Jan 2027): a transfer taken back brings home the batches its sending took.
  const takenBack = rows.filter((row) => row.type === 'transfer_back');
  if (takenBack.length > 0) {
    const replays = new Map<string, ReturnType<typeof replayBatches>>();
    for (const [productId, events] of batchEvents(rows, arrived))
      replays.set(productId, replayBatches(events));
    for (const row of takenBack) {
      const sending = rows.find(
        (one) => one.type === 'transfer_out' && one.sourceId === row.sourceId,
      );
      arrived.set(row.id, splitAsTaken(row, sending?.id ?? null, replays.get(row.productId)));
    }
  }
  const names = new Map(tracked.map((item) => [item.id, item]));
  const found: NearExpiryRow[] = [];
  for (const [productId, events] of batchEvents(rows, arrived)) {
    const item = names.get(productId)!;
    for (const batch of nearExpiry(replayBatches(events).batches, today, days)) {
      const [batchNo] = batch.key.split('\u0000');
      found.push({
        productId,
        productName: item.name,
        unit: item.unit,
        batchNo: batchNo ? batchNo : null,
        expiresOn: batch.expiresOn,
        remainingMilli: batch.remainingMilli.toString(),
        expired: batch.expiresOn < today,
      });
    }
  }
  return found.sort(
    (a, b) =>
      (a.expiresOn < b.expiresOn ? -1 : a.expiresOn > b.expiresOn ? 1 : 0) ||
      a.productName.toLowerCase().localeCompare(b.productName.toLowerCase()),
  );
}
