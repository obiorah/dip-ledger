import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import {
  and,
  asc,
  eq,
  martSaleLines,
  martSalePayments,
  martSales,
  products,
  promotions,
  receiptEmails,
  sql,
  stations,
  tenants,
  tillSessions,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  RECEIPT_COLUMNS,
  receiptLayout,
  receiptPlainText,
  type ReceiptData,
  type TillPaymentMethod,
} from '@dip-ledger/domain';
import { TENANT_DATABASE } from '../database/database.module.js';
import { MailService } from '../mail/mail.service.js';
import { isSample, SAMPLE_SENDS_NOTHING } from '../onboarding/sample/is-sample.js';
import { jobsCaptured, redisUrl } from '../notifications/job-queue.js';
import {
  RECEIPT_EMAIL_TRIES,
  RECEIPT_EMAILS_QUEUE,
  type ReceiptEmailJob,
} from './receipt-email-queue.js';

type Outcome = 'sent' | 'done' | 'missing' | 'again';

/** POS-07: sends one emailed receipt. It may run again at any time without sending twice. */
@Injectable()
export class ReceiptMailer {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly mail: MailService,
  ) {}

  /** Throws when it should be tried again: the row is not committed yet, or the mail server refused it. */
  async send({ tenantId, receiptEmailId }: ReceiptEmailJob): Promise<void> {
    const outcome = await this.db.withTenant({ tenantId, userId: null }, (tx) =>
      this.sendIn(tx, receiptEmailId),
    );
    if (outcome === 'missing') throw new Error('The receipt email is not committed yet.');
    if (outcome === 'again') throw new Error('The receipt email was not sent.');
  }

  private async sendIn(tx: TenantTx, id: string): Promise<Outcome> {
    // Two workers never send the same receipt.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`receipt_email:${id}`}))`);
    const [row] = await tx.select().from(receiptEmails).where(eq(receiptEmails.id, id));
    if (!row) return 'missing';
    if (row.status !== 'pending') return 'done';
    if (await isSample(tx)) {
      await tx
        .update(receiptEmails)
        .set({ status: 'failed', lastError: SAMPLE_SENDS_NOTHING })
        .where(eq(receiptEmails.id, id));
      return 'done';
    }
    const data = await this.receipt(tx, row.saleId);
    const currency = data.currency;
    const columns = RECEIPT_COLUMNS[80];
    const text = receiptPlainText(receiptLayout(data.receipt, { columns, currency }), columns);
    try {
      await this.mail.deliver({
        to: row.email,
        subject: `Your receipt ${data.receipt.receiptNo} from ${data.receipt.businessName}`,
        text,
      });
    } catch (error) {
      const attempts = row.attempts + 1;
      const failed = attempts >= RECEIPT_EMAIL_TRIES;
      await tx
        .update(receiptEmails)
        .set({
          attempts,
          lastError: String(error).slice(0, 500),
          status: failed ? 'failed' : 'pending',
        })
        .where(eq(receiptEmails.id, id));
      return failed ? 'done' : 'again';
    }
    await tx
      .update(receiptEmails)
      .set({ status: 'sent', attempts: row.attempts + 1, sentAt: new Date(), lastError: null })
      .where(eq(receiptEmails.id, id));
    return 'sent';
  }

  /** The sale as the server stored it, with the names the receipt shows. */
  private async receipt(tx: TenantTx, saleId: string) {
    const [sale] = await tx
      .select({
        sale: martSales,
        businessName: tenants.name,
        address: tenants.address,
        tin: tenants.tin,
        footer: tenants.receiptFooter,
        currency: tenants.currencyDisplay,
        stationName: stations.name,
        cashierName: tillSessions.cashierName,
        userName: users.name,
      })
      .from(martSales)
      .innerJoin(tenants, eq(tenants.id, martSales.tenantId))
      .innerJoin(
        stations,
        and(eq(stations.tenantId, martSales.tenantId), eq(stations.id, martSales.stationId)),
      )
      .innerJoin(tillSessions, eq(tillSessions.id, martSales.tillSessionId))
      .leftJoin(users, eq(users.id, tillSessions.cashierId))
      .where(eq(martSales.id, saleId));
    if (!sale) throw new Error(`Sale ${saleId} is not on the server.`);
    const lines = await tx
      .select({ line: martSaleLines, name: products.name, promotion: promotions.name })
      .from(martSaleLines)
      .innerJoin(products, eq(products.id, martSaleLines.productId))
      .leftJoin(promotions, eq(promotions.id, martSaleLines.promotionId))
      .where(eq(martSaleLines.saleId, saleId))
      .orderBy(asc(martSaleLines.lineNo));
    const payments = await tx
      .select()
      .from(martSalePayments)
      .where(eq(martSalePayments.saleId, saleId))
      .orderBy(asc(martSalePayments.id));
    const receipt: ReceiptData = {
      businessName: sale.businessName,
      address: sale.address,
      tin: sale.tin,
      stationName: sale.stationName,
      receiptNo: sale.sale.receiptNo,
      soldAt: sale.sale.soldAt,
      cashierName: sale.cashierName ?? sale.userName ?? '',
      items: lines.map(({ line, name, promotion }) => ({
        name,
        unitName: line.unitName,
        quantityMilli: line.quantityMilli,
        unitPriceKobo: line.unitPriceKobo,
        grossKobo: line.grossKobo,
        discountKobo: line.lineDiscountKobo + line.saleDiscountKobo,
        netKobo: line.netKobo,
        vatRateBp: line.vatRateBp,
        vatKobo: line.vatKobo,
        promotion,
      })),
      grossKobo: sale.sale.grossKobo,
      discountKobo: sale.sale.discountKobo,
      totalKobo: sale.sale.totalKobo,
      vatKobo: sale.sale.vatKobo,
      payments: payments.map((payment) => ({
        method: payment.method as TillPaymentMethod,
        amountKobo: payment.amountKobo,
        tenderedKobo: payment.tenderedKobo,
      })),
      footer: sale.footer,
    };
    return {
      receipt,
      currency: sale.currency === 'code' ? ('code' as const) : ('symbol' as const),
    };
  }
}

/** Takes receipt emails off their queue in apps/worker. */
@Injectable()
export class ReceiptEmailRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ReceiptEmailRunner.name);
  private redis: Redis | null = null;
  private worker: Worker<ReceiptEmailJob> | null = null;

  constructor(private readonly mailer: ReceiptMailer) {}

  onApplicationBootstrap(): void {
    if (jobsCaptured()) return;
    this.redis = new Redis(redisUrl(), { maxRetriesPerRequest: null });
    this.redis.on('error', (error) => this.logger.error(`Redis: ${error.message}`));
    this.worker = new Worker<ReceiptEmailJob>(
      RECEIPT_EMAILS_QUEUE,
      ({ data }) => this.mailer.send(data),
      { connection: this.redis, concurrency: 2 },
    );
    this.worker.on('failed', (job, error) =>
      this.logger.warn(`Receipt email failed (try ${job?.attemptsMade}): ${error.message}`),
    );
    this.worker.on('error', (error) => this.logger.error(`Worker: ${error.message}`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.redis?.disconnect();
  }
}
