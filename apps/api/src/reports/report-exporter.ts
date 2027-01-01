import {
  HttpException,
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
  eq,
  isNull,
  lte,
  memberships,
  reportExports,
  sql,
  users,
  type TenantDatabase,
} from '@dip-ledger/db';
import { EXPORT_LINK_DAYS } from '@dip-ledger/domain';
import type { ReportFormat } from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { MailService } from '../mail/mail.service.js';
import { jobsCaptured, redisUrl } from '../notifications/job-queue.js';
import { activeAssignments } from '../staff/staff-access.js';
import { StorageService } from '../storage/storage.service.js';
import {
  REPORT_EXPORT_TRIES,
  REPORT_EXPORTS_QUEUE,
  ReportExportQueue,
  type ReportExportJob,
} from './report-export-queue.js';
import { exportPath, oneExport } from './report-exports.service.js';
import { ReportsService } from './reports.service.js';

const asError = (error: unknown) => String(error).slice(0, 500);

/**
 * RPT-12: makes one export as whoever asked, with the roles they have now, and emails them its page. Running again after
 * a crash makes the same file once more under the same key; the email goes once.
 */
@Injectable()
export class ReportExporter {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly reports: ReportsService,
    private readonly queue: ReportExportQueue,
    private readonly storage: StorageService,
    private readonly mail: MailService,
  ) {}

  /** Throws when it should be tried again. */
  async make({ tenantId, exportId }: ReportExportJob, now = new Date()): Promise<void> {
    await this.sweep(tenantId, now);
    const system = { tenantId, userId: null };
    const found = await this.db.withTenant(system, async (tx) => {
      const one = await oneExport(tx, exportId);
      if (!one) return null;
      const [member] = await tx
        .select({ membershipId: memberships.id, email: users.email })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.userId, one.row.requestedBy), isNull(memberships.deactivatedAt)));
      return {
        row: one.row,
        member: member
          ? { ...member, assignments: await activeAssignments(tx, member.membershipId) }
          : null,
      };
    });
    if (!found) throw new Error('The export is not committed yet.');
    const { row, member } = found;
    if (row.status !== 'pending') return;
    const { attempts } = row;
    try {
      // PLT-10: somebody who has left gets nothing more.
      if (!member) return await this.fail(tenantId, exportId, attempts + 1, 'No longer staff');
      const auth: TenantAuth = {
        tenantId,
        userId: row.requestedBy,
        membershipId: member.membershipId,
        assignments: member.assignments,
        deviceId: null,
        sessionId: '',
        sessionToken: '',
      };
      await this.reports.exportable(auth, row.reportKey, row.stationId);
      const report = await this.reports.document(
        auth,
        row.reportKey,
        { stationId: row.stationId ?? undefined, from: row.fromDay, to: row.toDay },
        now,
      );
      const file = await this.reports.draw(tenantId, report, row.format as ReportFormat);
      await this.storage.put(
        tenantId,
        exportPath(row.id, row.format),
        file.bytes,
        file.contentType,
      );
      const expiresAt = new Date(now.getTime() + EXPORT_LINK_DAYS * 86_400_000);
      // The email goes inside the transaction that says "ready": a refusal leaves it pending, to be tried again.
      await this.db.withTenant(system, async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`report_export:${row.id}`}))`);
        const done = await tx
          .update(reportExports)
          .set({
            status: 'ready',
            attempts: attempts + 1,
            lastError: null,
            filename: file.filename,
            readyAt: now,
            expiresAt,
          })
          .where(and(eq(reportExports.id, row.id), eq(reportExports.status, 'pending')))
          .returning({ id: reportExports.id });
        if (done.length === 0) return;
        // ONB-05: the page shows when it is ready; a sample sends no email.
        if (report.sample) return;
        await this.mail.deliver({
          to: member.email,
          subject: `Your export is ready: ${report.title}`,
          text: [
            `${report.title} of ${report.businessName}, ${report.stationName}, is ready.`,
            `Open it here: ${process.env.APP_URL ?? ''}/reports/exports/${row.id}`,
            `The link works for ${EXPORT_LINK_DAYS} days, for you only: you sign in first. Then the file is deleted.`,
          ].join('\n\n'),
        });
      });
      await this.queue.expire({ tenantId, exportId });
    } catch (error) {
      const tries = attempts + 1;
      // A refusal (a role taken away, a period that no longer fits) is not cured by trying again.
      const final =
        tries >= REPORT_EXPORT_TRIES || (error instanceof HttpException && error.getStatus() < 500);
      if (!final) {
        await this.db.withTenant(system, (tx) =>
          tx
            .update(reportExports)
            .set({ attempts: tries, lastError: asError(error) })
            .where(eq(reportExports.id, exportId)),
        );
        throw error;
      }
      await this.fail(tenantId, exportId, tries, asError(error));
      // Nobody can open it now, so it is not kept.
      await this.storage.remove(tenantId, exportPath(row.id, row.format));
      if (member)
        await this.mail.send({
          to: member.email,
          subject: 'Your export could not be made',
          text: [
            'The report you exported could not be made into a file.',
            `Open the reports and try again: ${process.env.APP_URL ?? ''}/reports`,
          ].join('\n\n'),
        });
    }
  }

  /** Deletes the files of this tenant whose 7 days are over. The rows stay. */
  async sweep(tenantId: string, now = new Date()): Promise<void> {
    const system = { tenantId, userId: null };
    const ended = await this.db.withTenant(system, (tx) =>
      tx
        .select({ id: reportExports.id, format: reportExports.format })
        .from(reportExports)
        .where(and(eq(reportExports.status, 'ready'), lte(reportExports.expiresAt, now))),
    );
    for (const { id, format } of ended) {
      await this.storage.remove(tenantId, exportPath(id, format));
      await this.db.withTenant(system, (tx) =>
        tx.update(reportExports).set({ status: 'expired' }).where(eq(reportExports.id, id)),
      );
    }
  }

  private async fail(tenantId: string, id: string, attempts: number, lastError: string) {
    await this.db.withTenant({ tenantId, userId: null }, (tx) =>
      tx
        .update(reportExports)
        .set({ status: 'failed', attempts, lastError })
        .where(and(eq(reportExports.id, id), eq(reportExports.status, 'pending'))),
    );
  }
}

/** Takes exports off their queue in apps/worker, one at a time: each may hold a big file in memory. */
@Injectable()
export class ReportExportRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ReportExportRunner.name);
  private redis: Redis | null = null;
  private worker: Worker<ReportExportJob> | null = null;

  constructor(private readonly exporter: ReportExporter) {}

  onApplicationBootstrap(): void {
    if (jobsCaptured()) return;
    this.redis = new Redis(redisUrl(), { maxRetriesPerRequest: null });
    this.redis.on('error', (error) => this.logger.error(`Redis: ${error.message}`));
    this.worker = new Worker<ReportExportJob>(
      REPORT_EXPORTS_QUEUE,
      ({ name, data }) =>
        name === 'expire' ? this.exporter.sweep(data.tenantId) : this.exporter.make(data),
      { connection: this.redis, concurrency: 1 },
    );
    this.worker.on('failed', (job, error) =>
      this.logger.warn(`Export failed (try ${job?.attemptsMade}): ${error.message}`),
    );
    this.worker.on('error', (error) => this.logger.error(`Worker: ${error.message}`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.redis?.disconnect();
  }
}
