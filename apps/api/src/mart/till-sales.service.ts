import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  and,
  devices,
  eq,
  inArray,
  isNull,
  lt,
  martSaleLines,
  martSalePayments,
  martSales,
  or,
  prices,
  products,
  productUnits,
  sql,
  stations,
  tillSessions,
  type TenantTx,
} from '@dip-ledger/db';
import {
  BASE_FACTOR_MILLI,
  baseQuantityMilli,
  changeKobo,
  effectiveGrant,
  formatNaira,
  isSellableQuantity,
  packPriceKobo,
  paymentsSettle,
  priceInForce,
  quantityStepMilli,
  receiptNumber,
  saleDiscountNeedsManager,
  tillTotals,
  type TillLineInput,
  type VatStatus,
} from '@dip-ledger/domain';
import {
  FREE_ITEM_TO_CHECK,
  martSaleUpload,
  PRICE_CORRECTED,
  tillOpening,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import { bothFlags, keepPinApproval } from '../sync/pin-approvals.js';
import { newRecord, namesOf, tradingDayAt } from '../forecourt/shifts/shift-records.js';
import { rolesAt } from '../staff/staff-access.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
  type SyncFlag,
} from '../sync/sync-handlers.js';
import {
  checkForecourtItems,
  checkForecourtOpening,
  FORECOURT_SALE,
  need,
  tillPermission,
} from './forecourt-till.js';
import { checkFreeLines } from './till-promotions.js';
import { cashierLimitsAt } from './till-limits.js';
import { postStock } from './stock-ledger.js';
import {
  approverOf,
  madeBeforeCount,
  managesHere,
  openTill,
  paidText,
  vatRateBpAt,
} from './till-records.js';

type Opening = (typeof tillOpening)['_output'];
type Sale = (typeof martSaleUpload)['_output'];

/** POS-01 to POS-05, POS-08, POS-10, POS-14: tills opened and sales made on a device. */
@Injectable()
export class TillSalesService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    // POS-12: a forecourt till needs fuel.sale.record, not till.open; each handler checks which it is.
    this.handlers.register('till_sessions', {
      permission: null,
      permissionOf: (tx, entry) => tillPermission(tx, entry, 'till.open'),
      entitlement: 'mart.pos',
      apply: (tx, entry, context) =>
        this.open(tx, entry.id, newRecord(entry, tillOpening), context),
    });
    this.handlers.register('mart_sales', {
      permission: null,
      permissionOf: (tx, entry) => tillPermission(tx, entry, 'mart.sale.record'),
      entitlement: 'mart.pos',
      apply: (tx, entry, context) =>
        this.sell(tx, entry.id, newRecord(entry, martSaleUpload), context),
    });
  }

  /** POS-01: a till with its opening float, one per cashier per device at a time. */
  private async open(tx: TenantTx, id: string, input: Opening, context: SyncContext) {
    const shiftId = input.shift_id;
    // POS-12: a forecourt till is the shift's, one per shift.
    // POS-12: a forecourt till opened before its shift's count but uploaded after it is stored closed.
    let status: 'open' | 'closed' = 'open';
    if (shiftId) status = await checkForecourtOpening(tx, { ...input, shift_id: shiftId }, context);
    else await this.checkMartOpening(tx, input, context);
    const tradingDay = await tradingDayAt(tx, context.deviceAt);
    const nameOf = await namesOf(tx, [input.cashier_id]);
    await tx.insert(tillSessions).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      cashierId: input.cashier_id,
      cashierName: nameOf(input.cashier_id),
      openingFloatKobo: input.opening_float_kobo,
      status,
      openedAt: context.deviceAt,
      tradingDay,
      createdBy: context.userId,
      deviceId: context.deviceId,
      shiftId,
    });
    await this.leaveDevices(tx, context.stationId, tradingDay);
    await this.audit.record(tx, auditActorFor(context), {
      action: 'till.open',
      entityType: 'till_session',
      entityId: id,
      stationId: context.stationId,
      before: null,
      after: {
        cashierId: input.cashier_id,
        openingFloatKobo: input.opening_float_kobo.toString(),
        openedAt: context.deviceAt.toISOString(),
        tradingDay,
        ...(shiftId ? { shiftId } : {}),
        ...(status === 'closed' ? { status } : {}),
      },
      deviceAt: context.deviceAt,
    });
  }

  /** POS-01, ROLE-02: a mart till, one per cashier per device at a time. */
  private async checkMartOpening(tx: TenantTx, input: Opening, context: SyncContext) {
    need(context, 'till.open');
    if (input.cashier_id !== context.userId) {
      // ROLE-02: a manager opens a till for a cashier of this station; a cashier only their own.
      if (!managesHere(context.assignments, 'till.open', context.stationId))
        throw new SyncRejection('PERMISSION_DENIED', 'You can only open a till for yourself.');
      const roles = await rolesAt(tx, input.cashier_id, context.deviceAt);
      if (!roles || !effectiveGrant(roles.then, 'mart.sale.record', context.stationId))
        throw new SyncRejection(
          'NOT_A_CASHIER',
          'This person does not sell at this station’s till.',
        );
    }
    const [held] = await tx
      .select({ id: tillSessions.id })
      .from(tillSessions)
      .where(
        and(
          eq(tillSessions.cashierId, input.cashier_id),
          eq(tillSessions.deviceId, context.deviceId),
          sql`${tillSessions.status} <> 'closed'`,
          isNull(tillSessions.shiftId),
        ),
      );
    if (held)
      throw new SyncRejection(
        'TILL_ALREADY_OPEN',
        'This cashier already has a till open on this device.',
      );
  }

  /**
   * POS-14 (like SHF-13): a station's devices keep the tills of this trading day and the one before, with
   * their sales. Older closed tills stop downloading when a new till opens.
   */
  private async leaveDevices(tx: TenantTx, stationId: string, tradingDay: string) {
    await tx
      .update(tillSessions)
      .set({ offDeviceAt: new Date() })
      .where(
        and(
          eq(tillSessions.stationId, stationId),
          eq(tillSessions.status, 'closed'),
          isNull(tillSessions.offDeviceAt),
          lt(tillSessions.tradingDay, sql`${tradingDay}::date - 1`),
        ),
      );
  }

  /**
   * POS-02 to POS-05, POS-08: a sale, its lines and payments, and their stock entries. The server works
   * every amount out again and refuses a sale whose total differs from what the device charged; never
   * silently (hard rule 5). Stock may go below zero: a sale is never refused for it (INV-01).
   */
  private async sell(
    tx: TenantTx,
    id: string,
    input: Sale,
    context: SyncContext,
  ): Promise<SyncFlag | undefined> {
    const till = await openTill(tx, input.till_session_id, context);
    if (till.shiftId) {
      need(context, FORECOURT_SALE);
      await checkForecourtItems(tx, input.lines);
    } else need(context, 'mart.sale.record');
    await this.checkReceipt(tx, input, context);
    const items = await this.itemsOf(tx, input, context);
    const tradingDay = await tradingDayAt(tx, context.deviceAt);
    // POS-06: a free item is one a running promotion gives, in what this sale or a fuel sale earns.
    const freeNotes = await checkFreeLines(
      tx,
      input.lines,
      new Map(input.lines.map((line) => [line.id, items.get(line.id)!.factorMilli])),
      context,
      tradingDay,
    );
    const rateBp = await vatRateBpAt(tx, context.deviceAt);
    const lines = input.lines.map((line) => {
      const item = items.get(line.id)!;
      if (
        !isSellableQuantity(line.quantity_milli, quantityStepMilli(item.baseUnit, item.factorMilli))
      )
        throw new SyncRejection('INVALID_RECORD', `${item.name} cannot be sold in that quantity.`);
      if (line.price_source === 'manual' && !this.mayPriceByHand(context))
        throw new SyncRejection('PERMISSION_DENIED', 'Only a manager may type a price.');
      return { line, item };
    });
    const inputs: TillLineInput[] = lines.map(({ line, item }) => ({
      quantityMilli: line.quantity_milli,
      unitPriceKobo: line.unit_price_kobo,
      lineDiscountKobo: line.line_discount_kobo,
      vatStatus: item.vatStatus,
      free: line.promotion_id !== null,
    }));
    const totals = totalsOf(inputs, input.sale_discount_kobo, rateBp);
    // POS-06: above the cashier's limit a manager allows it, with their PIN on the device. The limit is
    // the one in force when the sale was made.
    const { discountLimitBp } = await cashierLimitsAt(tx, context.deviceAt);
    const { approvedBy, pin } = await approverOf(
      tx,
      'mart.discount.override',
      input.approved_by,
      saleDiscountNeedsManager(inputs, input.sale_discount_kobo, discountLimitBp),
      context,
    );
    if (totals.totalKobo !== input.total_kobo)
      throw new SyncRejection(
        'TOTAL_MISMATCH',
        `The sale's lines add up to ₦${formatNaira(totals.totalKobo)}, not ₦${formatNaira(input.total_kobo)}.`,
      );
    const payments = input.payments.map((payment) => ({
      method: payment.method,
      amountKobo: payment.amount_kobo,
      tenderedKobo: payment.method === 'cash' ? payment.tendered_kobo : null,
    }));
    if (!paymentsSettle(totals.totalKobo, payments))
      throw new SyncRejection('PAYMENTS_MISMATCH', 'The payments do not add up to the sale total.');
    if (payments.some((payment) => changeKobo(payment) === null))
      throw new SyncRejection('INVALID_RECORD', 'Less cash was handed over than it pays.');

    const common = {
      tenantId: context.tenantId,
      stationId: context.stationId,
      tillSessionId: input.till_session_id,
      saleId: id,
    };
    await tx.insert(martSales).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      tillSessionId: input.till_session_id,
      receiptNo: input.receipt_no,
      receiptSeq: input.receipt_seq,
      grossKobo: totals.grossKobo,
      discountKobo: totals.discountKobo,
      totalKobo: totals.totalKobo,
      vatKobo: totals.vatKobo,
      saleDiscountKobo: input.sale_discount_kobo,
      approvedBy,
      soldAt: context.deviceAt,
      tradingDay,
      createdBy: context.userId,
      deviceId: context.deviceId,
    });
    const lineRows = lines.map(({ line, item }, index) => {
      const charged = totals.lines[index]!;
      return {
        ...common,
        id: line.id,
        lineNo: index + 1,
        productId: line.product_id,
        unitId: line.unit_id,
        unitName: item.unitName,
        factorMilli: item.factorMilli,
        quantityMilli: line.quantity_milli,
        baseQuantityMilli: baseQuantityMilli(line.quantity_milli, item.factorMilli),
        unitPriceKobo: line.unit_price_kobo,
        priceSource: line.price_source,
        customerId: null,
        grossKobo: charged.grossKobo,
        lineDiscountKobo: charged.lineDiscountKobo,
        saleDiscountKobo: charged.saleDiscountKobo,
        netKobo: charged.netKobo,
        vatStatus: item.vatStatus,
        vatRateBp: charged.vatRateBp,
        vatKobo: charged.vatKobo,
        promotionId: line.promotion_id,
        fuelSaleId: line.fuel_sale_id,
        priceInForceKobo:
          // A free item costs nothing whatever its price, so it is never a price to correct.
          line.price_source === 'retail' &&
          !line.promotion_id &&
          item.priceKobo !== line.unit_price_kobo
            ? item.priceKobo
            : null,
      };
    });
    await tx.insert(martSaleLines).values(lineRows);
    // POS-06: a ₦0 sale of free items alone has no payment to store.
    if (input.payments.length > 0)
      await tx.insert(martSalePayments).values(
        input.payments.map((payment, index) => ({
          ...common,
          id: payment.id,
          method: payment.method,
          amountKobo: payment.amount_kobo,
          tenderedKobo: payments[index]!.tenderedKobo,
          changeKobo: payment.method === 'cash' ? changeKobo(payments[index]!) : null,
          reference: payment.reference,
        })),
      );
    // INV-01, BR-MRT-02: each line takes its quantity off the stock, in the item's base unit.
    await postStock(
      tx,
      lineRows.map((line) => ({
        tenantId: context.tenantId,
        stationId: context.stationId,
        productId: line.productId,
        quantityMilli: -line.baseQuantityMilli,
        entryType: 'sale' as const,
        sourceId: line.id,
        occurredAt: context.deviceAt,
        tradingDay,
      })),
    );
    if (totals.discountKobo > 0n)
      await this.audit.record(tx, auditActorFor(context), {
        action: 'mart_sale.discount',
        entityType: 'mart_sale',
        entityId: id,
        stationId: context.stationId,
        before: null,
        after: {
          receiptNo: input.receipt_no,
          grossKobo: totals.grossKobo.toString(),
          discountKobo: totals.discountKobo.toString(),
          saleDiscountKobo: input.sale_discount_kobo.toString(),
          approvedBy,
        },
        deviceAt: context.deviceAt,
      });
    const corrected = priceCorrected(lineRows, items);
    const noted: SyncFlag | undefined =
      freeNotes.length === 0
        ? corrected
        : {
            code: FREE_ITEM_TO_CHECK,
            reason: [
              `Free item to check on receipt ${input.receipt_no}: ${freeNotes.join('; ')}.`,
              corrected?.reason,
            ]
              .filter(Boolean)
              .join(' '),
          };
    const flag = bothFlags(
      await keepPinApproval(tx, pin, context, {
        kind: 'shop_discount',
        table: 'mart_sales',
        recordId: id,
        amountKobo: totals.discountKobo,
        about: `Receipt ${input.receipt_no}`,
      }),
      noted,
    );
    if (!till.late) return flag;
    const paid = input.payments.map((each) => ({
      method: each.method,
      amountKobo: each.amount_kobo,
    }));
    return madeBeforeCount(`sale on receipt ${input.receipt_no}, ${paidText(paid)}`, flag);
  }

  /**
   * POS-08: the number is the station's code, this device's code and a sequence the device has not used,
   * so two offline phones never make the same one. The unique keys refuse a repeat.
   */
  private async checkReceipt(tx: TenantTx, input: Sale, context: SyncContext) {
    const [here] = await tx
      .select({ station: stations.code, device: devices.code })
      .from(devices)
      .innerJoin(stations, eq(stations.id, devices.stationId))
      .where(eq(devices.id, context.deviceId));
    if (
      !here?.device ||
      input.receipt_no !== receiptNumber(here.station, here.device, input.receipt_seq)
    )
      throw new SyncRejection('BAD_RECEIPT_NUMBER', 'The receipt number is not this device’s.');
    const [used] = await tx
      .select({ id: martSales.id })
      .from(martSales)
      .where(
        or(
          eq(martSales.receiptNo, input.receipt_no),
          and(
            eq(martSales.deviceId, context.deviceId),
            eq(martSales.receiptSeq, input.receipt_seq),
          ),
        ),
      );
    if (used)
      throw new SyncRejection(
        'RECEIPT_NUMBER_USED',
        `Receipt ${input.receipt_no} was already used.`,
      );
  }

  /** BR-MRT-02: each line's item, its pack and factor, VAT status and price in force at the sale. */
  private async itemsOf(tx: TenantTx, input: Sale, context: SyncContext) {
    const productIds = [...new Set(input.lines.map((line) => line.product_id))];
    const found = await tx
      .select({
        id: products.id,
        name: products.name,
        kind: products.kind,
        unit: products.unit,
        vatStatus: products.vatStatus,
      })
      .from(products)
      .where(inArray(products.id, productIds));
    const byId = new Map(found.map((row) => [row.id, row]));
    const unitIds = input.lines.flatMap((line) => (line.unit_id ? [line.unit_id] : []));
    const units =
      unitIds.length === 0
        ? []
        : await tx
            .select({
              id: productUnits.id,
              productId: productUnits.productId,
              name: productUnits.name,
              factorMilli: productUnits.factorMilli,
            })
            .from(productUnits)
            .where(inArray(productUnits.id, unitIds));
    const unitById = new Map(units.map((row) => [row.id, row]));
    const priceRows = await tx
      .select()
      .from(prices)
      .where(
        and(
          inArray(prices.productId, productIds),
          isNull(prices.cancelledAt),
          or(isNull(prices.stationId), eq(prices.stationId, context.stationId)),
        ),
      );
    const items = new Map<
      string,
      {
        name: string;
        baseUnit: string;
        unitName: string;
        factorMilli: bigint;
        vatStatus: VatStatus;
        priceKobo: bigint | null;
      }
    >();
    for (const line of input.lines) {
      const product = byId.get(line.product_id);
      if (!product || product.kind !== 'mart')
        throw new SyncRejection('NOT_FOUND', 'An item of this sale is not in the mart catalogue.');
      const unit = line.unit_id ? unitById.get(line.unit_id) : null;
      if (line.unit_id && (!unit || unit.productId !== product.id))
        throw new SyncRejection('NOT_FOUND', `${product.name} is not sold in that pack.`);
      const price = packPriceAt(priceRows, product.id, context, unit ?? null);
      // POS-03: the shelf price is the one in force; an item with none can only be sold at a typed price.
      if (!price && line.price_source === 'retail' && !line.promotion_id)
        throw new SyncRejection('NO_PRICE', `${product.name} has no price yet.`);
      items.set(line.id, {
        name: product.name,
        baseUnit: product.unit,
        unitName: unit?.name ?? product.unit,
        factorMilli: unit?.factorMilli ?? BASE_FACTOR_MILLI,
        vatStatus: product.vatStatus as VatStatus,
        priceKobo: price,
      });
    }
    return items;
  }

  /** POS-03: a typed price needs the catalogue permission. TODO(PRD-GAP): or a manager's PIN at the till. */
  private mayPriceByHand(context: SyncContext): boolean {
    return (
      effectiveGrant(context.assignments, 'product.catalogue.manage', context.stationId) !== null
    );
  }
}

/** POS-06: the sale's amounts; a discount larger than what it comes off is refused, not thrown. */
function totalsOf(inputs: readonly TillLineInput[], saleDiscountKobo: bigint, rateBp: number) {
  try {
    return tillTotals(inputs, saleDiscountKobo, rateBp);
  } catch (error) {
    if (error instanceof RangeError)
      throw new SyncRejection('INVALID_RECORD', 'A discount is more than what it comes off.');
    throw error;
  }
}

/** POS-03, BR-MRT-02: the pack's own price in force, or the base unit's times the pack's factor. */
function packPriceAt(
  rows: readonly (typeof prices.$inferSelect)[],
  productId: string,
  context: SyncContext,
  unit: { id: string; factorMilli: bigint } | null,
): bigint | null {
  const at = (unitId: string | null) =>
    priceInForce(rows, productId, context.stationId, context.deviceAt, unitId)?.priceKobo ?? null;
  return packPriceKobo(unit && at(unit.id), at(null), unit?.factorMilli ?? BASE_FACTOR_MILLI);
}

/**
 * POS-03 (like SHF-03): a line sold at another price than the one in force at its time is never refused.
 * It keeps what the customer was charged, with the price in force beside it, for the managers.
 */
function priceCorrected(
  lines: readonly { id: string; unitPriceKobo: bigint; priceInForceKobo: bigint | null }[],
  items: ReadonlyMap<string, { name: string }>,
): SyncFlag | undefined {
  const changed = lines.filter((line) => line.priceInForceKobo !== null);
  if (changed.length === 0) return undefined;
  return {
    code: PRICE_CORRECTED,
    reason: `Price corrected: ${changed
      .map(
        (line) =>
          `${items.get(line.id)!.name} sold at ₦${formatNaira(line.unitPriceKobo)}, ₦${formatNaira(line.priceInForceKobo!)} in force`,
      )
      .join('; ')}.`,
  };
}
