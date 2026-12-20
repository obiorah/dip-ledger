import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  shiftClosings,
  shiftDeclarations,
  shiftNozzles,
  shiftReopenings,
  shifts,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { effectiveGrant } from '@dip-ledger/domain';
import type { shiftCorrectionInput } from '@dip-ledger/contracts';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantAuth } from '../../common/http.js';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { actorOf, tenantContext } from '../../staff/staff-access.js';
import { SyncRejection } from '../../sync/sync-handlers.js';
import { ShiftClosingService } from './shift-closing.service.js';
import { lockedShift } from './shift-records.js';

type Correction = (typeof shiftCorrectionInput)['_output'];

/** Answers to something that changed since the person opened the page. */
const CONFLICTS = ['SHIFT_NOT_CLOSED', 'SHIFT_NOT_REOPENED'];

/**
 * SHF-17, BR-SHF-12: an owner opens a closed shift again, with a reason, and enters its closing as it should
 * have been. That is the closing's next version; the highest one counts and the earlier ones stay. Later
 * modules that post from a shift (tank stock, the cash book) reverse and post again by the same versions.
 *
 * TODO(PRD-GAP): BR-SHF-12 says corrections are made "by an owner reopening it". May a manager then enter the
 * figures? For now the owner does both, in the back office. And which records may change? For now the meters,
 * the card and transfer totals and the cash; single sales, pump tests and readings at a price change stay.
 */
@Injectable()
export class ShiftReopeningService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly closings: ShiftClosingService,
    private readonly notifications: NotificationsService,
  ) {}

  reopen(auth: TenantAuth, shiftId: string, input: { reason: string }): Promise<void> {
    return this.change(auth, shiftId, async (tx, shift) => {
      if (shift.status !== 'closed')
        throw new SyncRejection('SHIFT_NOT_CLOSED', 'Only a closed shift can be reopened.');
      const { closing } = await latest(tx, shift.id);
      await tx.insert(shiftReopenings).values({
        id: randomUUID(),
        tenantId: shift.tenantId,
        stationId: shift.stationId,
        shiftId: shift.id,
        closingId: closing.id,
        reason: input.reason,
        reopenedBy: auth.userId,
      });
      // Its station's devices may need it again: for a recount, or to accept the new variance.
      await tx
        .update(shifts)
        .set({ status: 'reopened', offDeviceAt: null })
        .where(eq(shifts.id, shift.id));
      await this.audit.record(tx, actorOf(auth), {
        action: 'shift.reopen',
        entityType: 'shift',
        entityId: shift.id,
        stationId: shift.stationId,
        before: { status: shift.status, closingId: closing.id, version: closing.version },
        after: { status: 'reopened' },
        reason: input.reason,
      });
    });
  }

  correct(auth: TenantAuth, shiftId: string, input: Correction): Promise<void> {
    return this.change(auth, shiftId, async (tx, shift) => {
      if (shift.status !== 'reopened')
        throw new SyncRejection('SHIFT_NOT_REOPENED', 'This shift is not open for correction.');
      const { closing: wrong, declaration } = await latest(tx, shift.id);
      const closing = new Map(input.nozzles.map((each) => [each.nozzleId, each.closingMeter]));
      const after = await this.closings.closeVersion(
        tx,
        {
          tenantId: shift.tenantId,
          stationId: shift.stationId,
          userId: auth.userId,
          deviceId: null,
          deviceAt: new Date(),
        },
        {
          id: randomUUID(),
          shift,
          version: wrong.version + 1,
          // The shift ended when it ended, so the same prices apply (BR-SHF-05).
          closedAt: wrong.closedAt,
          closing,
          opening: new Map(input.nozzles.map((each) => [each.nozzleId, each.openingMeter])),
          nonCash: input,
          cash: { declared_cash_kobo: input.declaredCashKobo },
        },
      );
      await this.closings.setMeters(tx, await lastOnNozzle(tx, shift, closing), wrong.closedAt);
      await this.audit.record(tx, actorOf(auth), {
        action: 'shift.correct',
        entityType: 'shift',
        entityId: shift.id,
        stationId: shift.stationId,
        before: {
          status: shift.status,
          closingId: wrong.id,
          version: wrong.version,
          expectedSalesKobo: wrong.expectedSalesKobo.toString(),
          cardKobo: declaration.cardKobo.toString(),
          transferKobo: declaration.transferKobo.toString(),
          declaredCashKobo: declaration.declaredCashKobo.toString(),
          varianceKobo: declaration.varianceKobo.toString(),
        },
        after,
      });
    });
  }

  private async change(
    auth: TenantAuth,
    shiftId: string,
    work: (tx: TenantTx, shift: typeof shifts.$inferSelect) => Promise<void>,
  ): Promise<void> {
    try {
      await this.db.withTenant(tenantContext(auth), async (tx) => {
        const [at] = await tx
          .select({ stationId: shifts.stationId })
          .from(shifts)
          .where(eq(shifts.id, shiftId));
        if (!at || !effectiveGrant(auth.assignments, 'shift.reopen', at.stationId))
          throw new SyncRejection('NOT_FOUND', 'There is no such shift.');
        await work(tx, await lockedShift(tx, shiftId, at.stationId));
      });
    } catch (error) {
      if (!(error instanceof SyncRejection)) throw error;
      const body = { code: error.code, message: error.reason };
      if (error.code === 'NOT_FOUND') throw new NotFoundException(body);
      if (CONFLICTS.includes(error.code)) throw new ConflictException(body);
      throw new BadRequestException(body);
    }
    this.notifications.announce(auth.tenantId);
  }
}

/** The version of a closed shift that counts, with the count of its cash that counts. */
async function latest(tx: TenantTx, shiftId: string) {
  const [row] = await tx
    .select({ closing: shiftClosings, declaration: shiftDeclarations })
    .from(shiftDeclarations)
    .innerJoin(shiftClosings, eq(shiftClosings.id, shiftDeclarations.closingId))
    .where(eq(shiftDeclarations.shiftId, shiftId))
    .orderBy(desc(shiftClosings.version), desc(shiftDeclarations.attempt))
    .limit(1);
  return row!;
}

/** BR-SHF-03: the corrected meters no later shift has started from, which the next one should. */
async function lastOnNozzle(
  tx: TenantTx,
  shift: typeof shifts.$inferSelect,
  closing: ReadonlyMap<string, string>,
) {
  const later = await tx
    .select({ nozzleId: shiftNozzles.nozzleId })
    .from(shiftNozzles)
    .innerJoin(shifts, eq(shifts.id, shiftNozzles.shiftId))
    .where(
      and(inArray(shiftNozzles.nozzleId, [...closing.keys()]), gt(shifts.openedAt, shift.openedAt)),
    );
  return new Map(
    [...closing].filter(([nozzleId]) => !later.some((each) => each.nozzleId === nozzleId)),
  );
}
