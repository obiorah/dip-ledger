import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  and,
  eq,
  fuelSales,
  fuelSaleVoids,
  nozzles,
  pumps,
  shiftNozzles,
  shifts,
  type TenantTx,
} from '@dip-ledger/db';
import {
  ATTENDANT_VOID_MS,
  effectiveGrant,
  formatNaira,
  lineAmountKobo,
  priceInForce,
  quantityForAmount,
} from '@dip-ledger/domain';
import { fuelSaleUpload, fuelSaleVoidUpload, PRICE_CORRECTED } from '@dip-ledger/contracts';
import { AuditService } from '../../audit/audit.service.js';
import { ShiftAlertsService } from '../../notifications/shift-alerts.service.js';
import { keepPinApproval, namedApprover, type NamedApprover } from '../../sync/pin-approvals.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
  type SyncFlag,
} from '../../sync/sync-handlers.js';
import { newRecord, pricesAt, tradingDayAt } from './shift-records.js';

type Sale = (typeof fuelSaleUpload)['_output'];
type Void = (typeof fuelSaleVoidUpload)['_output'];

/** SHF-02 to SHF-06: fuel sales of an open shift, and their voids. */
@Injectable()
export class FuelSalesService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
    private readonly alerts: ShiftAlertsService,
  ) {}

  onModuleInit(): void {
    this.handlers.register('fuel_sales', {
      permission: 'fuel.sale.record',
      entitlement: 'forecourt.shifts',
      apply: (tx, entry, context) =>
        this.record(tx, entry.id, newRecord(entry, fuelSaleUpload), context),
    });
    this.handlers.register('fuel_sale_voids', {
      permission: 'fuel.sale.record',
      entitlement: 'forecourt.shifts',
      apply: (tx, entry, context) =>
        this.void(tx, entry.id, newRecord(entry, fuelSaleVoidUpload), context),
    });
  }

  private async record(
    tx: TenantTx,
    id: string,
    input: Sale,
    context: SyncContext,
  ): Promise<SyncFlag | undefined> {
    const [at] = await tx
      .select({
        attendantId: shifts.attendantId,
        status: shifts.status,
        mode: shifts.mode,
        productId: shiftNozzles.productId,
        outOfServiceAt: pumps.outOfServiceAt,
      })
      .from(shiftNozzles)
      .innerJoin(shifts, eq(shifts.id, shiftNozzles.shiftId))
      .innerJoin(nozzles, eq(nozzles.id, shiftNozzles.nozzleId))
      .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
      .where(
        and(
          eq(shiftNozzles.shiftId, input.shift_id),
          eq(shiftNozzles.nozzleId, input.nozzle_id),
          eq(shiftNozzles.stationId, context.stationId),
        ),
      )
      // The shift can't close between this check and the sale (closing locks it).
      .for('share', { of: shifts });
    if (!at) throw new SyncRejection('NOT_FOUND', 'The shift does not have this nozzle.');
    assertOwnShift(at.attendantId, context);
    if (at.status !== 'open') throw new SyncRejection('SHIFT_CLOSED', 'The shift is closed.');
    if (at.mode !== 'per_transaction')
      throw new SyncRejection('TOTALS_MODE', 'This shift records totals, not single sales.');
    const asCalculated =
      input.entered_as === 'litres'
        ? lineAmountKobo(input.quantity_milli, input.unit_price_kobo) === input.amount_kobo
        : quantityForAmount(input.amount_kobo, input.unit_price_kobo) === input.quantity_milli;
    if (!asCalculated)
      throw new SyncRejection(
        'INVALID_RECORD',
        'The litres and the amount do not match the price.',
      );
    // SHF-03 (ADR 0007 item 4): a sale at an out-of-date price is never refused or dropped. It keeps the
    // device's price and amount, as the customer was charged, with the price in force at its time beside
    // them; the sale is valued at that price, and marked "price corrected" for the managers. Expected sales
    // value still comes from the meters (BR-SHF-05).
    const inForce = await this.priceAt(tx, at.productId, context);
    const outOfService = at.outOfServiceAt !== null && at.outOfServiceAt <= context.deviceAt;
    await tx.insert(fuelSales).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      shiftId: input.shift_id,
      nozzleId: input.nozzle_id,
      productId: at.productId,
      enteredAs: input.entered_as,
      quantityMilli: input.quantity_milli,
      unitPriceKobo: input.unit_price_kobo,
      amountKobo: input.amount_kobo,
      priceInForceKobo: inForce,
      method: input.method,
      reference: input.reference,
      outOfService,
      soldAt: context.deviceAt,
      tradingDay: await tradingDayAt(tx, context.deviceAt),
      createdBy: context.userId,
      deviceId: context.deviceId,
    });
    if (outOfService)
      await this.alerts.soldOutOfService(tx, {
        id,
        tenantId: context.tenantId,
        stationId: context.stationId,
        shiftId: input.shift_id,
        nozzleId: input.nozzle_id,
      });
    return priceCorrected(input, inForce);
  }

  private async void(
    tx: TenantTx,
    id: string,
    input: Void,
    context: SyncContext,
  ): Promise<SyncFlag | undefined> {
    const [sale] = await tx
      .select({
        id: fuelSales.id,
        shiftId: fuelSales.shiftId,
        nozzleId: fuelSales.nozzleId,
        soldAt: fuelSales.soldAt,
        quantityMilli: fuelSales.quantityMilli,
        amountKobo: fuelSales.amountKobo,
        method: fuelSales.method,
        attendantId: shifts.attendantId,
        status: shifts.status,
        voidId: fuelSaleVoids.id,
        pump: pumps.name,
        nozzle: nozzles.name,
      })
      .from(fuelSales)
      .innerJoin(shifts, eq(shifts.id, fuelSales.shiftId))
      .innerJoin(nozzles, eq(nozzles.id, fuelSales.nozzleId))
      .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
      .leftJoin(fuelSaleVoids, eq(fuelSaleVoids.saleId, fuelSales.id))
      .where(and(eq(fuelSales.id, input.sale_id), eq(fuelSales.stationId, context.stationId)))
      .for('share', { of: shifts });
    if (!sale) throw new SyncRejection('NOT_FOUND', 'There is no such sale at this station.');
    assertOwnShift(sale.attendantId, context);
    if (sale.voidId) throw new SyncRejection('ALREADY_VOIDED', 'This sale is already voided.');
    if (sale.status !== 'open') throw new SyncRejection('SHIFT_CLOSED', 'The shift is closed.');
    const { approvedBy, pin } = await this.approver(
      tx,
      sale.soldAt,
      input.approved_by ?? null,
      context,
    );
    await tx.insert(fuelSaleVoids).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      shiftId: sale.shiftId,
      saleId: sale.id,
      reason: input.reason,
      note: input.note,
      createdBy: context.userId,
      approvedBy,
      voidedAt: context.deviceAt,
      deviceId: context.deviceId,
    });
    await this.audit.record(tx, auditActorFor(context), {
      action: 'fuel_sale.void',
      entityType: 'fuel_sale',
      entityId: sale.id,
      stationId: context.stationId,
      before: {
        nozzleId: sale.nozzleId,
        quantityMilli: sale.quantityMilli.toString(),
        amountKobo: sale.amountKobo.toString(),
        method: sale.method,
      },
      after: { voidId: id, approvedBy },
      reason: input.note ? `${input.reason}: ${input.note}` : input.reason,
      deviceAt: context.deviceAt,
    });
    return keepPinApproval(tx, pin, context, {
      kind: 'fuel_void',
      table: 'fuel_sale_voids',
      recordId: id,
      amountKobo: sale.amountKobo,
      about: `Fuel sale on ${sale.pump} ${sale.nozzle}`,
    });
  }

  /**
   * SHF-06: null when the attendant voids within two minutes. Otherwise a manager: the person voiding, when
   * they manage the station, or the one whose PIN the device checked (`pin`), who finds it on their own list.
   */
  private async approver(
    tx: TenantTx,
    soldAt: Date,
    named: string | null,
    context: SyncContext,
  ): Promise<{ approvedBy: string | null; pin: NamedApprover | null }> {
    if (isManager(context.assignments, context.stationId))
      return { approvedBy: context.userId, pin: null };
    if (named) {
      const pin = await namedApprover(
        tx,
        named,
        (roles) => isManager(roles, context.stationId),
        context,
      );
      return { approvedBy: pin.userId, pin };
    }
    const age = context.deviceAt.getTime() - soldAt.getTime();
    if (age > ATTENDANT_VOID_MS)
      throw new SyncRejection(
        'MANAGER_PIN_REQUIRED',
        'After 2 minutes a manager must approve a void.',
      );
    return { approvedBy: null, pin: null };
  }

  private async priceAt(tx: TenantTx, productId: string, context: SyncContext) {
    const rows = await pricesAt(tx, [productId], context.stationId);
    return priceInForce(rows, productId, context.stationId, context.deviceAt)?.priceKobo ?? null;
  }
}

/** SHF-02: an attendant sells only in their own shift. */
function assertOwnShift(attendantId: string, context: SyncContext) {
  if (attendantId !== context.userId && !isManager(context.assignments, context.stationId))
    throw new SyncRejection('PERMISSION_DENIED', 'This is another attendant’s shift.');
}

function isManager(assignments: SyncContext['assignments'], stationId: string): boolean {
  const scope = effectiveGrant(assignments, 'fuel.sale.record', stationId)?.scope;
  return scope === 'station' || scope === 'company';
}

/** SHF-03 (ADR 0007 item 4): the note on a sale made at another price than the one in force at its time. */
function priceCorrected(sale: Sale, inForce: bigint | null): SyncFlag | undefined {
  if (inForce === null || inForce === sale.unit_price_kobo) return undefined;
  const value = lineAmountKobo(sale.quantity_milli, inForce);
  return {
    code: PRICE_CORRECTED,
    reason:
      `Price corrected: sold at ₦${formatNaira(sale.unit_price_kobo)}, but ₦${formatNaira(inForce)} was in ` +
      `force then. The sale is valued at ₦${formatNaira(value)}; the customer paid ₦${formatNaira(sale.amount_kobo)}.`,
  };
}
