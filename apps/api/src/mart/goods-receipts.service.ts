import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  goodsReceiptLines,
  goodsReceipts,
  inArray,
  productUnits,
  products,
  purchaseOrderLines,
  purchaseOrders,
  sql,
  stations,
  stockLedger,
  suppliers,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  baseQuantityMilli,
  effectiveGrant,
  isSelfApproval,
  orderStatusAfterReceipts,
  packUnitCostMillikobo,
  purchaseOrderNumber,
  receiptCheck,
  receiptLineTotalKobo,
  stationsWithPermission,
  type RoleAssignment,
} from '@dip-ledger/domain';
import {
  GOODS_RECEIPTS_LISTED,
  goodsReceiptUpload,
  type GoodsReceiptDecision,
  type GoodsReceiptInput,
  type GoodsReceiptLineInput,
  type GoodsReceiptRow,
  type GoodsReceiptStatus,
  type RecentGoodsReceipts,
  type StockOverlap,
} from '@dip-ledger/contracts';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { groupBy } from '../common/group-by.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { newRecord, namesOf, tradingDayAt } from '../forecourt/shifts/shift-records.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { postStock } from './stock-ledger.js';
import { stockOverlaps } from './stock-overlaps.js';
import { liveInvoiceOf } from './supplier-invoices.service.js';
import { assertActiveStation, assertInScope, plain, refuse } from '../setup/setup-access.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../sync/sync-handlers.js';

type Receipt = typeof goodsReceipts.$inferSelect;
type Fields = Omit<GoodsReceiptInput, 'stationId'>;

const APPROVE = 'stock.adjustment.approve' as const;
/** The base unit of an item, as a line names it. */
const BASE_FACTOR = 1_000n;
/** Receipts that count against their order line: in stock, or waiting on the premises (INV-04). */
const COUNTED: GoodsReceiptStatus[] = ['posted', 'pending_approval'];

/** Who receives, and from where: a device at its station, or the back office. */
interface Receiver {
  stationId: string;
  userId: string;
  deviceId: string | null;
  at: Date;
  actor: AuditActor;
  /** Refusals from a device are kept for "Needs attention" (DEV-09); the web answers 4xx. */
  fromDevice: boolean;
}

/**
 * INV-03, INV-04, BR-MRT-01: goods received at a station, against a purchase order (in parts too) or without
 * one, from a phone (offline, through /sync/upload) or the back office, by the same code. Each posted line
 * is a `receipt` entry in the stock ledger, dated when the goods came in; the average cost is worked out
 * from those entries on read (ADR 0021). A line more than 10% above its order line, with everything received
 * on it so far, waits for approval: the goods are on the premises, not in stock, and enter it when approved.
 * Exactly 10% needs none. A wrong receipt is reversed whole with a reason, and entered again.
 */
/** INV-03: how many receipts the phone's "Received lately" shows. */
const RECENT_RECEIPTS = 30;

@Injectable()
export class GoodsReceiptsService implements OnModuleInit {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.handlers.register('goods_receipts', {
      permission: 'goods.receive',
      entitlement: 'mart.pos',
      apply: async (tx, entry, context) => {
        const upload = newRecord(entry, goodsReceiptUpload);
        await this.receive(
          tx,
          entry.id,
          {
            supplierId: upload.supplier_id,
            orderId: upload.order_id,
            supplierInvoiceNo: upload.supplier_invoice_no,
            note: upload.note,
            lines: upload.lines,
          },
          deviceReceiver(context),
        );
      },
    });
  }

  /** INV-03: goods received in the back office, now. */
  create(auth: TenantAuth, input: GoodsReceiptInput): Promise<GoodsReceiptRow> {
    assertInScope(auth, 'goods.receive', input.stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertActiveStation(tx, input.stationId);
      const id = randomUUID();
      await this.receive(tx, id, input, {
        stationId: input.stationId,
        userId: auth.userId,
        deviceId: null,
        at: new Date(),
        actor: actorOf(auth),
        fromDevice: false,
      });
      const [row] = await this.rows(tx, [id], auth);
      return row!;
    });
  }

  /** INV-03: a station's receipts, newest first, for whoever may receive there. */
  list(
    auth: TenantAuth,
    stationId: string,
    status: GoodsReceiptStatus | undefined,
    limit: number,
  ): Promise<GoodsReceiptRow[]> {
    assertInScope(auth, 'goods.receive', stationId);
    return this.listAt(auth, stationId, status, limit);
  }

  /**
   * INV-03 (CTO, 1 Jan 2027): the phone's "Received lately", read live. The sync rules keep a receipt on the
   * phone only while its order is open or it waits, so a fully received order left the list. Names, status,
   * time and line count only: no cost or quantity, so nothing the storekeeper may not see.
   */
  recent(auth: TenantAuth, stationId: string): Promise<RecentGoodsReceipts> {
    assertInScope(auth, 'goods.receive', stationId);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, stationId));
      if (!station) throw new NotFoundException('No such station');
      const found = await tx
        .select({
          id: goodsReceipts.id,
          supplierName: suppliers.name,
          orderNo: purchaseOrders.orderNo,
          status: goodsReceipts.status,
          receivedAt: goodsReceipts.receivedAt,
          lineCount: sql<number>`(SELECT count(*)::int FROM goods_receipt_lines l WHERE l.receipt_id = ${goodsReceipts.id})`,
        })
        .from(goodsReceipts)
        .innerJoin(suppliers, eq(suppliers.id, goodsReceipts.supplierId))
        .leftJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.orderId))
        .where(eq(goodsReceipts.stationId, stationId))
        .orderBy(desc(goodsReceipts.receivedAt), desc(goodsReceipts.id))
        .limit(RECENT_RECEIPTS);
      return {
        receipts: found.map((row) => ({
          id: row.id,
          supplierName: row.supplierName,
          orderNumber: row.orderNo === null ? null : purchaseOrderNumber(row.orderNo),
          status: row.status as GoodsReceiptStatus,
          receivedAt: row.receivedAt.toISOString(),
          lineCount: Number(row.lineCount),
        })),
      };
    });
  }

  /** INV-04: the receipts waiting at a station, for whoever may approve them there. */
  toApprove(auth: TenantAuth, stationId: string): Promise<GoodsReceiptRow[]> {
    assertInScope(auth, APPROVE, stationId);
    return this.listAt(auth, stationId, 'pending_approval');
  }

  get(auth: TenantAuth, id: string): Promise<GoodsReceiptRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const receipt = await this.load(tx, id);
      if (!mayView(auth, receipt.stationId)) throw new NotFoundException('No such receipt');
      const [row] = await this.rows(tx, [id], auth);
      return row!;
    });
  }

  /**
   * INV-04, ROLE-03: a waiting receipt is approved, and its goods enter stock now, or rejected and sent back.
   * Nobody decides their own receipt; only a sole owner with nobody else to ask may, labelled "owner
   * self-approved" (BR-APR-04). TODO(PRD-GAP): who approves a receipt above 10%. CTO default (28 Dec 2026):
   * a holder of stock.adjustment.approve at the station, except whoever received it; a manager whatever its
   * value, as INV-04 says "manager approval".
   */
  decide(auth: TenantAuth, id: string, input: GoodsReceiptDecision): Promise<GoodsReceiptRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const receipt = await this.load(tx, id, true);
      assertInScope(auth, APPROVE, receipt.stationId);
      if (receipt.status !== 'pending_approval')
        refuse('RECEIPT_NOT_WAITING', 'This receipt is not waiting for approval');
      const selfApproved = await this.mayDecide(tx, auth, receipt);
      const now = new Date();
      const approved = input.decision === 'approve';
      const status: GoodsReceiptStatus = approved ? 'posted' : 'rejected';
      await tx
        .update(goodsReceipts)
        .set({ status, decidedAt: now, decidedBy: auth.userId, decisionNote: input.note || null })
        .where(and(eq(goodsReceipts.id, id), eq(goodsReceipts.status, 'pending_approval')));
      if (approved) {
        // The goods waited on the premises: they enter stock when approved, not when they came.
        await this.post(tx, receipt, now, await tradingDayAt(tx, now));
      }
      await this.settleOrder(tx, receipt.orderId);
      const name = (await namesOf(tx, [auth.userId]))(auth.userId);
      await this.notifications.raise(tx, {
        tenantId: receipt.tenantId,
        stationId: receipt.stationId,
        type: 'approval_decided',
        entityType: 'goods_receipt',
        entityId: id,
        dedupeKey: `approval_decided:goods_receipt:${id}`,
        params: {
          record: 'goods_receipt',
          decision: approved ? 'approve' : 'reject',
          ...(name ? { decidedBy: name } : {}),
          ...(input.note ? { comment: input.note } : {}),
        },
        to: receipt.receivedBy === auth.userId ? [] : [receipt.receivedBy],
      });
      await this.audit.record(tx, actorOf(auth), {
        action: `goods_receipt.${input.decision}`,
        entityType: 'goods_receipt',
        entityId: id,
        stationId: receipt.stationId,
        before: { status: receipt.status },
        after: { status, selfApproved },
        // BR-APR-04's own words for it.
        reason: selfApproved ? `owner self-approved: ${input.note}` : input.note || null,
      });
      const [row] = await this.rows(tx, [id], auth);
      return row!;
    });
  }

  /**
   * INV-01, ADR 0021: a posted receipt taken back whole: each of its entries gets a `reversal`, which counts
   * at the time of the entry it reverses, so the stock before it is as if it never came and the average cost
   * does not move. TODO(PRD-GAP): a wrong receipt. CTO default (28 Dec 2026): reversed whole with a reason
   * by an approver, and entered again.
   */
  reverse(auth: TenantAuth, id: string, reason: string): Promise<GoodsReceiptRow> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const receipt = await this.load(tx, id, true);
      assertInScope(auth, APPROVE, receipt.stationId);
      if (receipt.status !== 'posted')
        refuse('RECEIPT_NOT_POSTED', 'Only a receipt that is in stock can be reversed');
      // INV-12: a receipt on an invoice is put right through the invoice first (CTO review, 29 Dec 2026).
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`goods_receipt:${id}`}))`);
      const invoiceNo = await liveInvoiceOf(tx, id);
      if (invoiceNo !== null)
        refuse(
          'RECEIPT_INVOICED',
          `This receipt is on supplier invoice ${invoiceNo}: reverse that invoice's payments, void it, then reverse the receipt`,
        );
      const selfApproved = await this.mayDecide(tx, auth, receipt);
      const lines = await tx
        .select({ id: goodsReceiptLines.id })
        .from(goodsReceiptLines)
        .where(eq(goodsReceiptLines.receiptId, id));
      const entries = await tx
        .select()
        .from(stockLedger)
        .where(
          and(
            eq(stockLedger.entryType, 'receipt'),
            inArray(
              stockLedger.sourceId,
              lines.map((line) => line.id),
            ),
          ),
        );
      if (entries.length > 0)
        await postStock(
          tx,
          entries.map((entry) => ({
            tenantId: entry.tenantId,
            stationId: entry.stationId,
            productId: entry.productId,
            quantityMilli: -entry.quantityMilli,
            entryType: 'reversal' as const,
            sourceId: entry.sourceId,
            reversesId: entry.id,
            occurredAt: entry.occurredAt,
            tradingDay: entry.tradingDay,
          })),
        );
      const now = new Date();
      await tx
        .update(goodsReceipts)
        .set({
          status: 'reversed',
          reversedAt: now,
          reversedBy: auth.userId,
          reverseReason: reason,
        })
        .where(and(eq(goodsReceipts.id, id), eq(goodsReceipts.status, 'posted')));
      await this.settleOrder(tx, receipt.orderId);
      await this.audit.record(tx, actorOf(auth), {
        action: 'goods_receipt.reverse',
        entityType: 'goods_receipt',
        entityId: id,
        stationId: receipt.stationId,
        before: { status: receipt.status },
        after: { status: 'reversed', entries: entries.length, selfApproved },
        reason: selfApproved ? `owner self-approved: ${reason}` : reason,
      });
      const [row] = await this.rows(tx, [id], auth);
      return row!;
    });
  }

  // -------------------------------------------------------------------------------------------------

  private listAt(
    auth: TenantAuth,
    stationId: string,
    status: GoodsReceiptStatus | undefined,
    limit = GOODS_RECEIPTS_LISTED,
  ): Promise<GoodsReceiptRow[]> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      // PLT-01: another business's station is refused, not answered with an empty list.
      const [station] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, stationId));
      if (!station) throw new NotFoundException('No such station');
      const found = await tx
        .select({ id: goodsReceipts.id })
        .from(goodsReceipts)
        .where(
          and(
            eq(goodsReceipts.stationId, stationId),
            status ? eq(goodsReceipts.status, status) : undefined,
          ),
        )
        .orderBy(desc(goodsReceipts.receivedAt), desc(goodsReceipts.id))
        .limit(limit);
      return this.rows(
        tx,
        found.map((row) => row.id),
        auth,
      );
    });
  }

  /** The receipt, or 404: RLS hides another business's. */
  private async load(tx: TenantTx, id: string, forUpdate = false): Promise<Receipt> {
    const query = tx.select().from(goodsReceipts).where(eq(goodsReceipts.id, id));
    const [receipt] = forUpdate ? await query.for('update') : await query;
    if (!receipt) throw new NotFoundException('No such receipt');
    return receipt;
  }

  /**
   * ROLE-03 (BR-APR-04): whoever received it may not decide it, unless they are an owner and nobody else at
   * the station may. Gives whether it is that owner's self-approval.
   */
  private async mayDecide(tx: TenantTx, auth: TenantAuth, receipt: Receipt): Promise<boolean> {
    const own = isSelfApproval({ approverUserId: auth.userId, raisedByUserId: receipt.receivedBy });
    if (!own) return false;
    const isOwner = auth.assignments.some((each: RoleAssignment) => each.role === 'owner');
    const others = (await this.notifications.holders(tx, APPROVE, receipt.stationId)).filter(
      (userId) => userId !== receipt.receivedBy,
    );
    if (!isOwner || others.length > 0)
      refuse('OWN_RECEIPT', 'You received these goods, so someone else must decide this');
    return true;
  }

  /** INV-03, INV-04: checks and records a receipt; posts it, or keeps it waiting for approval. */
  private async receive(tx: TenantTx, id: string, input: Fields, by: Receiver): Promise<void> {
    const no = (code: string, message: string): never => {
      if (by.fromDevice) throw new SyncRejection(code, message);
      if (code === 'NOT_FOUND') throw new NotFoundException(message);
      throw new BadRequestException({ code, message });
    };
    const [supplier] = await tx
      .select({ id: suppliers.id, archivedAt: suppliers.archivedAt })
      .from(suppliers)
      .where(eq(suppliers.id, input.supplierId));
    // An offline phone may receive from a supplier archived meanwhile; the back office may not.
    if (!supplier || (!by.fromDevice && supplier.archivedAt))
      no('NOT_FOUND', 'There is no such supplier.');

    let orderLines: (typeof purchaseOrderLines.$inferSelect)[] = [];
    let orderCancelled = false;
    if (input.orderId) {
      const [order] = await tx
        .select()
        .from(purchaseOrders)
        .where(
          and(eq(purchaseOrders.id, input.orderId), eq(purchaseOrders.stationId, by.stationId)),
        )
        .for('update');
      if (!order) no('NOT_FOUND', 'There is no such order at this station.');
      // INV-04 (CTO, 29 Dec): a phone that was offline may have received goods against an order cancelled
      // meanwhile. The goods are on the premises, so the receipt is kept and waits for approval ("The order
      // was cancelled"); the order stays cancelled. The back office still may not receive against it.
      orderCancelled = by.fromDevice && order!.status === 'cancelled';
      if (order!.status === 'draft' || (order!.status === 'cancelled' && !orderCancelled))
        no(
          'ORDER_NOT_SENT',
          order!.status === 'draft'
            ? 'This order has not been sent yet.'
            : 'This order is cancelled.',
        );
      if (order!.supplierId !== input.supplierId)
        no('INVALID_RECORD', 'The order is to another supplier.');
      // INV-04 (CTO, 29 Dec): every line of a receipt against an order is checked against one of its
      // lines, so nothing escapes the 10%. Goods that were not ordered go on their own receipt.
      if (input.lines.some((line) => !line.orderLineId))
        no(
          'NOT_ON_ORDER',
          'An item is not on the order: receive goods that were not ordered on a receipt of their own.',
        );
      orderLines = await tx
        .select()
        .from(purchaseOrderLines)
        .where(eq(purchaseOrderLines.orderId, input.orderId));
    } else if (input.lines.some((line) => line.orderLineId)) {
      no('INVALID_RECORD', 'A line names an order line, but the receipt names no order.');
    }
    const orderLineOf = new Map(orderLines.map((line) => [line.id, line]));

    const productIds = [...new Set(input.lines.map((line) => line.productId))];
    const items = await tx
      .select({
        id: products.id,
        name: products.name,
        unit: products.unit,
        kind: products.kind,
        trackExpiry: products.trackExpiry,
      })
      .from(products)
      .where(inArray(products.id, productIds));
    const itemOf = new Map(items.map((item) => [item.id, item]));
    const unitIds = input.lines.flatMap((line) => (line.unitId ? [line.unitId] : []));
    const units = unitIds.length
      ? await tx.select().from(productUnits).where(inArray(productUnits.id, unitIds))
      : [];
    const unitOf = new Map(units.map((unit) => [unit.id, unit]));
    const already = await this.receivedOn(
      tx,
      orderLines.map((line) => line.id),
      COUNTED,
    );

    // INV-04, INV-09 (CTO, 29 Dec): an order line may come in parts with their own expiry dates; the 10%
    // is checked on everything received on it before, plus the earlier parts of this receipt.
    const partsSoFar = new Map<string, bigint>();
    const lines = input.lines.map((line: GoodsReceiptLineInput, index) => {
      const item = itemOf.get(line.productId);
      if (!item || item.kind !== 'mart')
        no('NO_SUCH_ITEM', 'An item is not in the shop catalogue.');
      const unit = line.unitId ? unitOf.get(line.unitId) : null;
      if (line.unitId && (!unit || unit.productId !== line.productId))
        no('NO_SUCH_UNIT', `A unit is not one of ${item!.name}'s.`);
      const factorMilli = unit?.factorMilli ?? BASE_FACTOR;
      const quantityMilli = BigInt(line.quantityMilli);
      const unitCostKobo = BigInt(line.unitCostKobo);
      // INV-09: batches only for an item that tracks expiry, and then its expiry is needed.
      if (item!.trackExpiry && !line.expiresOn)
        no('EXPIRY_MISSING', `Give the expiry date of ${item!.name}.`);
      let quantityOver = false;
      let costOver = false;
      if (line.orderLineId) {
        const ordered = orderLineOf.get(line.orderLineId);
        if (!ordered) no('NOT_FOUND', 'A line is not one of this order’s.');
        if (ordered!.productId !== line.productId)
          no('INVALID_RECORD', `A line of ${item!.name} names an order line of another item.`);
        const earlier = partsSoFar.get(ordered!.id);
        if (earlier !== undefined && !item!.trackExpiry)
          no(
            'INVALID_RECORD',
            `${item!.name} does not track expiry, so it is received on one line of the order.`,
          );
        const check = receiptCheck(
          {
            quantityMilli: ordered!.quantityMilli,
            factorMilli: ordered!.factorMilli,
            unitCostKobo: ordered!.unitCostKobo,
          },
          (already.get(ordered!.id)?.counted ?? 0n) + (earlier ?? 0n),
          { quantityMilli, factorMilli, unitCostKobo },
        );
        partsSoFar.set(
          ordered!.id,
          (earlier ?? 0n) + baseQuantityMilli(quantityMilli, factorMilli),
        );
        quantityOver = check.quantityOver;
        costOver = check.costOver;
      }
      return {
        id: randomUUID(),
        tenantId: tenantOf(by),
        stationId: by.stationId,
        receiptId: id,
        lineNo: index + 1,
        orderLineId: line.orderLineId,
        productId: line.productId,
        unitId: unit?.id ?? null,
        unitName: unit?.name ?? item!.unit,
        factorMilli,
        quantityMilli,
        baseQuantityMilli: baseQuantityMilli(quantityMilli, factorMilli),
        unitCostKobo,
        // BR-MRT-01, BR-MRT-02: a pack's cost divided by its factor once, half-up.
        costMillikobo: packUnitCostMillikobo(unitCostKobo, factorMilli),
        batchNo: item!.trackExpiry ? line.batchNo : null,
        expiresOn: item!.trackExpiry ? line.expiresOn : null,
        quantityOver,
        costOver,
      };
    });

    const waits = orderCancelled || lines.some((line) => line.quantityOver || line.costOver);
    const tradingDay = await tradingDayAt(tx, by.at);
    const [receipt] = await tx
      .insert(goodsReceipts)
      .values({
        id,
        tenantId: tenantOf(by),
        stationId: by.stationId,
        supplierId: input.supplierId,
        orderId: input.orderId,
        supplierInvoiceNo: input.supplierInvoiceNo,
        note: input.note,
        status: waits ? 'pending_approval' : 'posted',
        receivedAt: by.at,
        tradingDay,
        receivedBy: by.userId,
        deviceId: by.deviceId,
      })
      .returning();
    await tx.insert(goodsReceiptLines).values(lines);
    if (waits) await this.askApprovers(tx, receipt!);
    else await this.post(tx, receipt!, by.at, tradingDay);
    await this.settleOrder(tx, input.orderId);
    await this.audit.record(tx, by.actor, {
      action: 'goods_receipt.receive',
      entityType: 'goods_receipt',
      entityId: id,
      stationId: by.stationId,
      after: plain({ ...receipt, lines }),
      ...(by.fromDevice ? { deviceAt: by.at } : {}),
    });
  }

  /** INV-01: each line of the receipt enters stock, in its item's base unit, at `at`. */
  private async post(tx: TenantTx, receipt: Receipt, at: Date, tradingDay: string) {
    const lines = await tx
      .select()
      .from(goodsReceiptLines)
      .where(eq(goodsReceiptLines.receiptId, receipt.id));
    await postStock(
      tx,
      lines.map((line) => ({
        tenantId: receipt.tenantId,
        stationId: receipt.stationId,
        productId: line.productId,
        quantityMilli: line.baseQuantityMilli,
        entryType: 'receipt' as const,
        sourceId: line.id,
        occurredAt: at,
        tradingDay,
      })),
    );
  }

  /** INV-04: tells those who may approve the receipt at its station, except whoever received it. */
  private async askApprovers(tx: TenantTx, receipt: Receipt) {
    const holders = await this.notifications.holders(tx, APPROVE, receipt.stationId);
    const others = holders.filter((userId) => userId !== receipt.receivedBy);
    const person = (await namesOf(tx, [receipt.receivedBy]))(receipt.receivedBy);
    await this.notifications.raise(tx, {
      tenantId: receipt.tenantId,
      stationId: receipt.stationId,
      type: 'approval_requested',
      entityType: 'goods_receipt',
      entityId: receipt.id,
      dedupeKey: `approval_requested:goods_receipt:${receipt.id}`,
      params: { record: 'goods_receipt', ...(person ? { person } : {}) },
      to: others.length > 0 ? others : holders,
    });
  }

  /** INV-02, INV-03: the order's status from its posted receipts (a cancelled or draft one stays). */
  private async settleOrder(tx: TenantTx, orderId: string | null) {
    if (!orderId) return;
    const [order] = await tx
      .select({ status: purchaseOrders.status })
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, orderId));
    if (!order || order.status === 'draft' || order.status === 'cancelled') return;
    const lines = await tx
      .select()
      .from(purchaseOrderLines)
      .where(eq(purchaseOrderLines.orderId, orderId));
    const received = await this.receivedOn(
      tx,
      lines.map((line) => line.id),
      ['posted'],
    );
    const status = orderStatusAfterReceipts(
      lines.map((line) => ({
        orderedBaseMilli: baseQuantityMilli(line.quantityMilli, line.factorMilli),
        receivedBaseMilli: received.get(line.id)?.counted ?? 0n,
      })),
    );
    if (status !== order.status)
      await tx.update(purchaseOrders).set({ status }).where(eq(purchaseOrders.id, orderId));
  }

  /** What has come in against each order line, in base thousandths, from receipts in `statuses`. */
  private async receivedOn(
    tx: TenantTx,
    orderLineIds: string[],
    statuses: GoodsReceiptStatus[],
  ): Promise<Map<string, { counted: bigint }>> {
    const result = new Map<string, { counted: bigint }>();
    if (orderLineIds.length === 0) return result;
    const rows = await tx
      .select({
        orderLineId: goodsReceiptLines.orderLineId,
        baseQuantityMilli: goodsReceiptLines.baseQuantityMilli,
      })
      .from(goodsReceiptLines)
      .innerJoin(goodsReceipts, eq(goodsReceipts.id, goodsReceiptLines.receiptId))
      .where(
        and(
          inArray(goodsReceiptLines.orderLineId, orderLineIds),
          inArray(goodsReceipts.status, statuses),
        ),
      );
    for (const row of rows) {
      const entry = result.get(row.orderLineId!) ?? { counted: 0n };
      entry.counted += row.baseQuantityMilli;
      result.set(row.orderLineId!, entry);
    }
    return result;
  }

  /**
   * The receipts, in full. With `auth`, a waiting receipt carries its items counted since it came, for a holder
   * of stock.adjustment.approve at its station only: the figures counted are blind to anyone else (INV-04).
   */
  private async rows(tx: TenantTx, ids: string[], auth?: TenantAuth): Promise<GoodsReceiptRow[]> {
    if (ids.length === 0) return [];
    const receipts = await tx
      .select({
        receipt: goodsReceipts,
        stationName: stations.name,
        supplierName: suppliers.name,
        orderNo: purchaseOrders.orderNo,
        orderStatus: purchaseOrders.status,
      })
      .from(goodsReceipts)
      .innerJoin(
        stations,
        and(
          eq(stations.tenantId, goodsReceipts.tenantId),
          eq(stations.id, goodsReceipts.stationId),
        ),
      )
      .innerJoin(
        suppliers,
        and(
          eq(suppliers.tenantId, goodsReceipts.tenantId),
          eq(suppliers.id, goodsReceipts.supplierId),
        ),
      )
      .leftJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.orderId))
      .where(inArray(goodsReceipts.id, ids))
      .orderBy(desc(goodsReceipts.receivedAt), desc(goodsReceipts.id));
    const lines = await tx
      .select({ line: goodsReceiptLines, productName: products.name })
      .from(goodsReceiptLines)
      .innerJoin(products, eq(products.id, goodsReceiptLines.productId))
      .where(inArray(goodsReceiptLines.receiptId, ids))
      .orderBy(asc(goodsReceiptLines.lineNo));
    const people = await namesOf(tx, [
      ...new Set(
        receipts.flatMap(({ receipt }) =>
          [receipt.receivedBy, receipt.decidedBy, receipt.reversedBy].filter(
            (userId): userId is string => userId !== null,
          ),
        ),
      ),
    ]);
    const overlaps = new Map<string, StockOverlap[]>();
    if (auth) {
      const waiting = new Map<string, string[]>();
      for (const { receipt } of receipts)
        if (
          receipt.status === 'pending_approval' &&
          effectiveGrant(auth.assignments, APPROVE, receipt.stationId) !== null
        )
          waiting.set(receipt.stationId, [...(waiting.get(receipt.stationId) ?? []), receipt.id]);
      for (const [stationId, receiptIds] of waiting)
        for (const overlap of await stockOverlaps(tx, { stationId, receiptIds }))
          overlaps.set(overlap.receiptId, [...(overlaps.get(overlap.receiptId) ?? []), overlap]);
    }
    const linesOf = groupBy(lines, ({ line }) => line.receiptId);
    return receipts.map(({ receipt, stationName, supplierName, orderNo, orderStatus }) => {
      const own = linesOf.get(receipt.id) ?? [];
      const totals = own.map(({ line }) =>
        receiptLineTotalKobo(line.quantityMilli, line.unitCostKobo),
      );
      return {
        id: receipt.id,
        stationId: receipt.stationId,
        stationName,
        supplierId: receipt.supplierId,
        supplierName,
        orderId: receipt.orderId,
        orderNumber: orderNo === null ? null : purchaseOrderNumber(orderNo),
        orderCancelled: orderStatus === 'cancelled',
        supplierInvoiceNo: receipt.supplierInvoiceNo,
        note: receipt.note,
        status: receipt.status as GoodsReceiptStatus,
        receivedAt: receipt.receivedAt.toISOString(),
        tradingDay: receipt.tradingDay,
        receivedBy: receipt.receivedBy,
        receivedByName: people(receipt.receivedBy),
        decidedAt: receipt.decidedAt?.toISOString() ?? null,
        decidedByName: receipt.decidedBy ? people(receipt.decidedBy) : null,
        decisionNote: receipt.decisionNote,
        reversedAt: receipt.reversedAt?.toISOString() ?? null,
        reversedByName: receipt.reversedBy ? people(receipt.reversedBy) : null,
        reverseReason: receipt.reverseReason,
        totalKobo: totals.reduce((sum, total) => sum + total, 0n).toString(),
        lines: own.map(({ line, productName }, index) => ({
          id: line.id,
          lineNo: line.lineNo,
          orderLineId: line.orderLineId,
          productId: line.productId,
          productName,
          unitName: line.unitName,
          factorMilli: line.factorMilli.toString(),
          quantityMilli: line.quantityMilli.toString(),
          unitCostKobo: line.unitCostKobo.toString(),
          lineTotalKobo: totals[index]!.toString(),
          batchNo: line.batchNo,
          expiresOn: line.expiresOn,
          quantityOver: line.quantityOver,
          costOver: line.costOver,
        })),
        overlaps: overlaps.get(receipt.id) ?? [],
      };
    });
  }
}

/** The tenant of the receiver: the device's or the caller's. */
function tenantOf(by: Receiver): string {
  return by.actor.tenantId;
}

function deviceReceiver(context: SyncContext): Receiver {
  return {
    stationId: context.stationId,
    userId: context.userId,
    deviceId: context.deviceId,
    at: context.deviceAt,
    actor: auditActorFor(context),
    fromDevice: true,
  };
}

/** Who may open a receipt: whoever may receive or approve at its station. */
function mayView(auth: TenantAuth, stationId: string): boolean {
  return (['goods.receive', APPROVE] as const).some((permission) => {
    const where = stationsWithPermission(auth.assignments, permission);
    return where === 'all' || where.includes(stationId);
  });
}
