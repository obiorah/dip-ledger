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
import { DatabaseModule } from './database/database.module.js';
import { MailService } from './mail/mail.service.js';
import { PurchaseOrderEmailRunner, PurchaseOrderMailer } from './mart/purchase-order-mailer.js';
import { ReceiptEmailRunner, ReceiptMailer } from './mart/receipt-mailer.js';
import { StockDigestsService } from './mart/stock-alerts.service.js';
import { DeliveryService } from './notifications/delivery.service.js';
import { JOBS_QUEUE, jobsCaptured, redisUrl, type Job } from './notifications/job-queue.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { PushService } from './notifications/push.service.js';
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
  imports: [DatabaseModule, NotificationsModule],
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
  ],
  exports: [DeliveryService],
})
export class JobsModule {}
