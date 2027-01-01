import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lt,
  nozzles,
  pumps,
  shiftNozzles,
  shifts,
  sql,
  tanks,
  terminalTotals,
  type TenantTx,
} from '@dip-ledger/db';
import {
  effectiveGrant,
  meterReadingToMl,
  priceInForce,
  ROLE_KEYS,
  type RoleAssignment,
} from '@dip-ledger/domain';
import { shiftOpening } from '@dip-ledger/contracts';
import { AuditService } from '../../audit/audit.service.js';
import { ShiftAlertsService } from '../../notifications/shift-alerts.service.js';
import { rolesAt } from '../../staff/staff-access.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../../sync/sync-handlers.js';
import { namesOf, newRecord, pricesAt, tradingDayAt } from './shift-records.js';

type Opening = (typeof shiftOpening)['_output'];

/** SHF-01: opens a shift made on a device, with its nozzles, in one transaction. */
@Injectable()
export class ShiftOpeningService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
    private readonly alerts: ShiftAlertsService,
  ) {}

  onModuleInit(): void {
    this.handlers.register('shifts', {
      permission: 'shift.open',
      entitlement: 'forecourt.shifts',
      apply: (tx, entry, context) =>
        this.open(tx, entry.id, newRecord(entry, shiftOpening), context),
    });
  }

  private async open(tx: TenantTx, id: string, input: Opening, context: SyncContext) {
    const roles = await this.checkAttendant(tx, input.attendant_id, context);
    const chosen = await this.freeNozzles(
      tx,
      input.nozzles.map((nozzle) => nozzle.nozzle_id),
      context,
    );
    const opening = input.nozzles.map((nozzle) => {
      const known = chosen.get(nozzle.nozzle_id)!;
      // BR-SHF-03: whoever typed a reading other than the one they were shown must say why. A reading that
      // matches what the device showed but not what the server has (the device was offline) is accepted and
      // stays visible as a mismatch without a reason, for the alert (SHF-14).
      const typedOther = !sameMeter(nozzle.opening_meter, nozzle.previous_meter);
      if (typedOther && !nozzle.reason)
        throw new SyncRejection(
          'METER_REASON_REQUIRED',
          `Say why the meter of ${known.label} differs from its last reading.`,
        );
      return {
        tenantId: context.tenantId,
        stationId: context.stationId,
        shiftId: id,
        nozzleId: nozzle.nozzle_id,
        tankId: known.tankId,
        productId: known.productId,
        openingMeter: nozzle.opening_meter,
        previousMeter: known.meterReading,
        mismatchReason: typedOther ? nozzle.reason! : null,
        mismatchNote: typedOther ? nozzle.note : null,
      };
    });
    const tradingDay = await tradingDayAt(tx, context.deviceAt);
    const nameOf = await namesOf(tx, [input.attendant_id]);
    const [shift] = await tx
      .insert(shifts)
      .values({
        id,
        tenantId: context.tenantId,
        stationId: context.stationId,
        attendantId: input.attendant_id,
        attendantName: nameOf(input.attendant_id),
        attendantRole: roleHere(roles, context.stationId),
        mode: input.mode,
        openedAt: context.deviceAt,
        tradingDay,
        createdBy: context.userId,
        deviceId: context.deviceId,
      })
      .returning();
    await tx.insert(shiftNozzles).values(opening);
    await this.leaveDevices(tx, context.stationId, tradingDay);
    for (const nozzle of opening)
      if (!sameMeter(nozzle.openingMeter, nozzle.previousMeter)) {
        await tx
          .update(nozzles)
          .set({ meterReading: nozzle.openingMeter })
          .where(eq(nozzles.id, nozzle.nozzleId));
        await this.alerts.openedAtOtherMeter(tx, shift!, {
          ...nozzle,
          label: chosen.get(nozzle.nozzleId)!.label,
        });
      }
    await this.audit.record(tx, auditActorFor(context), {
      action: 'shift.open',
      entityType: 'shift',
      entityId: id,
      stationId: context.stationId,
      before: null,
      after: {
        attendantId: input.attendant_id,
        mode: input.mode,
        openedAt: context.deviceAt.toISOString(),
        tradingDay,
        nozzles: opening.map((nozzle) => ({
          nozzleId: nozzle.nozzleId,
          openingMeter: nozzle.openingMeter,
          previousMeter: nozzle.previousMeter,
          mismatchReason: nozzle.mismatchReason,
          mismatchNote: nozzle.mismatchNote,
        })),
      },
      deviceAt: context.deviceAt,
    });
  }

  /**
   * SHF-13, SHF-15: a station's devices keep the reports of this trading day and the one before. A new
   * shift is when the day moves on, so older closed shifts stop downloading then.
   */
  private async leaveDevices(tx: TenantTx, stationId: string, tradingDay: string) {
    const oldest = sql`${tradingDay}::date - 1`;
    const offDeviceAt = new Date();
    await tx
      .update(shifts)
      .set({ offDeviceAt })
      .where(
        and(
          eq(shifts.stationId, stationId),
          eq(shifts.status, 'closed'),
          isNull(shifts.offDeviceAt),
          lt(shifts.tradingDay, oldest),
        ),
      );
    await tx
      .update(terminalTotals)
      .set({ offDeviceAt })
      .where(
        and(
          eq(terminalTotals.stationId, stationId),
          isNull(terminalTotals.offDeviceAt),
          lt(terminalTotals.tradingDay, oldest),
        ),
      );
  }

  /** SHF-01, ROLE-02: attendants open their own shifts; a manager opens one for anyone who sells here. */
  private async checkAttendant(
    tx: TenantTx,
    attendantId: string,
    context: SyncContext,
  ): Promise<readonly RoleAssignment[]> {
    const grant = effectiveGrant(context.assignments, 'shift.open', context.stationId);
    if (attendantId === context.userId) return context.assignments;
    if (grant?.scope === 'own')
      throw new SyncRejection('PERMISSION_DENIED', 'You can only open a shift for yourself.');
    const roles = await rolesAt(tx, attendantId, context.deviceAt);
    if (!roles || !effectiveGrant(roles.then, 'fuel.sale.record', context.stationId))
      throw new SyncRejection(
        'NOT_AN_ATTENDANT',
        'This person does not sell fuel at this station.',
      );
    return roles.then;
  }

  /** BR-SHF-01, SET-06: the nozzles, locked; refused when one is gone, out of service or in a shift. */
  private async freeNozzles(tx: TenantTx, ids: string[], context: SyncContext) {
    const rows = await tx
      .select({
        id: nozzles.id,
        name: nozzles.name,
        pump: pumps.name,
        tankId: nozzles.tankId,
        productId: tanks.productId,
        meterReading: nozzles.meterReading,
        outOfServiceAt: pumps.outOfServiceAt,
      })
      .from(nozzles)
      .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
      .innerJoin(tanks, eq(tanks.id, nozzles.tankId))
      .where(
        and(
          inArray(nozzles.id, ids),
          eq(nozzles.stationId, context.stationId),
          isNull(nozzles.archivedAt),
          isNull(pumps.archivedAt),
        ),
      )
      .orderBy(asc(nozzles.id))
      .for('update', { of: [nozzles, pumps] });
    if (rows.length !== ids.length)
      throw new SyncRejection('NOT_FOUND', 'A nozzle is not at this station any more.');
    const label = (row: (typeof rows)[number]) => `${row.pump} ${row.name}`;
    const broken = rows.filter(
      (row) => row.outOfServiceAt !== null && row.outOfServiceAt <= context.deviceAt,
    );
    if (broken.length > 0)
      throw new SyncRejection(
        'OUT_OF_SERVICE',
        `${broken.map(label).join(', ')} is out of service.`,
      );
    // SHF-01 (ADR 0007, item 5): no shift opens on a product with no price. Its sales would have no value
    // and the shift could never close (BR-SHF-04).
    const prices = await pricesAt(
      tx,
      rows.map((row) => row.productId),
      context.stationId,
    );
    const unpriced = rows.filter(
      (row) => !priceInForce(prices, row.productId, context.stationId, context.deviceAt),
    );
    if (unpriced.length > 0)
      throw new SyncRejection(
        'NO_PRICE',
        `${unpriced.map(label).join(', ')} has no price yet. Ask a manager to set the price.`,
      );
    const held = await tx
      .select({ nozzleId: shiftNozzles.nozzleId })
      .from(shiftNozzles)
      .where(and(inArray(shiftNozzles.nozzleId, ids), isNull(shiftNozzles.releasedAt)));
    // TODO(PRD-GAP): BR-SHF-01, two phones that were offline opened the same nozzle. Is the later shift refused also when
    // the earlier one was closed before the server heard of either? Meanwhile it is taken, and a manager hears that
    // its opening meter is not the last closing one (SHF-14).
    if (held.length > 0)
      throw new SyncRejection(
        'NOZZLE_IN_USE',
        `${rows
          .filter((row) => held.some((nozzle) => nozzle.nozzleId === row.id))
          .map(label)
          .join(', ')} is already in an open shift.`,
      );
    return new Map(rows.map((row) => [row.id, { ...row, label: label(row) }]));
  }
}

const sameMeter = (a: string, b: string) => meterReadingToMl(a) === meterReadingToMl(b);

/**
 * SHF-15 (ADR 0007 item 12): the role the shift's report shows beside the worker's name: the first of
 * owner, station manager, pump attendant, ... that they held at this station when the shift opened.
 */
function roleHere(roles: readonly RoleAssignment[], stationId: string): string | null {
  const here = new Set(
    roles
      .filter((role) => role.stationId === null || role.stationId === stationId)
      .map((r) => r.role),
  );
  return ROLE_KEYS.find((key) => here.has(key)) ?? null;
}
