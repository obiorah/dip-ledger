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
  businessExports,
  eq,
  isNull,
  lte,
  memberships,
  tenants,
  users,
  type TenantDatabase,
} from '@dip-ledger/db';
import { EXPORT_LINK_DAYS, tradingDayOf } from '@dip-ledger/domain';
import { TENANT_DATABASE } from '../database/database.module.js';
import { MailService } from '../mail/mail.service.js';
import { jobsCaptured, redisUrl } from '../notifications/job-queue.js';
import { isSample } from '../onboarding/sample/is-sample.js';
import { EXPORT_TRIES, type ExportJob } from '../reports/export-queue.js';
import { activeAssignments } from '../staff/staff-access.js';
import { StorageService } from '../storage/storage.service.js';
import { BUSINESS_EXPORTS_QUEUE, BusinessExportQueue } from './business-export-queue.js';
import { businessExportPath } from './business-export.service.js';
import { businessZip } from './business-zip.js';

const asError = (error: unknown) => String(error).slice(0, 500);

/** NFR-08 (ADR 0029): makes the ZIP an owner asked for, tells them, and deletes it when its days are over. */
@Injectable()
export class BusinessExporter {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly queue: BusinessExportQueue,
    private readonly storage: StorageService,
    private readonly mail: MailService,
  ) {}

  /** Throws when it should be tried again. */
  async make({ tenantId, exportId }: ExportJob, now = new Date()): Promise<void> {
    await this.sweep(tenantId, now);
    const system = { tenantId, userId: null };
    const row = await this.db.withTenant(system, async (tx) => {
      const [found] = await tx
        .select()
        .from(businessExports)
        .where(eq(businessExports.id, exportId));
      return found;
    });
    if (!row) throw new Error('The export is not committed yet.');
    if (row.status !== 'pending') return;
    const attempts = row.attempts + 1;
    const owner = await this.owner(tenantId, row.requestedBy);
    // Whoever is no longer an owner gets nothing more (PLT-10).
    if (!owner) return this.fail(tenantId, exportId, attempts, 'No longer an owner');
    const path = businessExportPath(exportId);
    try {
      await this.storage.putStream(
        tenantId,
        path,
        businessZip(this.db, this.storage, tenantId, now),
        'application/zip',
      );
      const expiresAt = new Date(now.getTime() + EXPORT_LINK_DAYS * 86_400_000);
      // The email goes inside the transaction that says "ready": a refusal leaves it pending, to be tried again.
      await this.db.withTenant(system, async (tx) => {
        const done = await tx
          .update(businessExports)
          .set({
            status: 'ready',
            attempts,
            lastError: null,
            filename: `dip-ledger-all-records-${tradingDayOf(now, '00:00')}.zip`,
            readyAt: now,
            expiresAt,
          })
          .where(and(eq(businessExports.id, exportId), eq(businessExports.status, 'pending')))
          .returning({ id: businessExports.id });
        if (done.length === 0 || (await isSample(tx))) return;
        const [business] = await tx.select({ name: tenants.name }).from(tenants);
        await this.mail.deliver({
          to: owner.email,
          subject: `All records of ${business!.name} are ready`,
          text: [
            `The file with all records of ${business!.name} is ready.`,
            `Get it under Settings: ${process.env.APP_URL ?? ''}/settings#all-records`,
            `It is there for ${EXPORT_LINK_DAYS} days, for owners only: you sign in first. Then the file is deleted.`,
          ].join('\n\n'),
        });
      });
      await this.queue.expire({ tenantId, exportId });
    } catch (error) {
      if (attempts < EXPORT_TRIES) {
        await this.db.withTenant(system, (tx) =>
          tx
            .update(businessExports)
            .set({ attempts, lastError: asError(error) })
            .where(eq(businessExports.id, exportId)),
        );
        throw error;
      }
      await this.fail(tenantId, exportId, attempts, asError(error));
      await this.storage.remove(tenantId, businessExportPath(exportId));
      await this.mail.send({
        to: owner.email,
        subject: 'Your records could not be made into a file',
        text: [
          'The file with all records of your business could not be made.',
          `Try again under Settings: ${process.env.APP_URL ?? ''}/settings#all-records`,
        ].join('\n\n'),
      });
    }
  }

  /** Deletes the files of this tenant whose days are over. The rows stay. */
  async sweep(tenantId: string, now = new Date()): Promise<void> {
    const system = { tenantId, userId: null };
    const ended = await this.db.withTenant(system, (tx) =>
      tx
        .select({ id: businessExports.id })
        .from(businessExports)
        .where(and(eq(businessExports.status, 'ready'), lte(businessExports.expiresAt, now))),
    );
    for (const { id } of ended) {
      await this.storage.remove(tenantId, businessExportPath(id));
      await this.db.withTenant(system, (tx) =>
        tx.update(businessExports).set({ status: 'expired' }).where(eq(businessExports.id, id)),
      );
    }
  }

  private owner(tenantId: string, userId: string): Promise<{ email: string } | null> {
    return this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const [member] = await tx
        .select({ membershipId: memberships.id, email: users.email })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.userId, userId), isNull(memberships.deactivatedAt)));
      if (!member) return null;
      const roles = await activeAssignments(tx, member.membershipId);
      return roles.some(({ role }) => role === 'owner') ? { email: member.email } : null;
    });
  }

  private async fail(tenantId: string, id: string, attempts: number, lastError: string) {
    await this.db.withTenant({ tenantId, userId: null }, (tx) =>
      tx
        .update(businessExports)
        .set({ status: 'failed', attempts, lastError })
        .where(and(eq(businessExports.id, id), eq(businessExports.status, 'pending'))),
    );
  }
}

/** Takes the exports off their queue in apps/worker, one at a time. */
@Injectable()
export class BusinessExportRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BusinessExportRunner.name);
  private redis: Redis | null = null;
  private worker: Worker<ExportJob> | null = null;

  constructor(private readonly exporter: BusinessExporter) {}

  onApplicationBootstrap(): void {
    if (jobsCaptured()) return;
    this.redis = new Redis(redisUrl(), { maxRetriesPerRequest: null });
    this.redis.on('error', (error) => this.logger.error(`Redis: ${error.message}`));
    this.worker = new Worker<ExportJob>(
      BUSINESS_EXPORTS_QUEUE,
      ({ name, data }) =>
        name === 'expire' ? this.exporter.sweep(data.tenantId) : this.exporter.make(data),
      { connection: this.redis, concurrency: 1 },
    );
    this.worker.on('failed', (job, error) =>
      this.logger.warn(`Business export failed (try ${job?.attemptsMade}): ${error.message}`),
    );
    this.worker.on('error', (error) => this.logger.error(`Worker: ${error.message}`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.redis?.disconnect();
  }
}
