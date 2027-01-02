import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { eq, purchaseOrderEmails, sql, type TenantDatabase, type TenantTx } from '@dip-ledger/db';
import { formatNaira } from '@dip-ledger/domain';
import { TENANT_DATABASE } from '../database/database.module.js';
import { MailService } from '../mail/mail.service.js';
import { isSample, SAMPLE_SENDS_NOTHING } from '../onboarding/sample/is-sample.js';
import { jobsCaptured, redisUrl } from '../notifications/job-queue.js';
import {
  PURCHASE_ORDER_EMAIL_TRIES,
  PURCHASE_ORDER_EMAILS_QUEUE,
  type PurchaseOrderEmailJob,
} from './purchase-order-email-queue.js';
import { ReportLogos, type ReportLogo } from '../reports/report-logo.js';
import { purchaseOrderPdf } from './purchase-order-pdf.js';
import { orderDocument } from './purchase-orders.service.js';

type Outcome = 'sent' | 'done' | 'missing' | 'again';

/** INV-02: emails one purchase order to its supplier with the PDF. It may run again without sending twice. */
@Injectable()
export class PurchaseOrderMailer {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly mail: MailService,
    private readonly logos: ReportLogos,
  ) {}

  /** Throws when it should be tried again: the row is not committed yet, or the mail server refused it. */
  async send({ tenantId, purchaseOrderEmailId }: PurchaseOrderEmailJob): Promise<void> {
    const logo = await this.logos.read(tenantId);
    const outcome = await this.db.withTenant({ tenantId, userId: null }, (tx) =>
      this.sendIn(tx, purchaseOrderEmailId, logo),
    );
    if (outcome === 'missing') throw new Error('The purchase order email is not committed yet.');
    if (outcome === 'again') throw new Error('The purchase order email was not sent.');
  }

  private async sendIn(tx: TenantTx, id: string, logo: ReportLogo | null): Promise<Outcome> {
    // Two workers never send the same email.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`purchase_order_email:${id}`}))`);
    const [row] = await tx.select().from(purchaseOrderEmails).where(eq(purchaseOrderEmails.id, id));
    if (!row) return 'missing';
    if (row.status !== 'pending') return 'done';
    if (await isSample(tx)) {
      await tx
        .update(purchaseOrderEmails)
        .set({ status: 'failed', lastError: SAMPLE_SENDS_NOTHING })
        .where(eq(purchaseOrderEmails.id, id));
      return 'done';
    }
    const order = await orderDocument(tx, row.orderId);
    const bytes = await purchaseOrderPdf(order, logo);
    const sign = order.currency === 'code' ? 'NGN ' : '₦';
    const text = [
      `Hello ${order.supplier.contactName ?? order.supplier.name},`,
      '',
      `Please find attached purchase order ${order.number} from ${order.businessName}, for delivery to ${order.stationName}.`,
      `Total: ${sign}${formatNaira(order.totalKobo)} (VAT included).`,
      '',
      order.businessName,
    ].join('\n');
    try {
      await this.mail.deliver({
        to: row.email,
        subject: `Purchase order ${order.number} from ${order.businessName}`,
        text,
        attachments: [
          { filename: `${order.number}.pdf`, content: bytes, contentType: 'application/pdf' },
        ],
      });
    } catch (error) {
      const attempts = row.attempts + 1;
      const failed = attempts >= PURCHASE_ORDER_EMAIL_TRIES;
      await tx
        .update(purchaseOrderEmails)
        .set({
          attempts,
          lastError: String(error).slice(0, 500),
          status: failed ? 'failed' : 'pending',
        })
        .where(eq(purchaseOrderEmails.id, id));
      return failed ? 'done' : 'again';
    }
    await tx
      .update(purchaseOrderEmails)
      .set({ status: 'sent', attempts: row.attempts + 1, sentAt: new Date(), lastError: null })
      .where(eq(purchaseOrderEmails.id, id));
    return 'sent';
  }
}

/** Takes purchase order emails off their queue in apps/worker. */
@Injectable()
export class PurchaseOrderEmailRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(PurchaseOrderEmailRunner.name);
  private redis: Redis | null = null;
  private worker: Worker<PurchaseOrderEmailJob> | null = null;

  constructor(private readonly mailer: PurchaseOrderMailer) {}

  onApplicationBootstrap(): void {
    if (jobsCaptured()) return;
    this.redis = new Redis(redisUrl(), { maxRetriesPerRequest: null });
    this.redis.on('error', (error) => this.logger.error(`Redis: ${error.message}`));
    this.worker = new Worker<PurchaseOrderEmailJob>(
      PURCHASE_ORDER_EMAILS_QUEUE,
      ({ data }) => this.mailer.send(data),
      { connection: this.redis, concurrency: 2 },
    );
    this.worker.on('failed', (job, error) =>
      this.logger.warn(`Purchase order email failed (try ${job?.attemptsMade}): ${error.message}`),
    );
    this.worker.on('error', (error) => this.logger.error(`Worker: ${error.message}`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.redis?.disconnect();
  }
}
