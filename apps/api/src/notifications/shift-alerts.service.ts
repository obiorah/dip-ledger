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
    by: string,
    nozzle: { nozzleId: string; label: string; openingMeter: string; previousMeter: string },
  ) {
    await this.alert(tx, shift, 'meter_anomaly', `meter:${shift.id}:${nozzle.nozzleId}`, [by], {
      nozzle: nozzle.label,
      meter: nozzle.openingMeter,
      previousMeter: nozzle.previousMeter,
    });
  }

  /** SHF-09: the closing itself is refused; this stays. */
  async closingBelowOpening(tx: TenantTx, shiftId: string, by: string, refusal: string) {
    const [shift] = await tx.select().from(shifts).where(eq(shifts.id, shiftId));
    if (shift)
      await this.alert(tx, shift, 'meter_anomaly', `meter-below:${shiftId}`, [by], { refusal });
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
      by: string;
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
      to: await this.alerted(tx, sale.stationId, [sale.by]),
    });
  }

  /** Open longer than 16 hours at `at`. Seen by the worker while it is open, or when it closes late. */
  async openTooLong(tx: TenantTx, shift: Shift, at: Date) {
    if (at.getTime() - shift.openedAt.getTime() <= LONG_SHIFT_MS) return;
    await this.alert(
      tx,
      shift,
      'long_shift',
      `long:${shift.id}`,
      [],
      await this.attendant(tx, shift),
    );
  }

  /** SHF-11, BR-SHF-08: the cash was counted, and what it leaves for someone to decide or know. */
  async counted(
    tx: TenantTx,
    shift: Shift,
    count: { declarationId: string; band: string; varianceKobo: bigint; by: string },
  ) {
    const person = await this.attendant(tx, shift);
    const params = { ...person, varianceKobo: count.varianceKobo.toString() };
    if (count.band !== 'automatic') {
      const owners = await this.notifications.holders(
        tx,
        'shift.variance.approve.tier2',
        shift.stationId,
      );
      const managers = (
        await this.notifications.holders(tx, 'shift.variance.approve.tier1', shift.stationId)
      ).filter((userId) => !owners.includes(userId));
      // Whoever entered the count knows what it came to.
      const raise = (type: NotificationType, to: string[]) =>
        this.notifications.raise(tx, {
          tenantId: shift.tenantId,
          stationId: shift.stationId,
          type,
          entityType: 'shift',
          entityId: shift.id,
          dedupeKey: `${type}:${count.declarationId}`,
          params,
          to: to.filter((userId) => userId !== count.by),
        });
      if (count.band === 'owner') {
        await raise('approval_requested', owners);
        await raise('variance_above_tier2', managers);
      } else {
        // ROLE-03: a manager is not asked to decide on their own shift.
        await raise('approval_requested', [
          ...owners,
          ...managers.filter((userId) => userId !== shift.attendantId),
        ]);
      }
    }
    if (count.varianceKobo < 0n && hasRepeatedShortages(await this.variances(tx, shift)))
      await this.alert(
        tx,
        shift,
        'repeated_shortages',
        `shortages:${shift.id}`,
        [count.by],
        person,
      );
  }

  /** SHF-12: to the attendant, and to whoever counted the cash. */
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
      to: [...new Set([shift.attendantId, made.countedBy])].filter((id) => id !== made.by),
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

  private async alerted(tx: TenantTx, stationId: string, except: string[]): Promise<string[]> {
    const people = await this.notifications.holders(tx, SHIFT_ALERTS_TO, stationId);
    return people.filter((userId) => !except.includes(userId));
  }

  private async alert(
    tx: TenantTx,
    shift: Shift,
    type: NotificationType,
    dedupeKey: string,
    /** Whoever did it already knows. */
    except: string[],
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
      to: await this.alerted(tx, shift.stationId, except),
    });
  }
}
