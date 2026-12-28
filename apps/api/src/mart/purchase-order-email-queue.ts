import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { jobsCaptured, redisUrl } from '../notifications/job-queue.js';

// INV-02: emailed purchase orders have their own queue, so a job names the one email it sends.

export const PURCHASE_ORDER_EMAILS_QUEUE = 'dip-ledger-purchase-order-emails';

export interface PurchaseOrderEmailJob {
  tenantId: string;
  purchaseOrderEmailId: string;
}

/** Long enough for the request's transaction to commit; a job that comes too early is tried again. */
export const PURCHASE_ORDER_EMAIL_DELAY_MS = 3_000;
export const PURCHASE_ORDER_EMAIL_TRIES = 5;

@Injectable()
export class PurchaseOrderEmailQueue implements OnModuleDestroy {
  private readonly logger = new Logger(PurchaseOrderEmailQueue.name);
  readonly captured: PurchaseOrderEmailJob[] = [];
  private readonly redis: Redis | null = null;
  private readonly queue: Queue<PurchaseOrderEmailJob> | null = null;

  constructor() {
    if (jobsCaptured()) return;
    this.redis = new Redis(redisUrl(), { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
    this.redis.on('error', (error) => this.logger.error(`Redis: ${error.message}`));
    this.queue = new Queue<PurchaseOrderEmailJob>(PURCHASE_ORDER_EMAILS_QUEUE, {
      connection: this.redis,
    });
    this.queue.on('error', (error) => this.logger.error(`Queue: ${error.message}`));
  }

  /** Never fails the caller: the row stays pending and can be sent again. */
  add(job: PurchaseOrderEmailJob): void {
    if (!this.queue) {
      this.captured.push(job);
      return;
    }
    this.queue
      .add('send', job, {
        jobId: job.purchaseOrderEmailId,
        delay: PURCHASE_ORDER_EMAIL_DELAY_MS,
        attempts: PURCHASE_ORDER_EMAIL_TRIES,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: true,
        removeOnFail: true,
      })
      .catch((error: unknown) =>
        this.logger.error(`Purchase order email not queued: ${String(error)}`),
      );
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.redis?.disconnect();
  }
}
