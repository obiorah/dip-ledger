import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { EXPORT_LINK_DAYS } from '@dip-ledger/domain';
import { jobsCaptured, redisUrl } from '../notifications/job-queue.js';

// RPT-12: exports of more than 10,000 rows have their own queue, so a long one never holds up a notification.

export const REPORT_EXPORTS_QUEUE = 'dip-ledger-report-exports';

export interface ReportExportJob {
  tenantId: string;
  exportId: string;
}

export const REPORT_EXPORT_TRIES = 5;
/** Long enough for the request's transaction to commit; a job that comes too early is tried again. */
const DELAY_MS = 1_000;
/** A minute after the link stops working. */
const EXPIRE_AFTER_MS = EXPORT_LINK_DAYS * 86_400_000 + 60_000;

@Injectable()
export class ReportExportQueue implements OnModuleDestroy {
  private readonly logger = new Logger(ReportExportQueue.name);
  readonly captured: (ReportExportJob & { name: 'make' | 'expire' })[] = [];
  private readonly redis: Redis | null = null;
  private readonly queue: Queue<ReportExportJob> | null = null;

  constructor() {
    if (jobsCaptured()) return;
    this.redis = new Redis(redisUrl(), { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
    this.redis.on('error', (error) => this.logger.error(`Redis: ${error.message}`));
    this.queue = new Queue<ReportExportJob>(REPORT_EXPORTS_QUEUE, { connection: this.redis });
    this.queue.on('error', (error) => this.logger.error(`Queue: ${error.message}`));
  }

  /** Makes the file. False when the queue could not take it, so the person is told at once. */
  make(job: ReportExportJob): Promise<boolean> {
    return this.add('make', job, DELAY_MS);
  }

  /** Deletes the file once its 7 days are over. The tenant's next export sweeps up a job that was lost. */
  expire(job: ReportExportJob): Promise<boolean> {
    return this.add('expire', job, EXPIRE_AFTER_MS);
  }

  private async add(name: 'make' | 'expire', job: ReportExportJob, delay: number) {
    if (!this.queue) {
      this.captured.push({ name, ...job });
      return true;
    }
    try {
      await this.queue.add(name, job, {
        jobId: `${name}-${job.exportId}`,
        delay,
        attempts: REPORT_EXPORT_TRIES,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: true,
        removeOnFail: true,
      });
      return true;
    } catch (error) {
      this.logger.error(`Export not queued: ${String(error)}`);
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.redis?.disconnect();
  }
}
