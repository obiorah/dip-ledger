import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

// Background work: the API adds jobs, apps/worker runs them from this same code (JobsModule).

export const JOBS_QUEUE = 'dip-ledger';

/** Every job is about one tenant, so it runs inside withTenant like a request does. */
export interface Job {
  /**
   * NOT-01: send what is pending; ask Expo what became of its messages. SHF-14: look for shifts open too
   * long, and come back for the next.
   * NOT-03 (P1.4): look at the tanks and devices, and come back for the next reminder.
   */
  name: 'deliver' | 'receipts' | 'check' | 'tanks';
  tenantId: string;
  delayMs?: number;
  /** A job with the same id that has not finished yet makes this one unnecessary. */
  id?: string;
}

export function redisUrl(): string {
  const url = process.env.REDIS_URL;
  if (!url) throw new Error('REDIS_URL is not set. Add it to .env (see .env.example).');
  return url;
}

/** JOBS_CAPTURE=true keeps jobs and live messages in this process, for tests. */
export const jobsCaptured = () => process.env.JOBS_CAPTURE === 'true';

@Injectable()
export class JobQueue implements OnModuleDestroy {
  private readonly logger = new Logger(JobQueue.name);
  readonly captured: Job[] = [];
  private readonly redis: Redis | null = null;
  private readonly queue: Queue | null = null;

  constructor() {
    if (jobsCaptured()) return;
    // Without Redis an add fails at once, rather than holding jobs in this process's memory.
    this.redis = new Redis(redisUrl(), { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
    this.redis.on('error', (error) => this.logger.error(`Redis: ${error.message}`));
    this.queue = new Queue(JOBS_QUEUE, { connection: this.redis });
    this.queue.on('error', (error) => this.logger.error(`Queue: ${error.message}`));
  }

  /**
   * Never waited for and never fails the caller: what is to be sent is already committed as pending, and
   * the next job for the tenant sends it.
   */
  add(job: Job): void {
    if (!this.queue) {
      this.captured.push(job);
      return;
    }
    this.queue
      .add(
        job.name,
        { tenantId: job.tenantId },
        {
          ...(job.delayMs ? { delay: job.delayMs } : {}),
          ...(job.id ? { jobId: job.id } : {}),
          attempts: 5,
          backoff: { type: 'exponential', delay: 30_000 },
          removeOnComplete: true,
          removeOnFail: true,
        },
      )
      .catch((error: unknown) => this.logger.error(`Job ${job.name} not queued: ${String(error)}`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close();
    this.redis?.disconnect();
  }
}
