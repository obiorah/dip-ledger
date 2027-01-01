import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  asc,
  billingInvoices,
  billingNotices,
  eq,
  inArray,
  isNull,
  sql,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { formatNaira } from '@dip-ledger/domain';
import { TENANT_DATABASE } from '../database/database.module.js';
import { isDeliverable, MailService, type MailMessage } from '../mail/mail.service.js';
import { jobsCaptured } from '../notifications/job-queue.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { AfterRestore } from './after-restore.js';
import { BillingService } from './billing.service.js';
import { invoiceNumber, invoicePdf } from './invoice-pdf.js';

const EVERY_MS = 15_000;
const AT_ONCE = 20;

/** BIL-04, BIL-05, BIL-07: looks for businesses that are due, and sends their billing emails. */
@Injectable()
export class BillingWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BillingWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private busy: Promise<void> = Promise.resolve();

  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly billing: BillingService,
    private readonly mail: MailService,
    private readonly notifications: NotificationsService,
    private readonly afterRestore: AfterRestore,
  ) {}

  onApplicationBootstrap(): void {
    if (!jobsCaptured()) this.tick();
  }

  private tick(): void {
    this.busy = this.sweep()
      .catch((error: Error) => this.logger.error(`Billing: ${error.message}`))
      .then(() => {
        this.timer = setTimeout(() => this.tick(), EVERY_MS);
      });
  }

  /** One business that fails never holds up the next; it is looked at again in five minutes. */
  async sweep(now = new Date()): Promise<void> {
    // Throws while Paystack cannot be asked what was paid: then nobody is charged, and the next sweep asks again.
    await this.afterRestore.run(now);
    for (const tenantId of await this.billing.claimDue(AT_ONCE, now)) {
      try {
        await this.billing.run(tenantId, now);
        await this.sendNotices(tenantId);
      } catch (error) {
        this.logger.error(`Billing of ${tenantId}: ${(error as Error).message}`);
      }
    }
  }

  async sendNotices(tenantId: string): Promise<void> {
    const unsent = await this.db.withTenant({ tenantId, userId: null }, (tx) =>
      tx
        .select({ id: billingNotices.id })
        .from(billingNotices)
        .where(isNull(billingNotices.sentAt))
        .orderBy(asc(billingNotices.createdAt)),
    );
    for (const { id } of unsent)
      await this.db.withTenant({ tenantId, userId: null }, async (tx) => {
        // Two workers never send the same one.
        const [notice] = await tx
          .select()
          .from(billingNotices)
          .where(eq(billingNotices.id, id))
          .for('update', { skipLocked: true });
        if (!notice || notice.sentAt) return;
        try {
          const message = await this.message(tx, notice);
          for (const to of message ? await this.ownerEmails(tx) : [])
            await this.mail.deliver({ to, ...message! });
          await tx
            .update(billingNotices)
            .set({ sentAt: new Date(), attempts: sql`${billingNotices.attempts} + 1` })
            .where(eq(billingNotices.id, id));
        } catch (error) {
          this.logger.warn(`Billing email: ${(error as Error).message}`);
          await tx
            .update(billingNotices)
            .set({ attempts: sql`${billingNotices.attempts} + 1` })
            .where(eq(billingNotices.id, id));
        }
      });
  }

  private async message(
    tx: TenantTx,
    notice: typeof billingNotices.$inferSelect,
  ): Promise<Omit<MailMessage, 'to'> | null> {
    if (notice.message) return notice.message;
    if (notice.kind !== 'invoice' || !notice.invoiceId) return null;
    const [invoice] = await tx
      .select()
      .from(billingInvoices)
      .where(eq(billingInvoices.id, notice.invoiceId));
    const number = invoiceNumber(invoice!.number);
    return {
      subject: `Your Dip Ledger invoice ${number}`,
      text: [
        `Thank you. We received your payment of ₦${formatNaira(invoice!.totalKobo)}.`,
        '',
        `Your invoice ${number} is attached. You can find all your invoices under Plan and billing.`,
      ].join('\n'),
      attachments: [
        {
          filename: `Dip-Ledger-invoice-${number}.pdf`,
          content: await invoicePdf(invoice!),
          contentType: 'application/pdf',
        },
      ],
    };
  }

  private async ownerEmails(tx: TenantTx): Promise<string[]> {
    const owners = await this.notifications.owners(tx);
    if (owners.length === 0) return [];
    const rows = await tx
      .select({ email: users.email })
      .from(users)
      .where(inArray(users.id, owners));
    return rows.map((row) => row.email).filter(isDeliverable);
  }

  async onModuleDestroy(): Promise<void> {
    await this.busy;
    if (this.timer) clearTimeout(this.timer);
  }
}
