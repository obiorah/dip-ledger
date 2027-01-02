import 'reflect-metadata';
import {
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { AuditService } from './audit/audit.service.js';
import { EntitlementService } from './auth/entitlement.service.js';
import { BillingService } from './billing/billing.service.js';
import { BillingWorker } from './billing/billing-worker.js';
import { AfterRestore } from './billing/after-restore.js';
import { Paystack } from './billing/paystack.js';
import { AddonsService } from './billing/addons.service.js';
import { PlanChangesService } from './billing/plan-changes.service.js';
import { BusinessExportQueue } from './business-export/business-export-queue.js';
import { BusinessExporter, BusinessExportRunner } from './business-export/business-exporter.js';
import { DatabaseModule } from './database/database.module.js';
import { MailService } from './mail/mail.service.js';
import { CONSOLE_DATABASE, consoleDatabaseFromEnv } from './platform/console-database.js';
import { PurchaseOrderEmailRunner, PurchaseOrderMailer } from './mart/purchase-order-mailer.js';
import { ReceiptEmailRunner, ReceiptMailer } from './mart/receipt-mailer.js';
import { StockDigestsService } from './mart/stock-alerts.service.js';
import { DeliveryService } from './notifications/delivery.service.js';
import { JOBS_QUEUE, jobsCaptured, redisUrl, type Job } from './notifications/job-queue.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { SampleEraserWorker } from './onboarding/sample/sample-eraser.worker.js';
import { FirstStepsWorker } from './onboarding/first-steps.js';
import { PushService } from './notifications/push.service.js';
import { ShiftReportsService } from './forecourt/shifts/shift-reports.service.js';
import { DailySummaryService } from './reports/daily-summary.service.js';
import { ReportExportQueue } from './reports/report-export-queue.js';
import { ReportExporter, ReportExportRunner } from './reports/report-exporter.js';
import { REPORT_PROVIDERS } from './reports/report-providers.js';
import { StorageModule } from './storage/storage.module.js';
import { TankAlertsService } from './notifications/tank-alerts.service.js';

/** Takes jobs off the queue and runs them. */
@Injectable()
export class JobRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(JobRunner.name);
  private redis: Redis | null = null;
  private worker: Worker<{ tenantId: string }> | null = null;

  constructor(private readonly delivery: DeliveryService) {}

  onApplicationBootstrap(): void {
    if (jobsCaptured()) return;
    this.redis = new Redis(redisUrl(), { maxRetriesPerRequest: null });
    this.redis.on('error', (error) => this.logger.error(`Redis: ${error.message}`));
    this.worker = new Worker<{ tenantId: string }>(
      JOBS_QUEUE,
      ({ name, data }) => this.delivery[name as Job['name']](data.tenantId),
      { connection: this.redis, concurrency: 5 },
    );
    this.worker.on('failed', (job, error) =>
      this.logger.warn(`${job?.name} failed (try ${job?.attemptsMade}): ${error.message}`),
    );
    this.worker.on('error', (error) => this.logger.error(`Worker: ${error.message}`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.redis?.disconnect();
  }
}

/** The background jobs, for apps/worker: the same services as the API, without its HTTP routes. */
@Module({
  imports: [DatabaseModule, NotificationsModule, StorageModule],
  providers: [
    MailService,
    PushService,
    DeliveryService,
    JobRunner,
    ReceiptMailer,
    ReceiptEmailRunner,
    PurchaseOrderMailer,
    PurchaseOrderEmailRunner,
    TankAlertsService,
    StockDigestsService,
    DailySummaryService,
    AuditService,
    EntitlementService,
    Paystack,
    BillingService,
    AddonsService,
    PlanChangesService,
    { provide: CONSOLE_DATABASE, useFactory: consoleDatabaseFromEnv },
    AfterRestore,
    BillingWorker,
    FirstStepsWorker,
    SampleEraserWorker,
    // RPT-12: the big exports, made from the same reports as the API's.
    ShiftReportsService,
    ...REPORT_PROVIDERS,
    ReportExportQueue,
    ReportExporter,
    ReportExportRunner,
    BusinessExportQueue,
    BusinessExporter,
    BusinessExportRunner,
  ],
  exports: [DeliveryService, BillingWorker],
})
export class JobsModule {}

/** NFR-05: the worker holds the same keys as the API, so it makes the same checks. */
export { assertReadyToStart } from './common/start-check.js';

/** NFR-13: its errors go to GlitchTip as the API's do. */
export { reportCrashes, ReportingLogger, startErrorReports } from './common/error-reports.js';
