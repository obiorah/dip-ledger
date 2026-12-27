import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { jobsCaptured, redisUrl } from '../notifications/job-queue.js';

// POS-07: emailed receipts have their own queue, so a job can name the one receipt it sends.

export const RECEIPT_EMAILS_QUEUE = 'dip-ledger-receipt-emails';

export interface ReceiptEmailJob {
  tenantId: string;
  receiptEmailId: string;
}

/** Long enough for the upload's transaction to commit; a job that comes too early is tried again. */
export const RECEIPT_EMAIL_DELAY_MS = 3_000;
export const RECEIPT_EMAIL_TRIES = 5;

@Injectable()
export class ReceiptEmailQueue implements OnModuleDestroy {
  private readonly logger = new Logger(ReceiptEmailQueue.name);
  readonly captured: ReceiptEmailJob[] = [];
  private readonly redis: Redis | null = null;
  private readonly queue: Queue<ReceiptEmailJob> | null = null;

  constructor() {
    if (jobsCaptured()) return;
    this.redis = new Redis(redisUrl(), { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
    this.redis.on('error', (error) => this.logger.error(`Redis: ${error.message}`));
    this.queue = new Queue<ReceiptEmailJob>(RECEIPT_EMAILS_QUEUE, { connection: this.redis });
    this.queue.on('error', (error) => this.logger.error(`Queue: ${error.message}`));
  }

  /** Never fails the caller: the row stays pending and can be sent again. */
  add(job: ReceiptEmailJob): void {
    if (!this.queue) {
      this.captured.push(job);
      return;
    }
    this.queue
      .add('send', job, {
        jobId: job.receiptEmailId,
        delay: RECEIPT_EMAIL_DELAY_MS,
        attempts: RECEIPT_EMAIL_TRIES,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: true,
        removeOnFail: true,
      })
      .catch((error: unknown) => this.logger.error(`Receipt email not queued: ${String(error)}`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.redis?.disconnect();
  }
}
