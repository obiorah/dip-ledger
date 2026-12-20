import { EventEmitter } from 'node:events';
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { jobsCaptured, redisUrl } from './job-queue.js';

/** Whose inbox changed. No content: whoever is told fetches it with their own session. */
export interface InboxChanged {
  tenantId: string;
  userId: string;
}

const CHANNEL = 'dip-ledger:inbox';
const inProcess = new EventEmitter();

/** NOT-01: from whichever process changed an inbox to the API process holding that person's socket. */
@Injectable()
export class LiveBus implements OnModuleDestroy {
  private readonly logger = new Logger(LiveBus.name);
  private publisher: Redis | null = null;
  private subscriber: Redis | null = null;
  private heard: ((change: InboxChanged) => void) | null = null;

  async publish(change: InboxChanged): Promise<void> {
    if (jobsCaptured()) {
      inProcess.emit(CHANNEL, change);
      return;
    }
    this.publisher ??= this.connect();
    await this.publisher.publish(CHANNEL, JSON.stringify(change));
  }

  subscribe(heard: (change: InboxChanged) => void): void {
    if (jobsCaptured()) {
      this.heard = heard;
      inProcess.on(CHANNEL, heard);
      return;
    }
    this.subscriber = this.connect();
    this.subscriber.on('message', (_channel, text: string) =>
      heard(JSON.parse(text) as InboxChanged),
    );
    // The client subscribes again by itself after a lost connection.
    this.subscriber
      .subscribe(CHANNEL)
      .catch((error: unknown) => this.logger.error(`Not subscribed: ${String(error)}`));
  }

  private connect(): Redis {
    // Without Redis a request waits for one try, not twenty.
    const redis = new Redis(redisUrl(), { maxRetriesPerRequest: 1 });
    redis.on('error', (error) => this.logger.error(`Redis: ${error.message}`));
    return redis;
  }

  onModuleDestroy(): void {
    if (this.heard) inProcess.off(CHANNEL, this.heard);
    this.publisher?.disconnect();
    this.subscriber?.disconnect();
  }
}
