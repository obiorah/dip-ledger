import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  isNotNull,
  memberships,
  notificationDeliveries,
  notifications,
  notInArray,
  pushTokens,
  shifts,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  LONG_SHIFT_MS,
  notificationText,
  PUSH_FALLS_BACK_TO_EMAIL,
  type NotificationType,
} from '@dip-ledger/domain';
import { TENANT_DATABASE } from '../database/database.module.js';
import { isDeliverable, MailService } from '../mail/mail.service.js';
import { isSample, SAMPLE_SENDS_NOTHING } from '../onboarding/sample/is-sample.js';
import { JobQueue } from './job-queue.js';
import { LiveBus } from './live-bus.js';
import { PushService } from './push.service.js';
import { ShiftAlertsService } from './shift-alerts.service.js';
import { TankAlertsService } from './tank-alerts.service.js';
import { DailySummaryService } from '../reports/daily-summary.service.js';
import { StockDigestsService } from '../mart/stock-alerts.service.js';

/** After this many tries a delivery is given up; the inbox still has the notification. */
const MAX_ATTEMPTS = 5;
/** When Expo is asked what became of a message: it knows within 15 minutes and forgets after a day. */
const RECEIPTS_AFTER_MS = 15 * 60_000;

/** Trying again would not help. */
class Unreachable extends Error {}

/** What the worker does for one tenant: one method for each job. All of them may run again at any time without harm. */
@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly mail: MailService,
    private readonly pusher: PushService,
    private readonly live: LiveBus,
    private readonly jobs: JobQueue,
    private readonly alerts: ShiftAlertsService,
    private readonly tankAlerts: TankAlertsService,
    private readonly stockDigests: StockDigestsService,
    private readonly summary: DailySummaryService,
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
      // ONB-05: a sample shows its notices in the app and sends none.
      if (delivery.channel !== 'in_app' && (await isSample(tx))) {
        error = SAMPLE_SENDS_NOTHING;
        final = true;
      } else if (leftAt) {
        // PLT-10: nothing more goes to someone who has left.
        error = 'No longer a member of staff';
        final = true;
      } else {
        try {
          if (delivery.channel === 'email')
            await this.email(email, notification, delivery.emailText);
          else if (delivery.channel === 'push') await this.push(tx, notification);
          else await this.live.publish({ tenantId, userId: notification.userId });
        } catch (caught) {
          error = String(caught).slice(0, 500);
          if (caught instanceof Unreachable) final = true;
        }
      }
      const status = error === null ? 'sent' : final ? 'failed' : 'pending';
      await tx
        .update(notificationDeliveries)
        .set({ status, attempts, lastError: error, updatedAt: new Date() })
        .where(eq(notificationDeliveries.id, delivery.id));
      if (
        status === 'failed' &&
        delivery.channel === 'push' &&
        !leftAt &&
        error !== SAMPLE_SENDS_NOTHING
      )
        await this.fallBackToEmail(tx, notification, email);
      return status === 'pending' ? 'again' : 'done';
    });
  }

  /**
   * NOT-01, NOT-05: to every phone and browser of the person. One that got it is enough: a second try would
   * tell them twice. An address that no longer works is forgotten (NOT-07).
   */
  private async push(tx: TenantTx, notification: typeof notifications.$inferSelect): Promise<void> {
    const { title, body } = notificationText(
      notification.type as NotificationType,
      notification.params,
    );
    const addresses = await tx
      .select()
      .from(pushTokens)
      .where(eq(pushTokens.userId, notification.userId));
    const results = await Promise.allSettled(
      addresses.map((to) => this.pusher.send(to, { notificationId: notification.id, title, body })),
    );
    let sent = 0;
    const errors: unknown[] = [];
    for (const [index, result] of results.entries()) {
      const mine = eq(pushTokens.id, addresses[index]!.id);
      if (result.status === 'rejected') errors.push(result.reason);
      else if (result.value.kind === 'gone') await tx.delete(pushTokens).where(mine);
      else {
        sent++;
        const { ticketId } = result.value;
        if (ticketId) {
          await tx.update(pushTokens).set({ ticketId }).where(mine);
          this.jobs.add({
            name: 'receipts',
            tenantId: notification.tenantId,
            delayMs: RECEIPTS_AFTER_MS,
            id: `receipts-${notification.tenantId}`,
          });
        }
      }
    }
    if (sent > 0) return;
    if (errors.length > 0) throw errors[0];
    throw new Unreachable('No phone or browser to send to');
  }

  /**
   * NOT-06: a push message about an approval that could not be sent goes by email, unless an email about
   * it is already on its way. The next turn of the delivery loop sends it.
   */
  private async fallBackToEmail(
    tx: TenantTx,
    notification: typeof notifications.$inferSelect,
    email: string,
  ): Promise<void> {
    if (!PUSH_FALLS_BACK_TO_EMAIL.includes(notification.type as NotificationType)) return;
    if (!isDeliverable(email)) return;
    const [mailed] = await tx
      .select({ id: notificationDeliveries.id })
      .from(notificationDeliveries)
      .where(
        and(
          eq(notificationDeliveries.notificationId, notification.id),
          eq(notificationDeliveries.channel, 'email'),
        ),
      );
    if (mailed) return;
    await tx.insert(notificationDeliveries).values({
      tenantId: notification.tenantId,
      userId: notification.userId,
      notificationId: notification.id,
      channel: 'email',
    });
  }

  /** NOT-07: forgets the phones Expo could not reach because the app is gone from them. */
  async receipts(tenantId: string): Promise<void> {
    const ticketIds = await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const rows = await tx
        .select({ ticketId: pushTokens.ticketId })
        .from(pushTokens)
        .where(isNotNull(pushTokens.ticketId));
      return rows.map(({ ticketId }) => ticketId!);
    });
    if (ticketIds.length === 0) return;
    const found = await this.pusher.receipts(ticketIds);
    await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      for (const { ticketId, gone, error } of found) {
        const mine = eq(pushTokens.ticketId, ticketId);
        if (gone) await tx.delete(pushTokens).where(mine);
        else await tx.update(pushTokens).set({ ticketId: null }).where(mine);
        if (error && !gone) this.logger.error(`Push message not delivered: ${error}`);
      }
    });
  }

  private async email(
    to: string,
    notification: typeof notifications.$inferSelect,
    written: string | null,
  ): Promise<void> {
    const { title, body, detail } = notificationText(
      notification.type as NotificationType,
      notification.params,
    );
    await this.mail.deliver({
      to,
      subject: title,
      text:
        written ??
        [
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

  /**
   * NOT-03, NOT-06, WET-02, WET-10, BR-WET-07 (P1.4): raises what the tanks and devices call for, then
   * sends it, and comes back for the next reminder. Asked for after every sync, so a lost job is made up
   * for.
   */
  async tanks(tenantId: string, now = new Date()): Promise<void> {
    const next = await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const tanks = await this.tankAlerts.check(tx, tenantId, now);
      // INV-08, INV-09 (P1.6): the shop stock digests ride on this job, and its next run.
      const stock = await this.stockDigests.check(tx, tenantId, now);
      return stock < tanks ? stock : tanks;
    });
    // NOT-04: on its own, so that neither stops the other.
    const summary = await this.summary.check(tenantId, now);
    const soonest = summary && summary < next ? summary : next;
    this.jobs.add({
      name: 'tanks',
      tenantId,
      delayMs: Math.max(soonest.getTime() - now.getTime(), 1000),
      id: `tanks-${tenantId}-${soonest.getTime()}`,
    });
    await this.deliver(tenantId);
  }
}
