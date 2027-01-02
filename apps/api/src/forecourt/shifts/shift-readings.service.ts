import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  and,
  eq,
  isNull,
  memberships,
  nozzles,
  pumps,
  pumpTests,
  shiftNozzles,
  shiftPriceReadings,
  users,
  type TenantTx,
} from '@dip-ledger/db';
import { priceSegments } from '@dip-ledger/domain';
import { priceReadingUpload, pumpTestUpload } from '@dip-ledger/contracts';
import { AuditService } from '../../audit/audit.service.js';
import { rolesAt } from '../../staff/staff-access.js';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../../sync/sync-handlers.js';
import { closesForOthers, lockedShift, newRecord, pricesAt } from './shift-records.js';

type PriceReading = (typeof priceReadingUpload)['_output'];
type PumpTest = (typeof pumpTestUpload)['_output'];

/**
 * What is read and tested while a shift is open: the meter at a price change (BR-SHF-05) and pump tests
 * (SHF-08). The closing uses both.
 */
@Injectable()
export class ShiftReadingsService implements OnModuleInit {
  constructor(
    private readonly audit: AuditService,
    private readonly handlers: SyncHandlerRegistry,
  ) {}

  onModuleInit(): void {
    this.handlers.register('shift_price_readings', {
      permission: 'shift.close',
      entitlement: 'forecourt.shifts',
      apply: (tx, entry, context) =>
        this.read(tx, entry.id, newRecord(entry, priceReadingUpload), context),
    });
    // SHF-08 (ADR 0007 item 7): managers and storekeepers record pump tests, attendants don't (section 5),
    // and a test belongs to an open shift on the nozzle.
    this.handlers.register('pump_tests', {
      permission: 'pump.test.record',
      entitlement: 'forecourt.shifts',
      apply: (tx, entry, context) =>
        this.test(tx, entry.id, newRecord(entry, pumpTestUpload), context),
    });
  }

  private async read(tx: TenantTx, id: string, input: PriceReading, context: SyncContext) {
    const { shift, productId, label } = await this.openNozzle(
      tx,
      input.shift_id,
      input.nozzle_id,
      context,
    );
    if (shift.attendantId !== context.userId && !closesForOthers(context))
      throw new SyncRejection('PERMISSION_DENIED', 'This is another attendant’s shift.');
    const segments = priceSegments(
      await pricesAt(tx, [productId], context.stationId),
      productId,
      context.stationId,
      shift.openedAt,
      // DEV-04: a time before the shift opened says nothing of when the price changed.
      context.deviceAt < shift.openedAt ? new Date() : context.deviceAt,
    );
    const changed = segments
      ?.slice(1)
      .some(({ from }) => from.getTime() === input.effective_at.getTime());
    if (!changed)
      throw new SyncRejection(
        'NO_PRICE_CHANGE',
        `The price of ${label} did not change then during this shift.`,
      );
    await tx.insert(shiftPriceReadings).values({
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      shiftId: shift.id,
      nozzleId: input.nozzle_id,
      effectiveAt: input.effective_at,
      meter: input.meter,
      readAt: context.deviceAt,
      createdBy: context.userId,
      deviceId: context.deviceId,
    });
    await this.audit.record(tx, auditActorFor(context), {
      action: 'shift.price_reading',
      entityType: 'shift',
      entityId: shift.id,
      stationId: context.stationId,
      after: {
        readingId: id,
        nozzleId: input.nozzle_id,
        effectiveAt: input.effective_at.toISOString(),
        meter: input.meter,
      },
      deviceAt: context.deviceAt,
    });
  }

  /**
   * SHF-08 (ADR 0007 item 7): the witness is an active member of staff of this station, or of the whole
   * company, at the time of the test, and not the person recording it.
   */
  private async witness(
    tx: TenantTx,
    staffNumber: string,
    context: SyncContext,
  ): Promise<{ userId: string; name: string }> {
    const [member] = await tx
      .select({ userId: memberships.userId, name: users.name })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.staffNumber, staffNumber), isNull(memberships.deactivatedAt)));
    const roles = member ? await rolesAt(tx, member.userId, context.deviceAt) : null;
    const here = roles?.then.some(
      (role) => role.stationId === null || role.stationId === context.stationId,
    );
    if (!member || !here)
      throw new SyncRejection(
        'WITNESS_NOT_STAFF',
        `Staff number ${staffNumber} is not staff of this station. The witness must be.`,
      );
    if (member.userId === context.userId)
      throw new SyncRejection('WITNESS_IS_RECORDER', 'Someone else must witness the test.');
    return member;
  }

  private async test(tx: TenantTx, id: string, input: PumpTest, context: SyncContext) {
    const shared = {
      id,
      tenantId: context.tenantId,
      stationId: context.stationId,
      testedAt: context.deviceAt,
      createdBy: context.userId,
      deviceId: context.deviceId,
    };
    if (input.reverses_id == null) {
      const { shift } = await this.openNozzle(tx, input.shift_id, input.nozzle_id, context);
      const witness = await this.witness(tx, input.witness_staff_number, context);
      await tx.insert(pumpTests).values({
        ...shared,
        shiftId: shift.id,
        nozzleId: input.nozzle_id,
        dispensedMilli: input.dispensed_milli,
        returnedMilli: input.returned_milli,
        witness: witness.name,
        witnessId: witness.userId,
      });
      await this.audit.record(tx, auditActorFor(context), {
        action: 'pump_test.record',
        entityType: 'pump_test',
        entityId: id,
        stationId: context.stationId,
        after: {
          shiftId: shift.id,
          nozzleId: input.nozzle_id,
          dispensedMilli: input.dispensed_milli.toString(),
          returnedMilli: input.returned_milli.toString(),
          witness: witness.name,
          witnessId: witness.userId,
        },
        deviceAt: context.deviceAt,
      });
      return;
    }
    const [test] = await tx
      .select()
      .from(pumpTests)
      .where(and(eq(pumpTests.id, input.reverses_id), eq(pumpTests.stationId, context.stationId)));
    if (!test || test.reversesId)
      throw new SyncRejection('NOT_FOUND', 'There is no such pump test at this station.');
    // Locks the shift, so the same test can't be taken back twice at once.
    await this.openNozzle(tx, test.shiftId, test.nozzleId, context);
    const [earlier] = await tx
      .select({ id: pumpTests.id })
      .from(pumpTests)
      .where(eq(pumpTests.reversesId, test.id));
    if (earlier) throw new SyncRejection('ALREADY_REVERSED', 'This test was already taken back.');
    await tx.insert(pumpTests).values({
      ...shared,
      shiftId: test.shiftId,
      nozzleId: test.nozzleId,
      dispensedMilli: test.dispensedMilli,
      returnedMilli: test.returnedMilli,
      witness: test.witness,
      reversesId: test.id,
      reason: input.reason,
    });
    await this.audit.record(tx, auditActorFor(context), {
      action: 'pump_test.reverse',
      entityType: 'pump_test',
      entityId: test.id,
      stationId: context.stationId,
      before: {
        nozzleId: test.nozzleId,
        dispensedMilli: test.dispensedMilli.toString(),
        returnedMilli: test.returnedMilli.toString(),
      },
      after: { reversedBy: id },
      reason: input.reason,
      deviceAt: context.deviceAt,
    });
  }

  /** A nozzle of an open shift. Locks the shift, so it can't close meanwhile. */
  private async openNozzle(tx: TenantTx, shiftId: string, nozzleId: string, context: SyncContext) {
    const shift = await lockedShift(tx, shiftId, context.stationId);
    const [held] = await tx
      .select({ productId: shiftNozzles.productId, name: nozzles.name, pump: pumps.name })
      .from(shiftNozzles)
      .innerJoin(nozzles, eq(nozzles.id, shiftNozzles.nozzleId))
      .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
      .where(and(eq(shiftNozzles.shiftId, shift.id), eq(shiftNozzles.nozzleId, nozzleId)));
    if (!held) throw new SyncRejection('NOT_FOUND', 'The shift does not have this nozzle.');
    if (shift.status !== 'open') throw new SyncRejection('SHIFT_CLOSED', 'The shift is closed.');
    return { shift, productId: held.productId, label: `${held.pump} ${held.name}` };
  }
}
