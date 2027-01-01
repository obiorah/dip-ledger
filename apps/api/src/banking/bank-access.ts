import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { asc, isNull, sql, stations, tenants, type TenantTx } from '@dip-ledger/db';
import {
  DEFAULT_TRADING_DAY_START,
  effectiveGrant,
  mayOpenReport,
  REPORT_MAX_DAYS,
  reportDays,
  tradingDayOf,
} from '@dip-ledger/domain';
import type { TenantAuth } from '../common/http.js';

/** The plans the bank pages come with: wherever cash is counted, in fuel shifts or at a mart till. */
export const BANK_FEATURES = ['forecourt.shifts', 'mart.pos'] as const;

// TODO(PRD-GAP): RPT-09 does not say who records and who sees lodgements. Meanwhile (CTO, 1 Jan 2027): owners and
// accountants (reports.company.view) record and see everything; a manager sees their own station only.

/** Whether the person records lodgements for the station. */
export const mayRecordAt = (auth: TenantAuth, stationId: string): boolean =>
  effectiveGrant(auth.assignments, 'reports.company.view', stationId) !== null;

/**
 * RPT-09 (CTO, 1 Jan 2027): a bank's lines are customers' names and amounts, of the whole business. Only an owner or an
 * accountant of the whole business sees them: one of a single station does not.
 */
export function assertSeesStatements(auth: TenantAuth): void {
  if (effectiveGrant(auth.assignments, 'reports.company.view', null)) return;
  throw new ForbiddenException({
    code: 'PERMISSION_DENIED',
    message: 'Bank statements are for owners and accountants of the whole business.',
  });
}

/** Statements and matches change one writer at a time, so a line is never imported or matched twice. */
export const lockStatements = (tx: TenantTx, auth: TenantAuth) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`bank_statements:${auth.tenantId}`}))`);

export function assertPeriod(from: string, to: string): void {
  if (from > to)
    throw new BadRequestException({
      code: 'BAD_PERIOD',
      message: 'The first day is after the last.',
    });
  if (reportDays(from, to).length > REPORT_MAX_DAYS)
    throw new BadRequestException({
      code: 'PERIOD_TOO_LONG',
      message: `Choose ${REPORT_MAX_DAYS} days or fewer.`,
    });
}

/** The stations whose lodgements the person sees; a station they may not see is not found. */
export async function bankStations(tx: TenantTx, auth: TenantAuth, stationId?: string) {
  const all = await tx
    .select({ id: stations.id, name: stations.name })
    .from(stations)
    .where(stationId ? undefined : isNull(stations.archivedAt))
    .orderBy(asc(stations.name), asc(stations.id));
  const seen = all.filter(
    (station) =>
      (!stationId || station.id === stationId) &&
      mayOpenReport(auth.assignments, 'cash', station.id),
  );
  if (stationId && seen.length === 0) throw new NotFoundException('No such station');
  return seen;
}

/** A storekeeper's `reports.station.view` is for stock only, so the permission alone is not enough here. */
export function assertSeesCash(auth: TenantAuth): void {
  if (mayOpenReport(auth.assignments, 'cash', null)) return;
  throw new ForbiddenException({
    code: 'PERMISSION_DENIED',
    message: 'Your role does not include the bank pages.',
  });
}

export async function todayOf(tx: TenantTx, now: Date): Promise<string> {
  const [tenant] = await tx.select({ dayStart: tenants.tradingDayStart }).from(tenants);
  return tradingDayOf(now, tenant?.dayStart.slice(0, 5) ?? DEFAULT_TRADING_DAY_START);
}

export const accountText = (account: {
  bankName: string;
  name: string;
  lastDigits: string | null;
}): string =>
  `${account.bankName}, ${account.name}${account.lastDigits ? ` (${account.lastDigits})` : ''}`;
