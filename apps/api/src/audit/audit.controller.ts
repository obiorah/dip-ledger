import { Controller, Get, Inject, Query, Res } from '@nestjs/common';
import {
  and,
  auditLog,
  desc,
  eq,
  gte,
  inArray,
  lt,
  type SQL,
  type TenantDatabase,
} from '@dip-ledger/db';
import { stationsWithPermission } from '@dip-ledger/domain';
import { auditLogQuery } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { parse, type ApiResponse, type TenantAuth } from '../common/http.js';
import { RequirePermission, TenantCaller } from '../auth/decorators.js';

const COLUMNS = [
  'seq',
  'serverAt',
  'deviceAt',
  'userId',
  'deviceId',
  'uploadedBy',
  'stationId',
  'action',
  'entityType',
  'entityId',
  'before',
  'after',
  'reason',
] as const;

/** PLT-13: search the audit log by date, user, station, action and entity; export it as CSV. */
@Controller('audit-log')
export class AuditController {
  constructor(@Inject(TENANT_DATABASE) private readonly db: TenantDatabase) {}

  @Get()
  @RequirePermission('audit.log.view')
  async search(
    @TenantCaller() auth: TenantAuth,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ApiResponse,
  ) {
    const input = parse(auditLogQuery, query);
    const filters: SQL[] = [];
    if (input.from) filters.push(gte(auditLog.serverAt, new Date(input.from)));
    if (input.to) filters.push(lt(auditLog.serverAt, new Date(input.to)));
    if (input.userId) filters.push(eq(auditLog.userId, input.userId));
    if (input.stationId) filters.push(eq(auditLog.stationId, input.stationId));
    if (input.action) filters.push(eq(auditLog.action, input.action));
    if (input.entityType) filters.push(eq(auditLog.entityType, input.entityType));
    if (input.entityId) filters.push(eq(auditLog.entityId, input.entityId));
    // A station manager sees only entries at their stations (matrix: audit.log.view S).
    const where = stationsWithPermission(auth.assignments, 'audit.log.view');
    if (where !== 'all') filters.push(inArray(auditLog.stationId, where));

    const rows = await this.db.withTenant({ tenantId: auth.tenantId, userId: auth.userId }, (tx) =>
      tx
        .select()
        .from(auditLog)
        .where(and(...filters))
        .orderBy(desc(auditLog.serverAt), desc(auditLog.seq))
        .limit(input.limit),
    );
    const entries = rows.map((row) => ({
      seq: row.seq.toString(),
      serverAt: row.serverAt.toISOString(),
      deviceAt: row.deviceAt?.toISOString() ?? null,
      userId: row.userId,
      deviceId: row.deviceId,
      uploadedBy: row.uploadedBy,
      stationId: row.stationId,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      before: row.before,
      after: row.after,
      reason: row.reason,
    }));

    if (input.format === 'csv') {
      res.setHeader('content-type', 'text/csv; charset=utf-8');
      res.setHeader('content-disposition', 'attachment; filename="audit-log.csv"');
      return toCsv(entries);
    }
    return { entries };
  }
}

type Entry = Record<(typeof COLUMNS)[number], unknown>;

export function toCsv(entries: readonly Entry[]): string {
  const lines = [COLUMNS.join(',')];
  for (const entry of entries)
    lines.push(COLUMNS.map((column) => csvCell(entry[column])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  // Stop spreadsheets from running a cell as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
