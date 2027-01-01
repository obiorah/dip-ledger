import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  and,
  eq,
  isNull,
  reportExports,
  stations,
  users,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import { reportDays, REPORT_MAX_DAYS } from '@dip-ledger/domain';
import type {
  ReportExportFile,
  ReportExportQuery,
  ReportExportQueued,
  ReportExportStatus,
  ReportFormat,
} from '@dip-ledger/contracts';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { tradingDayAt } from '../forecourt/shifts/shift-records.js';
import { isDeliverable } from '../mail/mail.service.js';
import { isSample } from '../onboarding/sample/is-sample.js';
import { tenantContext } from '../staff/staff-access.js';
import { StorageService } from '../storage/storage.service.js';
import { ReportExportQueue } from './report-export-queue.js';
import { ALL_STATIONS, ReportsService } from './reports.service.js';

/** How long the address of the file itself works: the page gives a new one each time. */
const FILE_LINK_SECONDS = 5 * 60;

/** Where an export's file is kept, under its tenant. */
export const exportPath = (id: string, format: string) => `report-exports/${id}.${format}`;

/**
 * RPT-12 (CTO, 1 Jan 2027): exports the worker makes. The emailed link opens a page that checks sign-in and permission
 * and only then gives the file, so a forwarded email shows nobody else the figures: only whoever asked, and only while
 * their role still allows the export.
 */
@Injectable()
export class ReportExportsService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly reports: ReportsService,
    private readonly queue: ReportExportQueue,
    private readonly storage: StorageService,
  ) {}

  async request(
    auth: TenantAuth,
    key: string,
    query: ReportExportQuery,
    now = new Date(),
  ): Promise<ReportExportQueued> {
    if (auth.support) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'Support cannot have a business’s figures emailed.',
      });
    }
    const stationId = query.stationId ?? null;
    await this.reports.exportable(auth, key, stationId);
    const asked = {
      reportKey: key,
      stationId,
      fromDay: query.from,
      toDay: query.to,
      format: query.format,
    };
    const { id, emailed } = await this.db.withTenant(tenantContext(auth), async (tx) => {
      if (stationId !== null) {
        const [station] = await tx
          .select({ id: stations.id })
          .from(stations)
          .where(eq(stations.id, stationId));
        if (!station)
          throw new NotFoundException({
            code: 'NOT_FOUND',
            message: 'This station was not found.',
          });
      }
      if (reportDays(query.from, query.to).length > REPORT_MAX_DAYS)
        throw new BadRequestException({
          code: 'PERIOD_TOO_LONG',
          message: `Choose ${REPORT_MAX_DAYS} days or fewer.`,
        });
      if (query.to > (await tradingDayAt(tx, now)))
        throw new BadRequestException({
          code: 'PERIOD_AFTER_TODAY',
          message: 'The last day cannot be after today.',
        });
      const [person] = await tx
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, auth.userId));
      const emailed = !!person && isDeliverable(person.email) && !(await isSample(tx));
      // The button pressed twice is one file.
      const [waiting] = await tx
        .select({ id: reportExports.id })
        .from(reportExports)
        .where(
          and(
            eq(reportExports.requestedBy, auth.userId),
            eq(reportExports.status, 'pending'),
            eq(reportExports.reportKey, key),
            stationId === null
              ? isNull(reportExports.stationId)
              : eq(reportExports.stationId, stationId),
            eq(reportExports.fromDay, query.from),
            eq(reportExports.toDay, query.to),
            eq(reportExports.format, query.format),
          ),
        )
        .limit(1);
      if (waiting) return { id: waiting.id, emailed };
      const [made] = await tx
        .insert(reportExports)
        .values({ tenantId: auth.tenantId, requestedBy: auth.userId, ...asked })
        .returning({ id: reportExports.id });
      return { id: made!.id, emailed };
    });
    if (!(await this.queue.make({ tenantId: auth.tenantId, exportId: id }))) {
      throw new ServiceUnavailableException({
        code: 'EXPORT_NOT_STARTED',
        message: 'The file could not be started. Try again in a few minutes.',
      });
    }
    return { exportId: id, emailed };
  }

  async status(auth: TenantAuth, id: string, now = new Date()): Promise<ReportExportStatus> {
    const { row, stationName } = await this.mine(auth, id);
    const definition = await this.reports.exportable(auth, row.reportKey, row.stationId);
    return {
      id: row.id,
      title: definition.title,
      stationName: stationName ?? ALL_STATIONS,
      from: row.fromDay,
      to: row.toDay,
      format: row.format as ReportFormat,
      status: over(row, now) ? 'expired' : (row.status as ReportExportStatus['status']),
      requestedAt: row.requestedAt.toISOString(),
      expiresAt: row.expiresAt?.toISOString() ?? null,
    };
  }

  async file(auth: TenantAuth, id: string, now = new Date()): Promise<ReportExportFile> {
    const { row } = await this.mine(auth, id);
    await this.reports.exportable(auth, row.reportKey, row.stationId);
    if (over(row, now)) {
      throw new GoneException({
        code: 'EXPORT_EXPIRED',
        message: 'This file was deleted after 7 days. Export the report again.',
      });
    }
    if (row.status !== 'ready') {
      throw new ConflictException({
        code: 'EXPORT_NOT_READY',
        message: 'This file is not ready yet.',
      });
    }
    return {
      url: await this.storage.presignGet(
        auth.tenantId,
        exportPath(row.id, row.format),
        FILE_LINK_SECONDS,
        row.filename!,
      ),
    };
  }

  /** The export, when this person asked for it. Anybody else learns nothing, not even that there is one. */
  private async mine(auth: TenantAuth, id: string) {
    const found = await this.db.withTenant(tenantContext(auth), (tx) => oneExport(tx, id));
    if (!found || found.row.requestedBy !== auth.userId) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'There is no such export here. Only the person who asked for it can open it.',
      });
    }
    return found;
  }
}

type ExportRow = typeof reportExports.$inferSelect;

const over = (row: ExportRow, now: Date) =>
  row.status === 'expired' || (row.status === 'ready' && row.expiresAt! <= now);

export async function oneExport(
  tx: TenantTx,
  id: string,
): Promise<{ row: ExportRow; stationName: string | null } | null> {
  const [found] = await tx
    .select({ row: reportExports, stationName: stations.name })
    .from(reportExports)
    .leftJoin(stations, eq(stations.id, reportExports.stationId))
    .where(eq(reportExports.id, id));
  return found ?? null;
}
