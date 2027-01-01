import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  asc,
  createSampleEraser,
  eq,
  inArray,
  sampleRemovals,
  sql,
  tenants,
  type SampleEraser,
  type TenantDatabase,
} from '@dip-ledger/db';
import { TENANT_DATABASE } from '../../database/database.module.js';
import { jobsCaptured } from '../../notifications/job-queue.js';
import { StorageService } from '../../storage/storage.service.js';

const EVERY_MS = 5_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Soon at first, as it is most often the file store that was away for a moment; then once a day for as long as it takes. */
export const tryAgainAt = (tries: number, now: Date): Date =>
  new Date(now.getTime() + Math.min(DAY, MINUTE * 4 ** (tries - 1)));

/**
 * ONB-05 (ADR 0034): erases the samples whose owner asked for it, the rows first and all at once, then the files. Only the
 * worker holds the database login that can. What fails is tried again, and each time it is an error in the log, which
 * GlitchTip sends to the platform's admins (NFR-13).
 */
@Injectable()
export class SampleEraserWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(SampleEraserWorker.name);
  private readonly eraser: SampleEraser | null = process.env.DATABASE_ERASER_URL
    ? createSampleEraser(process.env.DATABASE_ERASER_URL)
    : null;
  private timer: NodeJS.Timeout | null = null;
  private busy: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly storage: StorageService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.eraser?.assertSafeRole();
    if (!jobsCaptured()) this.tick();
  }

  private tick(): void {
    this.busy = this.sweep()
      .catch((error: Error) => this.logger.error(`Samples: ${error.message}`))
      .then(() => {
        if (!this.stopped) this.timer = setTimeout(() => this.tick(), EVERY_MS);
      });
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.busy;
    await this.eraser?.close();
  }

  async sweep(now = new Date()): Promise<void> {
    for (const { sampleId, tries } of await this.claim(now))
      try {
        if (!this.eraser) throw new Error('DATABASE_ERASER_URL is not set');
        // False when a try before this one got as far as the files.
        await this.eraser.erase(sampleId);
        // It is false for a real business too, and the store asks no database: files go only once the business is gone.
        const left = await this.db.withTenant({ tenantId: sampleId, userId: null }, (tx) =>
          tx.select({ id: tenants.id }).from(tenants),
        );
        if (left.length > 0) throw new Error('This business is still there: no file is touched');
        await this.storage.removeAll(sampleId);
        await this.db.withUser(null, (tx) =>
          tx.delete(sampleRemovals).where(eq(sampleRemovals.sampleId, sampleId)),
        );
        this.logger.log(`The sample ${sampleId} is erased`);
      } catch (error) {
        this.logger.error(`The sample ${sampleId} is not erased yet: ${String(error)}`);
        await this.db.withUser(null, (tx) =>
          tx
            .update(sampleRemovals)
            .set({ nextAt: tryAgainAt(tries + 1, now), lastError: String(error).slice(0, 500) })
            .where(eq(sampleRemovals.sampleId, sampleId)),
        );
      }
  }

  /** Should this worker stop half way, they are taken up again in ten minutes. */
  private claim(now: Date) {
    return this.db.withUser(null, async (tx) => {
      const due = await tx
        .select({ sampleId: sampleRemovals.sampleId, tries: sampleRemovals.tries })
        .from(sampleRemovals)
        .where(sql`${sampleRemovals.nextAt} <= ${now}`)
        .orderBy(asc(sampleRemovals.nextAt))
        .limit(10)
        .for('update', { skipLocked: true });
      if (due.length > 0)
        await tx
          .update(sampleRemovals)
          .set({
            nextAt: new Date(now.getTime() + 10 * MINUTE),
            tries: sql`${sampleRemovals.tries} + 1`,
          })
          .where(
            inArray(
              sampleRemovals.sampleId,
              due.map((row) => row.sampleId),
            ),
          );
      return due;
    });
  }
}
