import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  announcements,
  asc,
  desc,
  eq,
  gt,
  isNull,
  lte,
  or,
  plans,
  planVersions,
  subscriptions,
  type ConsoleDatabase,
  type TenantDatabase,
} from '@dip-ledger/db';
import { DAY_MS, lagosMidnight } from '@dip-ledger/domain';
import type {
  Announcement,
  AnnouncementInput,
  PlatformAnnouncement,
  PlatformAnnouncements,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { logAdmin, type PlatformAdmin } from './admin-log.js';
import { CONSOLE_DATABASE } from './console-database.js';

const stateOf = (
  { startsAt, endsAt, stoppedAt }: typeof announcements.$inferSelect,
  now: Date,
): PlatformAnnouncement['state'] =>
  stoppedAt ? 'stopped' : now < startsAt ? 'waiting' : now < endsAt ? 'shown' : 'ended';

/** ADM-08: a banner or a release note for the back office, to every business or those on one plan. */
@Injectable()
export class AnnouncementsService {
  constructor(
    @Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  /** What the caller's business sees now, newest first. */
  async shown(auth: TenantAuth, now = new Date()): Promise<Announcement[]> {
    const rows = await this.db.withTenant(
      { tenantId: auth.tenantId, userId: auth.userId },
      async (tx) => {
        const [on] = await tx
          .select({ planId: planVersions.planId })
          .from(subscriptions)
          .innerJoin(planVersions, eq(planVersions.id, subscriptions.planVersionId));
        return tx
          .select({
            id: announcements.id,
            kind: announcements.kind,
            title: announcements.title,
            body: announcements.body,
            endsAt: announcements.endsAt,
          })
          .from(announcements)
          .where(
            and(
              isNull(announcements.stoppedAt),
              lte(announcements.startsAt, now),
              gt(announcements.endsAt, now),
              on
                ? or(isNull(announcements.planId), eq(announcements.planId, on.planId))
                : isNull(announcements.planId),
            ),
          )
          .orderBy(desc(announcements.startsAt), desc(announcements.createdAt));
      },
    );
    return rows.map((row) => ({ ...row, endsAt: row.endsAt.toISOString() }));
  }

  read(now = new Date()): Promise<PlatformAnnouncements> {
    return this.database!.tx(async (tx) => {
      const rows = await tx
        .select()
        .from(announcements)
        .orderBy(desc(announcements.startsAt), desc(announcements.createdAt))
        .limit(100);
      const named = await tx
        .select({ id: plans.id, name: plans.name })
        .from(plans)
        .orderBy(asc(plans.displayOrder), asc(plans.id));
      return {
        plans: named,
        announcements: rows.map((row) => ({
          id: row.id,
          kind: row.kind,
          title: row.title,
          body: row.body,
          plan: named.find((plan) => plan.id === row.planId)?.name ?? null,
          startsAt: row.startsAt.toISOString(),
          endsAt: row.endsAt.toISOString(),
          state: stateOf(row, now),
        })),
      };
    });
  }

  async publish(admin: PlatformAdmin, input: AnnouncementInput, now = new Date()): Promise<void> {
    const startsAt = lagosMidnight(input.firstDay);
    // The last day is shown to its end. Lagos has no change of clocks.
    const endsAt = new Date(lagosMidnight(input.lastDay).getTime() + DAY_MS);
    if (endsAt <= now)
      throw new BadRequestException({
        code: 'INVALID_INPUT',
        message: 'The last day has passed already.',
      });
    await this.database!.tx(async (tx) => {
      const [plan] = input.planId
        ? await tx.select({ name: plans.name }).from(plans).where(eq(plans.id, input.planId))
        : [];
      if (input.planId && !plan) throw new NotFoundException({ code: 'PLAN_NOT_FOUND' });
      const [made] = await tx
        .insert(announcements)
        .values({
          kind: input.kind,
          title: input.title,
          body: input.body,
          planId: input.planId,
          startsAt,
          endsAt,
          createdBy: admin.adminId,
        })
        .returning({ id: announcements.id });
      await logAdmin(tx, admin, {
        action: 'announcement.published',
        entityType: 'announcement',
        entityId: made!.id,
        after: {
          kind: input.kind,
          title: input.title,
          body: input.body,
          plan: plan?.name ?? 'Every business',
          firstDay: input.firstDay,
          lastDay: input.lastDay,
        },
      });
    });
  }

  async stop(admin: PlatformAdmin, id: string, now = new Date()): Promise<void> {
    await this.database!.tx(async (tx) => {
      const [stopped] = await tx
        .update(announcements)
        .set({ stoppedAt: now, stoppedBy: admin.adminId })
        .where(
          and(
            eq(announcements.id, id),
            isNull(announcements.stoppedAt),
            gt(announcements.endsAt, now),
          ),
        )
        .returning({ title: announcements.title });
      if (!stopped)
        throw new NotFoundException({
          code: 'ANNOUNCEMENT_NOT_FOUND',
          message: 'This announcement has ended already.',
        });
      await logAdmin(tx, admin, {
        action: 'announcement.stopped',
        entityType: 'announcement',
        entityId: id,
        after: { title: stopped.title },
      });
    });
  }
}
