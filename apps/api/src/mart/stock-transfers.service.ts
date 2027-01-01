import { Inject, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  or,
  products,
  stations,
  stockTransferArrivalLines,
  stockTransferArrivals,
  stockTransferLines,
  stockTransferTakeBacks,
  stockTransfers,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  effectiveGrant,
  quantityWithUnit,
  transferArrivalStatus,
  transferDifferences,
  type StockTransferStatus,
} from '@dip-ledger/domain';
import type {
  StockTransferArrivalInput,
  StockTransferInput,
  StockTransferRow,
  StockTransferTakeBackInput,
  SyncUploadEntry,
} from '@dip-ledger/contracts';
import { stockTransferArrivalUpload, stockTransferUpload } from '@dip-ledger/contracts';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { namesOf, newRecord, tradingDayAt } from '../forecourt/shifts/shift-records.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { assertActiveStation, assertInScope, plain, refuse } from '../setup/setup-access.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../sync/sync-handlers.js';
import { postStock } from './stock-ledger.js';

type Transfer = typeof stockTransfers.$inferSelect;

const TRANSFER = 'stock.transfer' as const;
/**
 * INV-10 (CTO, 1 Jan 2027): who hears of a difference at each station: the managers, read as those who both
 * send shop stock there and decide its stock adjustments. An accountant decides adjustments but does not
 * move stock, so gets no notice.
 */
const ALERTS_TO = ['stock.adjustment.approve', TRANSFER] as const;

/** What a new transfer is made of, from the back office or a phone. */
interface NewTransfer {
  id: string;
  tenantId: string;
  stationId: string;
  toStationId: string;
  note: string | null;
  lines: { productId: string; quantityMilli: bigint }[];
  sentAt: Date;
  sentBy: string;
  deviceId: string | null;
}

/** What an arrival is made of, at the receiving station. */
interface NewArrival {
  id: string;
  tenantId: string;
  stationId: string;
  transferId: string;
  note: string | null;
  lines: { lineId: string; receivedMilli: bigint }[];
  arrivedAt: Date;
  receivedBy: string;
  deviceId: string | null;
}

/** A refusal that a phone's upload keeps in "needs attention" and the back office shows (DEV-09). */
class TransferRefusal extends SyncRejection {}

/**
 * INV-10: shop stock sent from one station of the business to another. Stock leaves the sender when it is
 * sent and enters the receiver when it arrives, at the sender's average cost when it left (ADR 0021, point
 * 5); until then it is on the way, shown at both stations. What arrived is recorded line by line; when it
 * differs from what was sent, the transfer is "received with differences" and both stations' managers are
 * told. Sending needs stock.transfer at the sender, recording the arrival stock.transfer at the receiver.
 */
@Injectable()
export class StockTransfersService implements OnModuleInit {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    // INV-10: sent from a phone, at its station, offline.
    this.handlers.register('stock_transfers', {
      permission: TRANSFER,
      entitlement: 'mart.pos',
      apply: (tx, entry, context) => this.sendFromDevice(tx, entry, context),
    });
    // INV-10: received on the receiving station's phone, offline.
    this.handlers.register('stock_transfer_arrivals', {
      permission: TRANSFER,
      entitlement: 'mart.pos',
      apply: (tx, entry, context) => this.arriveFromDevice(tx, entry, context),
    });
  }

  /** INV-10: stock sent from the back office, leaving now. */
  send(auth: TenantAuth, input: StockTransferInput): Promise<StockTransferRow> {
    assertInScope(auth, TRANSFER, input.stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [existing] = await tx
        .select()
        .from(stockTransfers)
        .where(eq(stockTransfers.id, input.id));
      if (existing) {
        if (existing.stationId !== input.stationId) refuse('DUPLICATE_ID', 'This id is taken');
        return this.row(tx, auth, existing);
      }
      const made = await this.create(
        tx,
        {
          id: input.id,
          tenantId: auth.tenantId,
          stationId: input.stationId,
          toStationId: input.toStationId,
          note: input.note,
          lines: input.lines.map((line) => ({
            productId: line.productId,
            quantityMilli: BigInt(line.quantityMilli),
          })),
          sentAt: new Date(),
          sentBy: auth.userId,
          deviceId: null,
        },
        actorOf(auth),
      ).catch(asRefusal);
      return this.row(tx, auth, made);
    });
  }

  /** INV-10: its arrival recorded in the receiving station's back office, arriving now. */
  arrive(
    auth: TenantAuth,
    id: string,
    input: StockTransferArrivalInput,
  ): Promise<StockTransferRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const transfer = await this.load(tx, id, true);
      if (!mayView(auth, transfer)) throw new NotFoundException('No such transfer');
      assertInScope(auth, TRANSFER, transfer.toStationId);
      const [already] = await tx
        .select({ id: stockTransferArrivals.id })
        .from(stockTransferArrivals)
        .where(eq(stockTransferArrivals.id, input.id));
      if (!already)
        await this.receive(
          tx,
          {
            id: input.id,
            tenantId: auth.tenantId,
            stationId: transfer.toStationId,
            transferId: id,
            note: input.note,
            lines: input.lines.map((line) => ({
              lineId: line.lineId,
              receivedMilli: BigInt(line.receivedMilli),
            })),
            arrivedAt: new Date(),
            receivedBy: auth.userId,
            deviceId: null,
          },
          actorOf(auth),
        ).catch(asRefusal);
      return this.row(tx, auth, await this.load(tx, id));
    });
  }

  /**
   * INV-10 (CTO, 1 Jan 2027): a transfer sent by mistake, taken back by someone with stock.transfer at the
   * sending station while it is still on the way. The goods come back to the sender through the same
   * posting path, as a `transfer_back` entry per line dated now: a count in between still stands, and the
   * cost is the one the goods left with (the replay takes it from the sending). Nothing is edited or
   * deleted; the status becomes "Taken back", and the take back is audited in the same transaction.
   * Taking back and arriving both lock the transfer: whichever comes second is told why it cannot.
   * TODO(PRD-GAP): the PRD names no way to cancel a transfer.
   */
  takeBack(
    auth: TenantAuth,
    id: string,
    input: StockTransferTakeBackInput,
  ): Promise<StockTransferRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const transfer = await this.load(tx, id, true);
      if (!mayView(auth, transfer)) throw new NotFoundException('No such transfer');
      assertInScope(auth, TRANSFER, transfer.stationId);
      if (transfer.status === 'taken_back')
        refuse('TRANSFER_TAKEN_BACK', 'This transfer is already taken back');
      if (transfer.status !== 'sent')
        refuse(
          'TRANSFER_ARRIVED',
          'The goods have arrived at the other station, so this transfer can no longer be taken back',
        );
      const takenBackAt = new Date();
      const tradingDay = await tradingDayAt(tx, takenBackAt);
      await tx.insert(stockTransferTakeBacks).values({
        tenantId: transfer.tenantId,
        stationId: transfer.stationId,
        transferId: transfer.id,
        reason: input.reason,
        takenBackAt,
        takenBackBy: auth.userId,
        tradingDay,
      });
      const lines = await tx
        .select()
        .from(stockTransferLines)
        .where(eq(stockTransferLines.transferId, transfer.id))
        .orderBy(asc(stockTransferLines.lineNo));
      await postStock(
        tx,
        lines.map((line) => ({
          tenantId: transfer.tenantId,
          stationId: transfer.stationId,
          productId: line.productId,
          quantityMilli: line.quantityMilli,
          entryType: 'transfer_back' as const,
          sourceId: line.id,
          occurredAt: takenBackAt,
          tradingDay,
        })),
      );
      await tx
        .update(stockTransfers)
        .set({ status: 'taken_back' })
        .where(and(eq(stockTransfers.id, transfer.id), eq(stockTransfers.status, 'sent')));
      await this.audit.record(tx, actorOf(auth), {
        action: 'stock_transfer.take_back',
        entityType: 'stock_transfer',
        entityId: transfer.id,
        stationId: transfer.stationId,
        before: { status: transfer.status },
        after: plain({
          status: 'taken_back',
          lines: lines.map((line) => ({
            productId: line.productId,
            quantityMilli: line.quantityMilli,
          })),
        }),
        reason: input.reason,
      });
      return this.row(tx, auth, await this.load(tx, id));
    });
  }

  /** INV-10: the station's transfers, sent from it or to it, newest first. */
  list(
    auth: TenantAuth,
    stationId: string,
    status: StockTransferStatus | undefined,
  ): Promise<StockTransferRow[]> {
    assertInScope(auth, TRANSFER, stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, stationId));
      if (!station) throw new NotFoundException('No such station');
      const found = await tx
        .select()
        .from(stockTransfers)
        .where(
          and(
            or(eq(stockTransfers.stationId, stationId), eq(stockTransfers.toStationId, stationId)),
            status ? eq(stockTransfers.status, status) : undefined,
          ),
        )
        .orderBy(desc(stockTransfers.sentAt), desc(stockTransfers.id))
        .limit(200);
      return this.rows(tx, auth, found);
    });
  }

  get(auth: TenantAuth, id: string): Promise<StockTransferRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const transfer = await this.load(tx, id);
      if (!mayView(auth, transfer)) throw new NotFoundException('No such transfer');
      return this.row(tx, auth, transfer);
    });
  }

  /** INV-10: the business's other open stations, by name only, that the station may send to. */
  destinations(auth: TenantAuth, stationId: string): Promise<{ id: string; name: string }[]> {
    assertInScope(auth, TRANSFER, stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertActiveStation(tx, stationId);
      return tx
        .select({ id: stations.id, name: stations.name })
        .from(stations)
        .where(and(ne(stations.id, stationId), isNull(stations.archivedAt)))
        .orderBy(asc(stations.name));
    });
  }

  // -------------------------------------------------------------------------------------------------

  /** INV-10: sent from a phone at its station, when the phone made it (DEV-03). */
  private async sendFromDevice(
    tx: TenantTx,
    entry: SyncUploadEntry,
    context: SyncContext,
  ): Promise<void> {
    const upload = newRecord(entry, stockTransferUpload);
    const [existing] = await tx
      .select({ id: stockTransfers.id })
      .from(stockTransfers)
      .where(eq(stockTransfers.id, entry.id));
    if (existing) return;
    await this.create(
      tx,
      {
        id: entry.id,
        tenantId: context.tenantId,
        stationId: context.stationId,
        toStationId: upload.to_station_id,
        note: upload.note,
        lines: upload.lines.map((line) => ({
          productId: line.productId,
          quantityMilli: BigInt(line.quantityMilli),
        })),
        sentAt: context.deviceAt,
        sentBy: context.userId,
        deviceId: context.deviceId,
      },
      auditActorFor(context),
    );
  }

  /** INV-10: received on the receiving station's phone, when the phone recorded it (DEV-03). */
  private async arriveFromDevice(
    tx: TenantTx,
    entry: SyncUploadEntry,
    context: SyncContext,
  ): Promise<void> {
    const upload = newRecord(entry, stockTransferArrivalUpload);
    const [existing] = await tx
      .select({ id: stockTransferArrivals.id })
      .from(stockTransferArrivals)
      .where(eq(stockTransferArrivals.id, entry.id));
    if (existing) return;
    const transfer = await this.load(tx, upload.transfer_id, true).catch(() => {
      throw new TransferRefusal('NO_SUCH_TRANSFER', 'This transfer is not known');
    });
    if (transfer.toStationId !== context.stationId)
      throw new TransferRefusal('NOT_THIS_STATION', 'This transfer goes to another station');
    await this.receive(
      tx,
      {
        id: entry.id,
        tenantId: context.tenantId,
        stationId: context.stationId,
        transferId: transfer.id,
        note: upload.note,
        lines: upload.lines.map((line) => ({
          lineId: line.lineId,
          receivedMilli: BigInt(line.receivedMilli),
        })),
        arrivedAt: context.deviceAt,
        receivedBy: context.userId,
        deviceId: context.deviceId,
      },
      auditActorFor(context),
    );
  }

  /** Makes the transfer and its lines, takes the stock out of the sender dated when it left, audits. */
  private async create(tx: TenantTx, input: NewTransfer, actor: AuditActor): Promise<Transfer> {
    await assertActiveStation(tx, input.stationId);
    if (input.toStationId === input.stationId)
      throw new TransferRefusal('SAME_STATION', 'Choose another station to send to');
    const [to] = await tx
      .select({ id: stations.id, archivedAt: stations.archivedAt })
      .from(stations)
      .where(eq(stations.id, input.toStationId));
    if (!to || to.archivedAt)
      throw new TransferRefusal('NO_SUCH_STATION', 'The station to send to is not open');
    const productIds = input.lines.map((line) => line.productId);
    const items = await tx
      .select({ id: products.id, kind: products.kind })
      .from(products)
      .where(inArray(products.id, productIds));
    const shopItems = new Set(items.filter((item) => item.kind === 'mart').map((item) => item.id));
    if (productIds.some((productId) => !shopItems.has(productId)))
      throw new TransferRefusal('NO_SUCH_ITEM', 'An item of this transfer is not a shop item');
    const tradingDay = await tradingDayAt(tx, input.sentAt);
    const [made] = await tx
      .insert(stockTransfers)
      .values({
        id: input.id,
        tenantId: input.tenantId,
        stationId: input.stationId,
        toStationId: input.toStationId,
        status: 'sent',
        note: input.note,
        sentAt: input.sentAt,
        sentBy: input.sentBy,
        tradingDay,
        deviceId: input.deviceId,
      })
      .returning();
    const lines = await tx
      .insert(stockTransferLines)
      .values(
        input.lines.map((line, index) => ({
          tenantId: input.tenantId,
          stationId: input.stationId,
          transferId: input.id,
          lineNo: index + 1,
          productId: line.productId,
          quantityMilli: line.quantityMilli,
        })),
      )
      .returning();
    // A sale is never blocked by stock, and neither is a transfer: the sender may go below zero.
    await postStock(
      tx,
      lines.map((line) => ({
        tenantId: input.tenantId,
        stationId: input.stationId,
        productId: line.productId,
        quantityMilli: -line.quantityMilli,
        entryType: 'transfer_out' as const,
        sourceId: line.id,
        occurredAt: input.sentAt,
        tradingDay,
      })),
    );
    await this.audit.record(tx, actor, {
      action: 'stock_transfer.send',
      entityType: 'stock_transfer',
      entityId: input.id,
      stationId: input.stationId,
      after: plain({
        toStationId: input.toStationId,
        lines: input.lines,
      }),
      reason: input.note,
    });
    return made!;
  }

  /**
   * Records the arrival: every line once, with what came of it (zero when nothing did). Stock enters the
   * receiver dated when it arrived; the replay counts it no earlier than the sending. A difference tells
   * the managers of both stations.
   */
  private async receive(tx: TenantTx, input: NewArrival, actor: AuditActor): Promise<void> {
    const [transfer] = await tx
      .select()
      .from(stockTransfers)
      .where(eq(stockTransfers.id, input.transferId))
      .for('update');
    if (!transfer) throw new TransferRefusal('NO_SUCH_TRANSFER', 'This transfer is not known');
    // INV-10 (CTO, 1 Jan 2027): an arrival that comes after the sender took the transfer back is refused,
    // never dropped: from a phone it stays in Needs attention with this text, as the goods did arrive.
    if (transfer.status === 'taken_back')
      throw new TransferRefusal(
        'TRANSFER_TAKEN_BACK',
        'The sending station took this transfer back before its arrival was recorded, so the goods are in its stock, not here. If they did arrive, ask the sending station to send them again and record that arrival, or count them in.',
      );
    if (transfer.status !== 'sent')
      throw new TransferRefusal('TRANSFER_ARRIVED', 'The arrival of this transfer is recorded');
    await assertActiveStation(tx, input.stationId);
    const lines = await tx
      .select()
      .from(stockTransferLines)
      .where(eq(stockTransferLines.transferId, transfer.id))
      .orderBy(asc(stockTransferLines.lineNo));
    const received = new Map(input.lines.map((line) => [line.lineId, line.receivedMilli]));
    if (lines.length !== received.size || lines.some((line) => !received.has(line.id)))
      throw new TransferRefusal(
        'ARRIVAL_LINES',
        'Say what arrived of every item of the transfer, zero when none did',
      );
    const outcomes = lines.map((line) => ({
      productId: line.productId,
      sentMilli: line.quantityMilli,
      receivedMilli: received.get(line.id)!,
    }));
    const status = transferArrivalStatus(outcomes);
    const tradingDay = await tradingDayAt(tx, input.arrivedAt);
    await tx.insert(stockTransferArrivals).values({
      id: input.id,
      tenantId: input.tenantId,
      stationId: input.stationId,
      transferId: transfer.id,
      note: input.note,
      arrivedAt: input.arrivedAt,
      receivedBy: input.receivedBy,
      tradingDay,
      deviceId: input.deviceId,
    });
    const arrivalLines = await tx
      .insert(stockTransferArrivalLines)
      .values(
        lines.map((line) => ({
          tenantId: input.tenantId,
          stationId: input.stationId,
          arrivalId: input.id,
          transferLineId: line.id,
          productId: line.productId,
          receivedMilli: received.get(line.id)!,
        })),
      )
      .returning();
    // INV-09: the sending takes from the sender's batches first-expiry-first, on read, and what arrives
    // carries those batches, one step back: what the sender had itself received by transfer is unbatched
    // there (stock-alerts.service.ts, batchesNearExpiry). TODO(PRD-GAP) noted there.
    await postStock(
      tx,
      arrivalLines
        .filter((line) => line.receivedMilli > 0n)
        .map((line) => ({
          tenantId: input.tenantId,
          stationId: input.stationId,
          productId: line.productId,
          quantityMilli: line.receivedMilli,
          entryType: 'transfer_in' as const,
          sourceId: line.id,
          occurredAt: input.arrivedAt,
          tradingDay,
        })),
    );
    await tx
      .update(stockTransfers)
      .set({ status })
      .where(and(eq(stockTransfers.id, transfer.id), eq(stockTransfers.status, 'sent')));
    const differences = transferDifferences(outcomes);
    const sentOf = new Map(outcomes.map((one) => [one.productId, one]));
    await this.audit.record(tx, actor, {
      action: 'stock_transfer.receive',
      entityType: 'stock_transfer',
      entityId: transfer.id,
      stationId: input.stationId,
      before: { status: transfer.status },
      after: plain({
        status,
        arrivalId: input.id,
        lines: outcomes,
      }),
      reason: input.note,
    });
    if (differences.length > 0)
      await this.tellManagers(
        tx,
        transfer,
        differences.map((one) => ({ ...one, ...sentOf.get(one.productId)! })),
      );
  }

  /** INV-10: both stations' managers hear of what arrived short or over, each at their own station. */
  private async tellManagers(
    tx: TenantTx,
    transfer: Transfer,
    differences: {
      productId: string;
      differenceMilli: bigint;
      sentMilli: bigint;
      receivedMilli: bigint;
    }[],
  ): Promise<void> {
    const names = new Map(
      (
        await tx
          .select({ id: products.id, name: products.name, unit: products.unit })
          .from(products)
          .where(
            inArray(
              products.id,
              differences.map((one) => one.productId),
            ),
          )
      ).map((item) => [item.id, item]),
    );
    const items = differences
      .map(({ productId, differenceMilli, sentMilli, receivedMilli }) => {
        const item = names.get(productId);
        const unit = item?.unit ?? '';
        const size = differenceMilli < 0n ? -differenceMilli : differenceMilli;
        // INV-10 (CTO, 1 Jan 2027): both figures, so an arrival far from what was sent shows as such.
        return `${item?.name ?? 'An item'} ${quantityWithUnit(size, unit)} ${differenceMilli < 0n ? 'short' : 'over'} (${quantityWithUnit(sentMilli, unit)} sent, ${quantityWithUnit(receivedMilli, unit)} arrived)`.replace(
          /\s+/g,
          ' ',
        );
      })
      .join(', ');
    for (const stationId of [transfer.stationId, transfer.toStationId]) {
      const deciders = await this.notifications.holders(tx, ALERTS_TO[0], stationId);
      const movers = new Set(await this.notifications.holders(tx, ALERTS_TO[1], stationId));
      await this.notifications.raise(tx, {
        tenantId: transfer.tenantId,
        stationId,
        type: 'stock_transfer_difference',
        entityType: 'stock_transfer',
        entityId: transfer.id,
        dedupeKey: `stock_transfer_difference:${transfer.id}:${stationId}`,
        params: { items },
        to: deciders.filter((userId) => movers.has(userId)),
      });
    }
  }

  private async load(tx: TenantTx, id: string, forUpdate = false): Promise<Transfer> {
    const query = tx.select().from(stockTransfers).where(eq(stockTransfers.id, id));
    const [transfer] = forUpdate ? await query.for('update') : await query;
    if (!transfer) throw new NotFoundException('No such transfer');
    return transfer;
  }

  private async row(tx: TenantTx, auth: TenantAuth, transfer: Transfer): Promise<StockTransferRow> {
    return (await this.rows(tx, auth, [transfer]))[0]!;
  }

  private async rows(
    tx: TenantTx,
    auth: TenantAuth,
    found: Transfer[],
  ): Promise<StockTransferRow[]> {
    if (found.length === 0) return [];
    const ids = found.map((one) => one.id);
    const lines = await tx
      .select({
        id: stockTransferLines.id,
        transferId: stockTransferLines.transferId,
        productId: stockTransferLines.productId,
        productName: products.name,
        unit: products.unit,
        quantityMilli: stockTransferLines.quantityMilli,
        receivedMilli: stockTransferArrivalLines.receivedMilli,
      })
      .from(stockTransferLines)
      .innerJoin(products, eq(products.id, stockTransferLines.productId))
      .leftJoin(
        stockTransferArrivalLines,
        eq(stockTransferArrivalLines.transferLineId, stockTransferLines.id),
      )
      .where(inArray(stockTransferLines.transferId, ids))
      .orderBy(asc(stockTransferLines.lineNo));
    const arrivals = await tx
      .select()
      .from(stockTransferArrivals)
      .where(inArray(stockTransferArrivals.transferId, ids));
    const arrivalOf = new Map(arrivals.map((arrival) => [arrival.transferId, arrival]));
    const takeBacks = await tx
      .select()
      .from(stockTransferTakeBacks)
      .where(inArray(stockTransferTakeBacks.transferId, ids));
    const takeBackOf = new Map(takeBacks.map((takeBack) => [takeBack.transferId, takeBack]));
    const places = await tx
      .select({ id: stations.id, name: stations.name })
      .from(stations)
      .where(
        inArray(stations.id, [
          ...new Set(found.flatMap((one) => [one.stationId, one.toStationId])),
        ]),
      );
    const placeOf = new Map(places.map((place) => [place.id, place.name]));
    const people = await namesOf(tx, [
      ...found.map((one) => one.sentBy),
      ...arrivals.map((arrival) => arrival.receivedBy),
      ...takeBacks.map((takeBack) => takeBack.takenBackBy),
    ]);
    return found.map((one) => {
      const arrival = arrivalOf.get(one.id);
      const takeBack = takeBackOf.get(one.id);
      return {
        id: one.id,
        fromStationId: one.stationId,
        fromStationName: placeOf.get(one.stationId) ?? '',
        toStationId: one.toStationId,
        toStationName: placeOf.get(one.toStationId) ?? '',
        status: one.status as StockTransferStatus,
        note: one.note,
        sentAt: one.sentAt.toISOString(),
        sentByName: people(one.sentBy),
        arrivedAt: arrival?.arrivedAt.toISOString() ?? null,
        receivedByName: arrival ? people(arrival.receivedBy) : null,
        arrivalNote: arrival?.note ?? null,
        lines: lines
          .filter((line) => line.transferId === one.id)
          .map((line) => ({
            id: line.id,
            productId: line.productId,
            productName: line.productName,
            unit: line.unit,
            quantityMilli: line.quantityMilli.toString(),
            receivedMilli: line.receivedMilli?.toString() ?? null,
          })),
        mayReceive:
          one.status === 'sent' &&
          effectiveGrant(auth.assignments, TRANSFER, one.toStationId) !== null,
        mayTakeBack:
          one.status === 'sent' &&
          effectiveGrant(auth.assignments, TRANSFER, one.stationId) !== null,
        takenBackAt: takeBack?.takenBackAt.toISOString() ?? null,
        takenBackByName: takeBack ? people(takeBack.takenBackBy) : null,
        takeBackReason: takeBack?.reason ?? null,
      };
    });
  }
}

/** Either station's holders of stock.transfer may see a transfer. */
function mayView(auth: TenantAuth, transfer: Transfer): boolean {
  return [transfer.stationId, transfer.toStationId].some(
    (stationId) => effectiveGrant(auth.assignments, TRANSFER, stationId) !== null,
  );
}

/** In the back office a refusal is a 422 with its code, as everywhere else. */
function asRefusal(error: unknown): never {
  if (error instanceof SyncRejection) refuse(error.code, error.reason);
  throw error;
}
