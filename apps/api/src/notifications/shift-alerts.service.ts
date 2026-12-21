import { Injectable } from '@nestjs/common';
import {
  desc,
  eq,
  nozzles,
  pumps,
  shiftClosings,
  shiftDeclarations,
  shifts,
  type TenantTx,
} from '@dip-ledger/db';
import {
  hasRepeatedShortages,
  LONG_SHIFT_MS,
  SHIFT_ALERTS_TO,
  type NotificationParams,
  type NotificationType,
} from '@dip-ledger/domain';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import { NotificationsService } from './notifications.service.js';

type Shift = Pick<
  typeof shifts.$inferSelect,
  'id' | 'tenantId' | 'stationId' | 'attendantId' | 'openedAt'
>;

/** SHF-14: what a shift raises. Each is written in the transaction that found it. */
@Injectable()
export class ShiftAlertsService {
  constructor(private readonly notifications: NotificationsService) {}

  /** BR-SHF-03: a nozzle opened at another reading than its last one. */
  async openedAtOtherMeter(
    tx: TenantTx,
    shift: Shift,
    nozzle: { nozzleId: string; label: string; openingMeter: string; previousMeter: string },
  ) {
    await this.alert(tx, shift, 'meter_anomaly', `meter:${shift.id}:${nozzle.nozzleId}`, {
      nozzle: nozzle.label,
      meter: nozzle.openingMeter,
      previousMeter: nozzle.previousMeter,
    });
  }

  /** SET-06. */
  async soldOutOfService(
    tx: TenantTx,
    sale: {
      id: string;
      tenantId: string;
      stationId: string;
      shiftId: string;
      nozzleId: string;
    },
  ) {
    const [nozzle] = await tx
      .select({ name: nozzles.name, pump: pumps.name })
      .from(nozzles)
      .innerJoin(pumps, eq(pumps.id, nozzles.pumpId))
      .where(eq(nozzles.id, sale.nozzleId));
    await this.notifications.raise(tx, {
      tenantId: sale.tenantId,
      stationId: sale.stationId,
      type: 'out_of_service_sale',
      entityType: 'shift',
      entityId: sale.shiftId,
      dedupeKey: `out-of-service:${sale.id}`,
      params: nozzle ? { nozzle: `${nozzle.pump} ${nozzle.name}` } : {},
      to: await this.managers(tx, sale.stationId),
    });
  }

  /** Open longer than 16 hours at `at`. Seen by the worker while it is open, or when it closes late. */
  async openTooLong(tx: TenantTx, shift: Shift, at: Date) {
    if (at.getTime() - shift.openedAt.getTime() <= LONG_SHIFT_MS) return;
    await this.alert(tx, shift, 'long_shift', `long:${shift.id}`, await this.attendant(tx, shift));
  }

  /** SHF-11, BR-SHF-08: the cash was counted, and what it leaves for someone to decide or know. */
  async counted(
    tx: TenantTx,
    shift: Shift,
    count: {
      declarationId: string;
      band: string;
      varianceKobo: bigint;
      tier1Kobo: bigint;
      by: string;
    },
  ) {
    const person = await this.attendant(tx, shift);
    const params = { ...person, varianceKobo: count.varianceKobo.toString() };
    const approvers = (tier: 'tier1' | 'tier2') =>
      this.notifications.holders(tx, `shift.variance.approve.${tier}`, shift.stationId);
    const raise = (type: NotificationType, to: string[]) =>
      this.notifications.raise(tx, {
        tenantId: shift.tenantId,
        stationId: shift.stationId,
        type,
        entityType: 'shift',
        entityId: shift.id,
        dedupeKey: `${type}:${count.declarationId}`,
        params,
        to,
      });
    if (count.band !== 'automatic') {
      // ROLE-03: those who may decide on this one, or the owners when nobody else may.
      const others = (await approvers(count.band === 'owner' ? 'tier2' : 'tier1')).filter(
        (userId) => userId !== shift.attendantId && userId !== count.by,
      );
      await raise('approval_requested', others.length > 0 ? others : await approvers('tier2'));
    }
    if (count.band === 'owner') await raise('variance_above_tier2', await approvers('tier1'));
    if (
      count.varianceKobo < -count.tier1Kobo &&
      hasRepeatedShortages(await this.variances(tx, shift), count.tier1Kobo)
    )
      await this.notifications.raise(tx, {
        tenantId: shift.tenantId,
        stationId: shift.stationId,
        type: 'repeated_shortages',
        entityType: 'shift',
        entityId: shift.id,
        dedupeKey: `shortages:${shift.id}`,
        params: person,
        to: await approvers('tier1'),
      });
  }

  /** SHF-12: to the person who counted the cash, and so asked. */
  async decided(
    tx: TenantTx,
    shift: Shift,
    made: {
      id: string;
      decision: 'approve' | 'reject';
      comment: string;
      by: string;
      byName: string | null;
      countedBy: string;
      varianceKobo: bigint;
    },
  ) {
    await this.notifications.raise(tx, {
      tenantId: shift.tenantId,
      stationId: shift.stationId,
      type: 'approval_decided',
      entityType: 'shift',
      entityId: shift.id,
      dedupeKey: `decided:${made.id}`,
      params: {
        ...(await this.attendant(tx, shift)),
        varianceKobo: made.varianceKobo.toString(),
        decision: made.decision,
        ...(made.byName ? { decidedBy: made.byName } : {}),
        comment: made.comment,
      },
      to: made.countedBy === made.by ? [] : [made.countedBy],
    });
  }

  /** The count that stands for each of the attendant's latest 7 shifts, newest first. */
  private async variances(tx: TenantTx, shift: Shift): Promise<bigint[]> {
    const latest = tx
      .selectDistinctOn([shifts.id], {
        openedAt: shifts.openedAt,
        varianceKobo: shiftDeclarations.varianceKobo,
      })
      .from(shiftDeclarations)
      .innerJoin(shiftClosings, eq(shiftClosings.id, shiftDeclarations.closingId))
      .innerJoin(shifts, eq(shifts.id, shiftDeclarations.shiftId))
      .where(eq(shifts.attendantId, shift.attendantId))
      .orderBy(shifts.id, desc(shiftClosings.version), desc(shiftDeclarations.attempt))
      .as('latest');
    const rows = await tx.select().from(latest).orderBy(desc(latest.openedAt)).limit(7);
    return rows.map(({ varianceKobo }) => varianceKobo);
  }

  private async attendant(tx: TenantTx, shift: Shift): Promise<{ person?: string }> {
    const person = (await namesOf(tx, [shift.attendantId]))(shift.attendantId);
    return person ? { person } : {};
  }

  /**
   * SHF-14: the station's managers. TODO(PRD-GAP): nobody is named for a station without a manager; the
   * owners are told then, so an alert never reaches no one.
   */
  private async managers(tx: TenantTx, stationId: string): Promise<string[]> {
    const managers = await this.notifications.managers(tx, stationId);
    return managers.length > 0
      ? managers
      : this.notifications.holders(tx, SHIFT_ALERTS_TO, stationId);
  }

  private async alert(
    tx: TenantTx,
    shift: Shift,
    type: NotificationType,
    dedupeKey: string,
    params: NotificationParams,
  ) {
    await this.notifications.raise(tx, {
      tenantId: shift.tenantId,
      stationId: shift.stationId,
      type,
      entityType: 'shift',
      entityId: shift.id,
      dedupeKey,
      params,
      to: await this.managers(tx, shift.stationId),
    });
  }
}
