import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  eq,
  inArray,
  martReturnLines,
  martReturns,
  martSaleLines,
  martSalePayments,
  martSales,
  martSaleVoids,
  sql,
  type TenantTx,
} from '@dip-ledger/db';
import {
  baseQuantityMilli,
  formatNaira,
  refundNeedsManager,
  returnRefund,
} from '@dip-ledger/domain';
import { martReturnUpload, martSaleVoidUpload } from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import { bothFlags, keepPinApproval } from '../sync/pin-approvals.js';
import { newRecord, tradingDayAt } from '../forecourt/shifts/shift-records.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../sync/sync-handlers.js';
import { FORECOURT_SALE, need, tillPermission } from './forecourt-till.js';
import { cashierLimitsAt } from './till-limits.js';
import { postStock } from './stock-ledger.js';
import { StockWriteOffsService } from './stock-write-offs.service.js';
import { approverOf, madeBeforeCount, openTill, paidText } from './till-records.js';

type Void = (typeof martSaleVoidUpload)['_output'];
type Return = (typeof martReturnUpload)['_output'];

/**
 * POS-09: voids and returns made on a device. Both are new records that reverse a sale; the sale itself
 * never changes (hard rule 4). Each is checked again here, the manager's PIN included.
 */
@Injectable()
export class TillReturnsService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
    private readonly writeOffs: StockWriteOffsService,
  ) {}

  onModuleInit(): void {
    // POS-12: a void at a forecourt till is the attendant's, with a manager's PIN; the handler checks.
    this.handlers.register('mart_sale_voids', {
      permission: null,
      permissionOf: (tx, entry) => tillPermission(tx, entry, 'mart.void'),
      entitlement: 'mart.pos',
      apply: (tx, entry, context) =>
        this.void(tx, entry.id, newRecord(entry, martSaleVoidUpload), context),
    });
    this.handlers.register('mart_returns', {
      permission: 'mart.return',
      entitlement: 'mart.pos',
      apply: (tx, entry, context) =>
        this.return(tx, entry.id, newRecord(entry, martReturnUpload), context),
    });
  }

  /**
   * The sale, held until the transaction ends so a void and a return of it can't cross. Sales are
   * append-only, so app_user may not take a row lock on them; an advisory lock on the sale's id does it.
   */
  private async saleOf(tx: TenantTx, saleId: string) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`mart_sale:${saleId}`}))`);
    const [sale] = await tx.select().from(martSales).where(eq(martSales.id, saleId));
    if (!sale) throw new SyncRejection('NOT_FOUND', 'There is no such sale.');
    const [voided] = await tx
      .select({ id: martSaleVoids.id })
      .from(martSaleVoids)
      .where(eq(martSaleVoids.saleId, saleId));
    if (voided) throw new SyncRejection('ALREADY_VOIDED', 'This sale is already voided.');
    return sale;
  }

  /**
   * POS-09: a whole sale undone in its own till while that till is open; its items go back into stock.
   * TODO(PRD-GAP): the PRD gives mart voids no time window like SHF-06's; as the matrix makes a cashier's
   * void "request only", every void by a cashier needs a manager's PIN.
   */
  private async void(tx: TenantTx, id: string, input: Void, context: SyncContext) {
    const till = await openTill(tx, input.till_session_id, context);
    if (till.shiftId && till.cashierId === context.userId) need(context, FORECOURT_SALE);
    else need(context, 'mart.void');
    const sale = await this.saleOf(tx, input.sale_id);
    if (sale.tillSessionId !== till.id)
      throw new SyncRejection(
        'OTHER_TILL',
        'A sale is voided only in its own till while it is open. Take it back as a return.',
      );
    const [returned] = await tx
      .select({ id: martReturns.id })
      .from(martReturns)
      .where(eq(martReturns.saleId, sale.id));
    if (returned)
      throw new SyncRejection(
        'ALREADY_RETURNED',
        'Some of this sale came back already. Take the rest back as a return.',
      );
    const { approvedBy, pin } = await approverOf(tx, 'mart.void', input.approved_by, true, context);
    await tx.insert(martSaleVoids).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      tillSessionId: till.id,
      saleId: sale.id,
      reason: input.reason,
      note: input.note,
      createdBy: context.userId,
      approvedBy,
      voidedAt: context.deviceAt,
      deviceId: context.deviceId,
    });
    // INV-01: what the sale took off the stock goes back on, line by line.
    const lines = await tx
      .select({
        id: martSaleLines.id,
        productId: martSaleLines.productId,
        baseQuantityMilli: martSaleLines.baseQuantityMilli,
      })
      .from(martSaleLines)
      .where(eq(martSaleLines.saleId, sale.id));
    const tradingDay = await tradingDayAt(tx, context.deviceAt);
    await postStock(
      tx,
      lines.map((line) => ({
        tenantId: context.tenantId,
        stationId: sale.stationId,
        productId: line.productId,
        quantityMilli: line.baseQuantityMilli,
        entryType: 'sale_void' as const,
        sourceId: line.id,
        occurredAt: context.deviceAt,
        tradingDay,
      })),
    );
    await this.audit.record(tx, auditActorFor(context), {
      action: 'mart_sale.void',
      entityType: 'mart_sale',
      entityId: sale.id,
      stationId: context.stationId,
      reason: input.note ? `${input.reason}: ${input.note}` : input.reason,
      before: { receiptNo: sale.receiptNo, totalKobo: sale.totalKobo.toString() },
      after: { voidId: id, approvedBy },
      deviceAt: context.deviceAt,
    });
    const flag = await keepPinApproval(tx, pin, context, {
      kind: 'shop_void',
      table: 'mart_sale_voids',
      recordId: id,
      amountKobo: sale.totalKobo,
      about: `Receipt ${sale.receiptNo}`,
    });
    if (till.late) {
      const paid = await tx
        .select({ method: martSalePayments.method, amountKobo: martSalePayments.amountKobo })
        .from(martSalePayments)
        .where(eq(martSalePayments.saleId, sale.id));
      return bothFlags(
        flag,
        madeBeforeCount(`void of receipt ${sale.receiptNo}, ${paidText(paid)}`),
      );
    }
    return flag;
  }

  /**
   * POS-09: goods brought back against a receipt, all or part of it, refunded from the till that takes
   * them back, in cash or as the sale was paid. A saleable item goes back into stock here; a damaged one
   * does not: it becomes a write-off request for the loss (INV-07), which never takes it off stock, as it
   * never came back in (the 28 Dec prompt).
   */
  private async return(tx: TenantTx, id: string, input: Return, context: SyncContext) {
    const till = await openTill(tx, input.till_session_id, context);
    // POS-12: goods come back at the mart till, whose cash pays the refund.
    if (till.shiftId)
      throw new SyncRejection(
        'FORECOURT_TILL',
        'Take returns at the mart till, not the forecourt.',
      );
    const sale = await this.saleOf(tx, input.sale_id);
    // TODO(PRD-GAP): may a receipt from another station of the business be returned here? Until the PRD
    // says, only this station's: its stock and its cash are this station's.
    if (sale.stationId !== context.stationId)
      throw new SyncRejection(
        'OTHER_STATION',
        'This receipt is from another station. Return it there.',
      );
    const saleLines = await tx
      .select()
      .from(martSaleLines)
      .where(eq(martSaleLines.saleId, sale.id));
    const byId = new Map(saleLines.map((line) => [line.id, line]));
    const earlier = await tx
      .select({
        saleLineId: martReturnLines.saleLineId,
        quantity: sql<string>`sum(${martReturnLines.quantityMilli})`,
      })
      .from(martReturnLines)
      .where(
        inArray(
          martReturnLines.saleLineId,
          saleLines.map((line) => line.id),
        ),
      )
      .groupBy(martReturnLines.saleLineId);
    const returnedMilli = new Map(
      earlier.map((row) => [row.saleLineId, BigInt(row.quantity ?? 0)]),
    );

    const lines = input.lines.map((line) => {
      const sold = byId.get(line.sale_line_id);
      if (!sold) throw new SyncRejection('NOT_FOUND', 'An item returned is not on this receipt.');
      const already = returnedMilli.get(sold.id) ?? 0n;
      const refund = returnRefund(
        {
          quantityMilli: sold.quantityMilli,
          netKobo: sold.netKobo,
          vatKobo: sold.vatKobo,
          returnedMilli: already,
        },
        line.quantity_milli,
      );
      if (!refund)
        throw new SyncRejection(
          'TOO_MANY',
          `More ${sold.unitName} would come back than were sold on this receipt.`,
        );
      returnedMilli.set(sold.id, already + line.quantity_milli);
      return { line, sold, refund };
    });
    const refundKobo = lines.reduce((total, each) => total + each.refund.refundKobo, 0n);
    const vatKobo = lines.reduce((total, each) => total + each.refund.vatKobo, 0n);
    if (refundKobo !== input.refund_kobo)
      throw new SyncRejection(
        'TOTAL_MISMATCH',
        `The items come back at ₦${formatNaira(refundKobo)}, not ₦${formatNaira(input.refund_kobo)}.`,
      );
    if (input.refund_method !== 'cash') {
      const paid = await tx
        .select({ method: martSalePayments.method })
        .from(martSalePayments)
        .where(eq(martSalePayments.saleId, sale.id));
      if (!paid.some((payment) => payment.method === input.refund_method))
        throw new SyncRejection('INVALID_RECORD', 'Refund in cash, or the way the sale was paid.');
    }
    // POS-09: the limit in force when the goods came back.
    const { returnLimitKobo } = await cashierLimitsAt(tx, context.deviceAt);
    const { approvedBy, pin } = await approverOf(
      tx,
      'mart.return',
      input.approved_by,
      refundNeedsManager(refundKobo, returnLimitKobo),
      context,
    );

    const tradingDay = await tradingDayAt(tx, context.deviceAt);
    await tx.insert(martReturns).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      tillSessionId: till.id,
      saleId: sale.id,
      reason: input.reason,
      note: input.note,
      refundMethod: input.refund_method,
      refundKobo,
      vatKobo,
      createdBy: context.userId,
      approvedBy,
      returnedAt: context.deviceAt,
      tradingDay,
      deviceId: context.deviceId,
    });
    const rows = lines.map(({ line, sold, refund }) => ({
      id: line.id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      tillSessionId: till.id,
      returnId: id,
      saleLineId: sold.id,
      productId: sold.productId,
      quantityMilli: line.quantity_milli,
      baseQuantityMilli: baseQuantityMilli(line.quantity_milli, sold.factorMilli),
      refundKobo: refund.refundKobo,
      vatKobo: refund.vatKobo,
      condition: line.condition,
    }));
    await tx.insert(martReturnLines).values(rows);
    // INV-01: a saleable item is back on this station's shelf.
    const back = rows.filter((row) => row.condition === 'saleable');
    if (back.length > 0)
      await postStock(
        tx,
        back.map((row) => ({
          tenantId: context.tenantId,
          stationId: context.stationId,
          productId: row.productId,
          quantityMilli: row.baseQuantityMilli,
          entryType: 'return' as const,
          sourceId: row.id,
          occurredAt: context.deviceAt,
          tradingDay,
        })),
      );
    // INV-07: a damaged item is a loss to write off, approved like any other; no stock leaves.
    // TODO(PRD-GAP): it is asked for in the cashier's name, when the goods came back.
    for (const row of rows.filter((one) => one.condition === 'damaged'))
      await this.writeOffs.create(
        tx,
        {
          id: randomUUID(),
          tenantId: context.tenantId,
          stationId: context.stationId,
          productId: row.productId,
          quantityMilli: row.baseQuantityMilli,
          reason: 'damaged',
          note: input.note ? `Returned damaged: ${input.note}` : 'Returned damaged at the till',
          returnLineId: row.id,
          requestedAt: context.deviceAt,
          requestedBy: context.userId,
          deviceId: context.deviceId,
        },
        auditActorFor(context),
      );
    await this.audit.record(tx, auditActorFor(context), {
      action: 'mart.return',
      entityType: 'mart_sale',
      entityId: sale.id,
      stationId: context.stationId,
      reason: input.note ? `${input.reason}: ${input.note}` : input.reason,
      before: null,
      after: {
        returnId: id,
        receiptNo: sale.receiptNo,
        refundKobo: refundKobo.toString(),
        refundMethod: input.refund_method,
        damaged: rows.filter((row) => row.condition === 'damaged').length,
        approvedBy,
      },
      deviceAt: context.deviceAt,
    });
    const flag = await keepPinApproval(tx, pin, context, {
      kind: 'shop_return',
      table: 'mart_returns',
      recordId: id,
      amountKobo: refundKobo,
      about: `Receipt ${sale.receiptNo}`,
    });
    if (till.late)
      return bothFlags(
        flag,
        madeBeforeCount(
          `return on receipt ${sale.receiptNo}, ${paidText([
            { method: input.refund_method, amountKobo: refundKobo },
          ])} refunded`,
        ),
      );
    return flag;
  }
}
