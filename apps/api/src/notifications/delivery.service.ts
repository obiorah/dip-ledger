import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  memberships,
  notificationDeliveries,
  notifications,
  notInArray,
  shifts,
  users,
  type TenantDatabase,
} from '@dip-ledger/db';
import { LONG_SHIFT_MS, notificationText, type NotificationType } from '@dip-ledger/domain';
import { TENANT_DATABASE } from '../database/database.module.js';
import { MailService } from '../mail/mail.service.js';
import { JobQueue } from './job-queue.js';
import { LiveBus } from './live-bus.js';
import { ShiftAlertsService } from './shift-alerts.service.js';

/** After this many tries a delivery is given up; the inbox still has the notification. */
const MAX_ATTEMPTS = 5;

/** What the worker does for one tenant. Both jobs may run again at any time without harm. */
@Injectable()
export class DeliveryService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly mail: MailService,
    private readonly live: LiveBus,
    private readonly jobs: JobQueue,
    private readonly alerts: ShiftAlertsService,
  ) {}

  /** NOT-01: tries every pending delivery once. Throws if one is left pending, so the job is retried. */
  async deliver(tenantId: string): Promise<void> {
    const tried: string[] = [];
    let again = 0;
    for (;;) {
      const outcome = await this.deliverNext(tenantId, tried);
      if (outcome === 'none') break;
      if (outcome === 'again') again++;
    }
    if (again > 0) throw new Error(`${again} not delivered yet`);
  }

  /** One transaction per delivery, locked meanwhile, so two workers never send the same one. */
  private deliverNext(tenantId: string, tried: string[]): Promise<'none' | 'done' | 'again'> {
    return this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const [next] = await tx
        .select({
          delivery: notificationDeliveries,
          notification: notifications,
          email: users.email,
          leftAt: memberships.deactivatedAt,
        })
        .from(notificationDeliveries)
        .innerJoin(notifications, eq(notifications.id, notificationDeliveries.notificationId))
        .innerJoin(memberships, eq(memberships.userId, notifications.userId))
        .innerJoin(users, eq(users.id, notifications.userId))
        .where(
          and(
            eq(notificationDeliveries.status, 'pending'),
            tried.length > 0 ? notInArray(notificationDeliveries.id, tried) : undefined,
          ),
        )
        .orderBy(asc(notifications.createdAt), asc(notificationDeliveries.id))
        .limit(1)
        .for('update', { of: notificationDeliveries, skipLocked: true });
      if (!next) return 'none';
      const { delivery, notification, email, leftAt } = next;
      tried.push(delivery.id);
      const attempts = delivery.attempts + 1;
      let error: string | null = null;
      let final = attempts >= MAX_ATTEMPTS;
      if (leftAt) {
        // PLT-10: nothing more goes to someone who has left.
        error = 'No longer a member of staff';
        final = true;
      } else {
        try {
          if (delivery.channel === 'email') await this.email(email, notification);
          else await this.live.publish({ tenantId, userId: notification.userId });
        } catch (caught) {
          error = String(caught).slice(0, 500);
        }
      }
      const status = error === null ? 'sent' : final ? 'failed' : 'pending';
      await tx
        .update(notificationDeliveries)
        .set({ status, attempts, lastError: error, updatedAt: new Date() })
        .where(eq(notificationDeliveries.id, delivery.id));
      return status === 'pending' ? 'again' : 'done';
    });
  }

  private async email(to: string, notification: typeof notifications.$inferSelect): Promise<void> {
    const { title, body, detail } = notificationText(
      notification.type as NotificationType,
      notification.params,
    );
    await this.mail.deliver({
      to,
      subject: title,
      text: [
        body,
        ...(detail ? [detail] : []),
        `Open Dip Ledger: ${process.env.APP_URL ?? ''}/notifications`,
      ].join('\n\n'),
    });
  }

  /**
   * SHF-14: raises the shifts open for more than 16 hours and comes back when the next one will be. Asked for
   * whenever a device syncs, so a lost job is made up for.
   */
  async check(tenantId: string, now = new Date()): Promise<void> {
    const next = await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const open = await tx
        .select()
        .from(shifts)
        .where(eq(shifts.status, 'open'))
        .orderBy(asc(shifts.openedAt));
      for (const shift of open) await this.alerts.openTooLong(tx, shift, now);
      return open
        .map(({ openedAt }) => openedAt.getTime() + LONG_SHIFT_MS + 1000)
        .find((due) => due > now.getTime());
    });
    if (next)
      this.jobs.add({
        name: 'check',
        tenantId,
        delayMs: next - now.getTime(),
        id: `check-${tenantId}-${next}`,
      });
    await this.deliver(tenantId);
  }
}
