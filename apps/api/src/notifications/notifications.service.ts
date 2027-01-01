import { randomUUID } from 'node:crypto';
import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNull,
  memberships,
  notificationDeliveries,
  notificationPreferences,
  notificationReads,
  notifications,
  pushTokens,
  roleAssignments,
  shifts,
  stations,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  channelLocked,
  channelsFor,
  effectiveGrant,
  isNotificationType,
  meterGapMl,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_RULES,
  NOTIFICATION_TYPES,
  notificationText,
  type NotificationChannel,
  type NotificationParams,
  type NotificationType,
  type Permission,
  type RoleAssignment,
} from '@dip-ledger/domain';
import type {
  NotificationInbox,
  NotificationPreference,
  NotificationPreferenceInput,
  PushTokenInput,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { isDeliverable } from '../mail/mail.service.js';
import { isSample } from '../onboarding/sample/is-sample.js';
import { tenantContext } from '../staff/staff-access.js';
import { JobQueue } from './job-queue.js';
import { LiveBus } from './live-bus.js';
import { dropBrowser, keepPushToken } from './push-tokens.js';

/** BR-SHF-03: how far a meter_anomaly's nozzle opened from its last closing meter, in ml. */
function meterGapOf(type: string, params: NotificationParams): string | null {
  if (type !== 'meter_anomaly' || !params.meter || !params.previousMeter) return null;
  return meterGapMl(params.meter, params.previousMeter)?.toString() ?? null;
}

/** The newest ones an inbox shows. */
const INBOX_LIMIT = 100;

export interface RaisedEvent {
  tenantId: string;
  /** null when it is about the whole business. */
  stationId: string | null;
  type: NotificationType;
  entityType: string;
  entityId: string;
  /** The same event, seen again, tells nobody twice. */
  dedupeKey: string;
  params: Omit<NotificationParams, 'station'>;
  /** NOT-04: the whole text of the email, when it says more than the inbox. */
  emailText?: string;
  to: string[];
}

/** NOT-01, NOT-02: tells people about events, and serves each person their own inbox and choices. */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly jobs: JobQueue,
    private readonly live: LiveBus,
  ) {}

  /**
   * Writes the notifications of an event in the event's own transaction, so neither exists without the
   * other. The caller announces once that is committed.
   */
  async raise(tx: TenantTx, event: RaisedEvent): Promise<void> {
    if (event.to.length === 0) return;
    const reached = await this.reached(tx, event.type, event.to);
    if (reached.length === 0) return;
    const [station] = event.stationId
      ? await tx
          .select({ name: stations.name })
          .from(stations)
          .where(eq(stations.id, event.stationId))
      : [];
    const told = reached.map((person) => ({ ...person, id: randomUUID() as string }));
    const written = await tx
      .insert(notifications)
      .values(
        told.map(({ id, userId, channels }) => ({
          id,
          tenantId: event.tenantId,
          userId,
          type: event.type,
          stationId: event.stationId,
          entityType: event.entityType,
          entityId: event.entityId,
          params: { ...event.params, ...(station ? { station: station.name } : {}) },
          inApp: channels.includes('in_app'),
          dedupeKey: event.dedupeKey,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: notifications.id });
    const deliveries = told
      .filter(({ id }) => written.some((row) => row.id === id))
      .flatMap(({ id, userId, channels }) =>
        channels.map((channel) => ({
          tenantId: event.tenantId,
          userId,
          notificationId: id,
          channel,
          emailText: channel === 'email' ? (event.emailText ?? null) : null,
        })),
      );
    if (deliveries.length > 0) await tx.insert(notificationDeliveries).values(deliveries);
  }

  /** NOT-02: who of these people would be told of a type now, and on which channels. Nobody without one is listed. */
  async reached(
    tx: TenantTx,
    type: NotificationType,
    userIds: readonly string[],
  ): Promise<{ userId: string; channels: NotificationChannel[] }[]> {
    if (userIds.length === 0) return [];
    const people = await tx
      .select({ userId: users.id, email: users.email })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(inArray(memberships.userId, [...userIds]), isNull(memberships.deactivatedAt)));
    if (people.length === 0) return [];
    const choices = await tx
      .select()
      .from(notificationPreferences)
      .where(eq(notificationPreferences.type, type));
    const reachable = await tx
      .selectDistinct({ userId: pushTokens.userId })
      .from(pushTokens)
      .where(
        inArray(
          pushTokens.userId,
          people.map(({ userId }) => userId),
        ),
      );
    // ONB-05: sample data shows its notices in the app and sends none.
    const sample = await isSample(tx);
    const onPush = new Set(reachable.map(({ userId }) => userId));
    return people
      .map(({ userId, email }) => ({
        userId,
        channels: channelsFor(
          type,
          choices.filter((choice) => choice.userId === userId),
        ).filter((channel) => {
          if (sample && channel !== 'in_app') return false;
          if (channel === 'email') return isDeliverable(email);
          return channel !== 'push' || onPush.has(userId);
        }),
      }))
      .filter(({ channels }) => channels.length > 0);
  }

  /** The active staff who hold a permission at a station. */
  async holders(tx: TenantTx, permission: Permission, stationId: string): Promise<string[]> {
    return [...(await this.staff(tx))]
      .filter(([, assignments]) => effectiveGrant(assignments, permission, stationId))
      .map(([userId]) => userId);
  }

  /** The active managers of a station. */
  async managers(tx: TenantTx, stationId: string): Promise<string[]> {
    return [...(await this.staff(tx))]
      .filter(([, assignments]) =>
        assignments.some((each) => each.role === 'station_manager' && each.stationId === stationId),
      )
      .map(([userId]) => userId);
  }

  /** The holders of a permission, for any station, from one read of the staff. */
  async holdersByStation(
    tx: TenantTx,
    permission: Permission,
  ): Promise<(stationId: string) => string[]> {
    const staff = [...(await this.staff(tx))];
    return (stationId) =>
      staff
        .filter(([, assignments]) => effectiveGrant(assignments, permission, stationId))
        .map(([userId]) => userId);
  }

  /** BR-APR-04: the business's active owners. */
  async owners(tx: TenantTx): Promise<string[]> {
    return [...(await this.staff(tx))]
      .filter(([, assignments]) => assignments.some((each) => each.role === 'owner'))
      .map(([userId]) => userId);
  }

  /** The active staff with one of these roles at the station itself. */
  async withRoles(tx: TenantTx, stationId: string, roles: readonly string[]): Promise<string[]> {
    return [...(await this.staff(tx))]
      .filter(([, assignments]) =>
        assignments.some((each) => roles.includes(each.role) && each.stationId === stationId),
      )
      .map(([userId]) => userId);
  }

  private async staff(tx: TenantTx): Promise<Map<string, RoleAssignment[]>> {
    const rows = await tx
      .select({
        userId: memberships.userId,
        role: roleAssignments.role,
        stationId: roleAssignments.stationId,
      })
      .from(roleAssignments)
      .innerJoin(memberships, eq(memberships.id, roleAssignments.membershipId))
      .where(and(isNull(roleAssignments.revokedAt), isNull(memberships.deactivatedAt)));
    const byPerson = new Map<string, RoleAssignment[]>();
    for (const { userId, ...assignment } of rows)
      byPerson.set(userId, [...(byPerson.get(userId) ?? []), assignment as RoleAssignment]);
    return byPerson;
  }

  /** After a commit that may have raised something: has the worker send it. */
  announce(tenantId: string): void {
    this.jobs.add({ name: 'deliver', tenantId });
    this.checkTanks(tenantId);
  }

  /** NOT-03, NOT-06: has the worker look at the tanks and devices after something was recorded. */
  checkTanks(tenantId: string): void {
    this.jobs.add({ name: 'tanks', tenantId });
  }

  /** SHF-14: has the worker look at the tenant's open shifts. */
  checkShifts(tenantId: string): void {
    this.jobs.add({ name: 'check', tenantId, id: `check-${tenantId}` });
    this.checkTanks(tenantId);
  }

  async inbox(auth: TenantAuth): Promise<NotificationInbox> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const mine = and(eq(notifications.userId, auth.userId), eq(notifications.inApp, true));
      const rows = await tx
        .select({
          notification: notifications,
          readAt: notificationReads.readAt,
          tradingDay: shifts.tradingDay,
        })
        .from(notifications)
        .leftJoin(notificationReads, eq(notificationReads.notificationId, notifications.id))
        // NOT-01: a notification about a shift opens that shift's trading day; the shift is read in the
        // same tenant, never another's.
        .leftJoin(
          shifts,
          and(
            eq(notifications.entityType, 'shift'),
            eq(shifts.id, notifications.entityId),
            eq(shifts.tenantId, notifications.tenantId),
          ),
        )
        .where(mine)
        .orderBy(desc(notifications.createdAt), desc(notifications.id))
        .limit(INBOX_LIMIT);
      const [unread] = await tx
        .select({ count: count() })
        .from(notifications)
        .leftJoin(notificationReads, eq(notificationReads.notificationId, notifications.id))
        .where(and(mine, isNull(notificationReads.id)));
      return {
        unread: unread!.count,
        items: rows.map(({ notification, readAt, tradingDay }) => ({
          id: notification.id,
          type: notification.type,
          ...notificationText(notification.type as NotificationType, notification.params),
          stationId: notification.stationId,
          entityType: notification.entityType,
          entityId: notification.entityId,
          // P1.4: a tank alert carries the day it is about.
          tradingDay: tradingDay ?? notification.params.tradingDay ?? null,
          meterGapMl: meterGapOf(notification.type, notification.params),
          meterNozzle:
            notification.type === 'meter_anomaly' ? (notification.params.nozzle ?? null) : null,
          createdAt: notification.createdAt.toISOString(),
          readAt: readAt?.toISOString() ?? null,
        })),
      };
    });
  }

  async markRead(auth: TenantAuth, ids: string[]): Promise<void> {
    const marked = await this.db.withTenant(tenantContext(auth), (tx) =>
      this.read(tx, auth, [...new Set(ids)], new Date()),
    );
    if (!marked)
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'There is no such notification' });
    await this.changed(auth);
  }

  /** False, with nothing written, when one is not this person's. Reading twice keeps the first time. */
  async read(
    tx: TenantTx,
    reader: { tenantId: string; userId: string },
    ids: string[],
    readAt: Date,
    rowId?: string,
  ): Promise<boolean> {
    const own = await tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.userId, reader.userId), inArray(notifications.id, ids)));
    if (own.length !== ids.length) return false;
    await tx
      .insert(notificationReads)
      .values(
        ids.map((notificationId) => ({
          id: rowId ?? randomUUID(),
          tenantId: reader.tenantId,
          userId: reader.userId,
          notificationId,
          readAt,
        })),
      )
      .onConflictDoNothing();
    return true;
  }

  /** Tells the person's open pages to fetch their inbox again. */
  async changed({ tenantId, userId }: { tenantId: string; userId: string }): Promise<void> {
    try {
      await this.live.publish({ tenantId, userId });
    } catch (error) {
      this.logger.error(`Open pages not told: ${String(error)}`);
    }
  }

  async pushOn(auth: TenantAuth, input: PushTokenInput): Promise<void> {
    // The app only runs on a registered device, and a device has no browser.
    if ((input.kind === 'app') !== (auth.deviceId !== null))
      throw new BadRequestException({
        code: 'WRONG_PUSH_KIND',
        message: 'Push messages can’t be turned on from here',
      });
    await this.db.withTenant(tenantContext(auth), (tx) => keepPushToken(tx, auth, input));
  }

  async pushOff(auth: TenantAuth, endpoint: string): Promise<void> {
    await this.db.withTenant(tenantContext(auth), (tx) => dropBrowser(tx, auth.userId, endpoint));
  }

  async preferences(auth: TenantAuth): Promise<NotificationPreference[]> {
    const choices = await this.db.withTenant(tenantContext(auth), (tx) =>
      tx
        .select()
        .from(notificationPreferences)
        .where(eq(notificationPreferences.userId, auth.userId)),
    );
    return NOTIFICATION_TYPES.map((type) => {
      const on = channelsFor(type, choices);
      return {
        type,
        name: NOTIFICATION_RULES[type].name,
        channels: NOTIFICATION_CHANNELS.map((channel) => ({
          channel,
          enabled: on.includes(channel),
          locked: channelLocked(type, channel),
        })),
      };
    });
  }

  /** NOT-02, NOT-S3: one channel of one type, on or off, for the caller only. */
  async choose(auth: TenantAuth, input: NotificationPreferenceInput): Promise<void> {
    const { type } = input;
    const channel = NOTIFICATION_CHANNELS.find((each) => each === input.channel);
    if (!isNotificationType(type) || !channel)
      throw new BadRequestException({
        code: 'UNKNOWN_NOTIFICATION',
        message: 'There is no such notification or channel',
      });
    if (!input.enabled && channelLocked(type, channel))
      throw new BadRequestException({
        code: 'CHANNEL_LOCKED',
        message: 'The inbox and emails about approvals can’t be turned off',
      });
    const set = { enabled: input.enabled, updatedAt: new Date() };
    await this.db.withTenant(tenantContext(auth), (tx) =>
      tx
        .insert(notificationPreferences)
        .values({ tenantId: auth.tenantId, userId: auth.userId, type, channel, ...set })
        .onConflictDoUpdate({
          target: [
            notificationPreferences.tenantId,
            notificationPreferences.userId,
            notificationPreferences.type,
            notificationPreferences.channel,
          ],
          set,
        }),
    );
  }
}
