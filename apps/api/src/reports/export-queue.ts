import { Logger, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { EXPORT_LINK_DAYS } from '@dip-ledger/domain';
import { jobsCaptured, redisUrl } from '../notifications/job-queue.js';

export interface ExportJob {
  tenantId: string;
  exportId: string;
}

export const EXPORT_TRIES = 5;
/** Long enough for the request's transaction to commit; a job that comes too early is tried again. */
const DELAY_MS = 1_000;
/** A minute after the link stops working. */
const EXPIRE_AFTER_MS = EXPORT_LINK_DAYS * 86_400_000 + 60_000;

/** RPT-12, NFR-08: files the worker makes, each kind on a queue of its own. */
export abstract class ExportQueue implements OnModuleDestroy {
  private readonly logger = new Logger(this.constructor.name);
  readonly captured: (ExportJob & { name: 'make' | 'expire' })[] = [];
  private readonly redis: Redis | null = null;
  private readonly queue: Queue<ExportJob> | null = null;

  protected constructor(name: string) {
    if (jobsCaptured()) return;
    this.redis = new Redis(redisUrl(), { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
    this.redis.on('error', (error) => this.logger.error(`Redis: ${error.message}`));
    this.queue = new Queue<ExportJob>(name, { connection: this.redis });
    this.queue.on('error', (error) => this.logger.error(`Queue: ${error.message}`));
  }

  /** Makes the file. False when the queue could not take it, so the person is told at once. */
  make(job: ExportJob): Promise<boolean> {
    return this.add('make', job, DELAY_MS);
  }

  /** Deletes the file once its 7 days are over. The tenant's next export sweeps up a job that was lost. */
  expire(job: ExportJob): Promise<boolean> {
    return this.add('expire', job, EXPIRE_AFTER_MS);
  }

  private async add(name: 'make' | 'expire', job: ExportJob, delay: number) {
    if (!this.queue) {
      this.captured.push({ name, ...job });
      return true;
    }
    try {
      await this.queue.add(name, job, {
        jobId: `${name}-${job.exportId}`,
        delay,
        attempts: EXPORT_TRIES,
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
