import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { asc, isNull, stations, tenants, type TenantTx } from '@dip-ledger/db';
import {
  DEFAULT_TRADING_DAY_START,
  effectiveGrant,
  mayOpenReport,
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
