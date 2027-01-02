import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { asc, eq, isNull, stations, tenants, type TenantDatabase } from '@dip-ledger/db';
import {
  EXPORT_ROW_LIMIT,
  REPORT_MAX_DAYS,
  mayExportReport,
  mayOpenReport,
  reportDays,
  type FeatureKey,
} from '@dip-ledger/domain';
import {
  reportTables,
  type ReportDocument,
  type ReportFormat,
  type ReportListItem,
  type ReportQuery,
} from '@dip-ledger/contracts';
import { EntitlementService, notInPlan } from '../auth/entitlement.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { isSample } from '../onboarding/sample/is-sample.js';
import { tradingDayAt } from '../forecourt/shifts/shift-records.js';
import { tenantContext } from '../staff/staff-access.js';
import { reportPdf } from './report-pdf.js';
import { ReportLogos } from './report-logo.js';
import {
  holdsPermission,
  REPORT_GROUPS,
  ReportRegistry,
  type ReportDefinition,
} from './report-registry.js';
import { reportXlsx } from './report-xlsx.js';

export const ALL_STATIONS = 'All stations';

export interface ReportFile {
  filename: string;
  contentType: string;
  bytes: Buffer;
}

export const CONTENT_TYPE: Record<ReportFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

/**
 * RPT-12, RPT-14, NFR-15, NFR-25 (P1.7): the frame every report shares. It checks who may open the report for
 * which station and days, reads the business and the stations, lets the report make its rows, and draws the one
 * description on the screen, in Excel and in PDF.
 */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly registry: ReportRegistry,
    private readonly entitlements: EntitlementService,
    private readonly logos: ReportLogos,
  ) {}

  /** The reports the person may open with the business's plan, and those of its history (BR-SUB-09), by group. */
  async list(auth: TenantAuth): Promise<ReportListItem[]> {
    const readable = await this.readable(auth, this.registry.all());
    const order = (group: string) => {
      const at = (REPORT_GROUPS as readonly string[]).indexOf(group);
      return at === -1 ? REPORT_GROUPS.length : at;
    };
    return this.registry
      .all()
      .filter((each) => readable.has(each) && this.opens(auth, each, null))
      .sort((a, b) => order(a.group) - order(b.group) || a.title.localeCompare(b.title))
      .map(({ key, title, description, group, kind, oneDay }) => ({
        key,
        title,
        description,
        group,
        kind,
        ...(oneDay ? { oneDay } : {}),
      }));
  }

  async document(
    auth: TenantAuth,
    key: string,
    query: ReportQuery,
    now = new Date(),
  ): Promise<ReportDocument> {
    const definition = await this.definition(auth, key);
    const stationId = query.stationId ?? null;
    if (!this.opens(auth, definition, stationId)) throw refused(definition, auth);
    if (definition.oneDay && (stationId === null || query.from !== query.to)) {
      throw new BadRequestException({
        code: 'ONE_STATION_ONE_DAY',
        message: 'This report is of one station and one day. Choose them.',
      });
    }
    const days = reportDays(query.from, query.to).length;
    if (days > REPORT_MAX_DAYS) {
      throw new BadRequestException({
        code: 'PERIOD_TOO_LONG',
        message: `Choose ${REPORT_MAX_DAYS} days or fewer.`,
      });
    }
    const { businessName, sample, listed, today } = await this.db.withTenant(
      tenantContext(auth),
      async (tx) => {
        const [tenant] = await tx.select({ name: tenants.name }).from(tenants);
        const listed = await tx
          .select({ id: stations.id, name: stations.name })
          .from(stations)
          .where(stationId === null ? isNull(stations.archivedAt) : eq(stations.id, stationId))
          .orderBy(asc(stations.name), asc(stations.id));
        return {
          businessName: tenant!.name,
          sample: await isSample(tx),
          listed,
          today: await tradingDayAt(tx, now),
        };
      },
    );
    if (stationId !== null && listed.length === 0) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'This station was not found.' });
    }
    if (query.to > today) {
      throw new BadRequestException({
        code: 'PERIOD_AFTER_TODAY',
        message: 'The last day cannot be after today.',
      });
    }
    const mine = listed.filter((station) => this.opens(auth, definition, station.id));
    if (mine.length === 0) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'Your role does not include this report for any station.',
      });
    }
    const body = await definition.build({
      auth,
      stations: mine,
      oneStation: stationId !== null,
      from: query.from,
      to: query.to,
      today,
      now,
    });
    return {
      key: definition.key,
      title: definition.title,
      businessName,
      ...(sample ? { sample } : {}),
      stationName: stationId === null ? ALL_STATIONS : mine[0]!.name,
      stationId,
      from: query.from,
      to: query.to,
      asAt: now.toISOString(),
      ...body,
    };
  }

  /**
   * RPT-12: the report as a file. The company's figures need `reports.company.export`; a manager exports the
   * reports they may open for their own station (TODO(PRD-GAP), CTO 1 Jan 2027).
   */
  async export(
    auth: TenantAuth,
    key: string,
    query: ReportQuery & { format: ReportFormat },
    now = new Date(),
  ): Promise<ReportFile> {
    await this.exportable(auth, key, query.stationId ?? null);
    const report = await this.document(auth, key, query, now);
    const size = reportTables(report).reduce((sum, table) => sum + table.rows.length, 0);
    if (size > EXPORT_ROW_LIMIT) {
      // The web then asks for it with POST /reports/:key/exports, which the worker makes (RPT-12).
      throw new BadRequestException({
        code: 'TOO_MANY_ROWS',
        message: `This report has ${size.toLocaleString('en-NG')} rows, more than ${EXPORT_ROW_LIMIT.toLocaleString('en-NG')}. It is made in the background and its link is emailed.`,
      });
    }
    return this.draw(auth.tenantId, report, query.format);
  }

  /** RPT-12: whether the person may export this report for this station, or for every station (null). Throws if not. */
  async exportable(
    auth: TenantAuth,
    key: string,
    stationId: string | null,
  ): Promise<ReportDefinition> {
    const definition = await this.definition(auth, key);
    if (!this.opens(auth, definition, stationId)) throw refused(definition, auth);
    if (!mayExportReport(auth.assignments, definition.kind, stationId)) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: stationId
          ? 'Your role does not include exporting this report.'
          : 'Your role does not include exporting the figures of every station. Choose a station.',
      });
    }
    return definition;
  }

  /** The report as a file, with the name it is saved under. */
  async draw(tenantId: string, report: ReportDocument, format: ReportFormat): Promise<ReportFile> {
    const logo = await this.logos.read(tenantId);
    const bytes = format === 'pdf' ? await reportPdf(report, logo) : await reportXlsx(report, logo);
    return {
      filename: reportFilename(report, format),
      contentType: CONTENT_TYPE[format],
      bytes,
    };
  }

  /** Whether the person may open the report for a station, or, with null, for any. */
  private opens(auth: TenantAuth, definition: ReportDefinition, stationId: string | null) {
    return (
      mayOpenReport(auth.assignments, definition.kind, stationId) &&
      holdsPermission(definition, auth, stationId)
    );
  }

  /** BR-SUB-09: the reports of the plan's features, and of the features it lost that left records. */
  private readable(
    auth: TenantAuth,
    definitions: readonly ReportDefinition[],
  ): Promise<Set<ReportDefinition>> {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const { entitlements } = await this.entitlements.load(tx);
      const open = new Map<FeatureKey, boolean>();
      const found = new Set<ReportDefinition>();
      for (const each of definitions)
        for (const key of each.features) {
          if (!open.has(key))
            open.set(key, await this.entitlements.readable(tx, entitlements, [key]));
          if (open.get(key)) found.add(each);
        }
      return found;
    });
  }

  /** The report, when the plan includes it or did; otherwise as if there were none. */
  private async definition(auth: TenantAuth, key: string): Promise<ReportDefinition> {
    const definition = this.registry.get(key);
    if (!definition) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'There is no such report.' });
    }
    if (!(await this.readable(auth, [definition])).has(definition))
      throw notInPlan(definition.features);
    return definition;
  }
}

/** In the report's own words for who lacks its permission, and not for who lacks the station. */
function refused(definition: ReportDefinition, auth: TenantAuth): ForbiddenException {
  return new ForbiddenException({
    code: 'PERMISSION_DENIED',
    message:
      definition.permission && !holdsPermission(definition, auth, null)
        ? definition.permission.refusal
        : 'Your role does not include this report for this station.',
  });
}

/** "payment-mix-lekki-road-2027-01-01-to-2027-01-31.xlsx": only letters, digits and hyphens. */
export function reportFilename(report: ReportDocument, format: ReportFormat): string {
  const slug = (text: string) =>
    text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'station';
  const period = report.from === report.to ? report.from : `${report.from}-to-${report.to}`;
  return `${report.key}-${slug(report.stationName)}-${period}.${format}`;
}
