import { Readable } from 'node:stream';
import { Controller, Get, Inject, Query, Res, StreamableFile } from '@nestjs/common';
import {
  and,
  asc,
  auditLog,
  count,
  desc,
  eq,
  gte,
  inArray,
  lt,
  sql,
  type SQL,
  type TenantDatabase,
} from '@dip-ledger/db';
import { effectiveGrant, stationsWithPermission } from '@dip-ledger/domain';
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

/** PLT-13: the CSV reads this many entries at a time, so a year of entries never sits in memory at once. */
export const CSV_BATCH = 500;

/** Every column of the audit log, to select beside the exact server time. */
const allColumns = {
  seq: auditLog.seq,
  tenantId: auditLog.tenantId,
  serverAt: auditLog.serverAt,
  deviceAt: auditLog.deviceAt,
  userId: auditLog.userId,
  deviceId: auditLog.deviceId,
  uploadedBy: auditLog.uploadedBy,
  stationId: auditLog.stationId,
  action: auditLog.action,
  entityType: auditLog.entityType,
  entityId: auditLog.entityId,
  before: auditLog.before,
  after: auditLog.after,
  reason: auditLog.reason,
};

/** The entry's server time to the microsecond, in UTC, as the page cursor writes it. */
const serverAtExact = sql<string>`to_char(${auditLog.serverAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const key = sql`(${auditLog.serverAt}, ${auditLog.seq})`;

function cursorOf(row: { exact: string; seq: bigint }): string {
  return `${row.exact}~${row.seq}`;
}

function cursorSql(cursor: string): SQL {
  const [at, seq] = cursor.split('~');
  return sql`(${at}::timestamptz, ${seq}::bigint)`;
}

type Row = typeof auditLog.$inferSelect & { exact: string };

/** What a cost is called in the entries that carry one (BR-MRT-01, WET-03). */
const COSTS = new Set([
  'valueKobo',
  'productCostPerUnitKobo',
  'freightKobo',
  'otherCostsKobo',
  'averageMillikobo',
  'costMillikobo',
]);

/** Costs and what goods are worth are for holders of supplier.manage at the entry's station, here as everywhere. */
function withoutCosts(values: unknown): unknown {
  if (values === null || typeof values !== 'object' || Array.isArray(values)) return values;
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, COSTS.has(key) ? 'hidden' : value]),
  );
}

function entryOf(row: Row, auth: TenantAuth) {
  const shown = (values: unknown) =>
    effectiveGrant(auth.assignments, 'supplier.manage', row.stationId)
      ? values
      : withoutCosts(values);
  return {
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
    before: shown(row.before),
    after: shown(row.after),
    reason: row.reason,
  };
}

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
    const scope = { tenantId: auth.tenantId, userId: auth.userId };

    if (input.format === 'csv') {
      res.setHeader('content-type', 'text/csv; charset=utf-8');
      res.setHeader('content-disposition', 'attachment; filename="audit-log.csv"');
      // Every entry that matches, newest first, read in batches: each batch in its own withTenant, after the
      // last entry of the one before, so entries added meanwhile neither repeat nor shift the export.
      const db = this.db;
      async function* lines(): AsyncGenerator<string> {
        yield `${COLUMNS.join(',')}\r\n`;
        let after: string | null = null;
        for (;;) {
          const batch: Row[] = await db.withTenant(scope, (tx) =>
            tx
              .select({ ...allColumns, exact: serverAtExact })
              .from(auditLog)
              .where(and(...filters, after ? sql`${key} < ${cursorSql(after)}` : undefined))
              .orderBy(desc(auditLog.serverAt), desc(auditLog.seq))
              .limit(CSV_BATCH),
          );
          if (batch.length === 0) return;
          yield batch.map((row) => csvLine(entryOf(row, auth))).join('');
          if (batch.length < CSV_BATCH) return;
          after = cursorOf(batch[batch.length - 1]!);
        }
      }
      return new StreamableFile(Readable.from(lines()));
    }

    // On screen: one page, newest first, with the total and where the newer and older pages start.
    const page = input.limit;
    const { rows, total } = await this.db.withTenant(scope, async (tx) => {
      const [{ n }] = (await tx
        .select({ n: count() })
        .from(auditLog)
        .where(and(...filters))) as [{ n: number }];
      const base = tx.select({ ...allColumns, exact: serverAtExact }).from(auditLog);
      const found: Row[] = input.after
        ? await base
            .where(and(...filters, sql`${key} > ${cursorSql(input.after)}`))
            .orderBy(asc(auditLog.serverAt), asc(auditLog.seq))
            .limit(page + 1)
        : await base
            .where(
              and(...filters, input.before ? sql`${key} < ${cursorSql(input.before)}` : undefined),
            )
            .orderBy(desc(auditLog.serverAt), desc(auditLog.seq))
            .limit(page + 1);
      return { rows: found, total: Number(n) };
    });
    const more = rows.length > page;
    const shown = rows.slice(0, page);
    if (input.after) shown.reverse();
    const first = shown[0];
    const last = shown[shown.length - 1];
    // Newer: there is a newer page when we came from one (Older) or more lie beyond this one (Newer).
    const newer = first && (input.before || (input.after && more)) ? cursorOf(first) : null;
    // Older: there is an older page when more lie beyond this one, or when we came from it (Newer).
    const older = last && (input.after || more) ? cursorOf(last) : null;
    return { entries: shown.map((row) => entryOf(row, auth)), total, newer, older };
  }
}

function csvLine(entry: Entry): string {
  return `${COLUMNS.map((column) => csvCell(entry[column])).join(',')}\r\n`;
}

type Entry = Record<(typeof COLUMNS)[number], unknown>;

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'string' ? value : JSON.stringify(value);
  // Stop spreadsheets from running a cell as a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
