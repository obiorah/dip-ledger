import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  gte,
  isNull,
  lte,
  notifications,
  shifts,
  stations,
  tenants,
  tradingDays,
  tillSessions,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  daysEndingOn,
  dueSummary,
  nextSummaryRun,
  summaryKey,
  tradingDayBounds,
  type SummaryRun,
  type DayStart,
} from '@dip-ledger/domain';
import { TENANT_DATABASE } from '../database/database.module.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { readOverview } from './overview.service.js';
import { summaryEmail, summaryLine } from './daily-summary.text.js';

/** A business without a shift or till in this many days is not trading, and gets no summary. */
const TRADING_WITHIN_DAYS = 8;

const day = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const moment = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});
const plain = (text: string) =>
  text.replace(/\s/g, ' ').replace(/ (AM|PM)$/i, (it) => it.toLowerCase());
export const dayText = (tradingDay: string) =>
  day.format(new Date(`${tradingDay}T00:00:00Z`)).replace(',', '');

/** NOT-04: the daily owner summary, for the background job (apps/worker). Every figure is the daily figures' (RPT-13). */
@Injectable()
export class DailySummaryService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * Raises the summary due at `now` and returns when the next one falls due. An owner is told of a trading day once (its
   * dedupe key), so it may run at any time, again after a restart, and in two workers at once.
   */
  check(tenantId: string, now: Date): Promise<Date | null> {
    return this.db.withTenant({ tenantId, userId: null }, async (tx) => {
      const [tenant] = await tx
        .select({
          name: tenants.name,
          time: tenants.summaryTime,
          setAt: tenants.summaryTimeSetAt,
          dayStart: tradingDays,
        })
        .from(tenants);
      if (!tenant) return null;
      const due = dueSummary(now, tenant);
      if (due && !(await alreadyRaised(tx, due.tradingDay)))
        await this.raise(tx, { tenantId, ...tenant }, due, now);
      return nextSummaryRun(now, tenant.time, tenant.dayStart).at;
    });
  }

  private async raise(
    tx: TenantTx,
    tenant: { tenantId: string; name: string; dayStart: DayStart },
    { tradingDay }: SummaryRun,
    now: Date,
  ): Promise<void> {
    const mine = await tx
      .select({ id: stations.id, name: stations.name })
      .from(stations)
      .where(isNull(stations.archivedAt))
      .orderBy(asc(stations.name), asc(stations.id));
    if (mine.length === 0 || !(await trades(tx, tradingDay))) return;
    // Before the figures are read: nobody to tell, when every owner turned it off.
    const owners = await this.notifications.owners(tx);
    const reached = await this.notifications.reached(tx, 'daily_summary', owners);
    if (reached.length === 0) return;
    const dayEnd = tradingDayBounds(tradingDay, tenant.dayStart).to;
    // A summary that goes out late, after its day ended, is about the whole day.
    const today = now.getTime() < dayEnd.getTime();
    const overview = await readOverview(tx, { day: tradingDay, today, dayEnd, mine }, now);
    const when = (iso: string) => plain(moment.format(new Date(iso)));
    await this.notifications.raise(tx, {
      tenantId: tenant.tenantId,
      stationId: null,
      type: 'daily_summary',
      entityType: 'tenant',
      entityId: tenant.tenantId,
      dedupeKey: summaryKey(tradingDay),
      params: {
        tradingDay,
        dayText: dayText(tradingDay),
        ...(today ? {} : { whole: 'yes' }),
        figures: summaryLine(overview, when),
      },
      emailText: summaryEmail(overview, {
        business: tenant.name,
        dayText: dayText(tradingDay),
        clock: plain(clock.format(now)),
        when,
        link: `${process.env.APP_URL ?? ''}/?day=${tradingDay}`,
      }),
      to: reached.map(({ userId }) => userId),
    });
  }
}

/** Whether a day's summary went out, to any owner. */
export async function alreadyRaised(tx: TenantTx, tradingDay: string): Promise<boolean> {
  const [sent] = await tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, 'daily_summary'),
        eq(notifications.dedupeKey, summaryKey(tradingDay)),
      ),
    )
    .limit(1);
  return sent !== undefined;
}

/**
 * Whether anything was sold lately.
 * TODO(PRD-GAP): NOT-04 does not say what a business that stopped or has not started gets. Meanwhile: no summary after a
 * week without a shift or a till.
 */
async function trades(tx: TenantTx, tradingDay: string): Promise<boolean> {
  const since = daysEndingOn(tradingDay, TRADING_WITHIN_DAYS)[0]!;
  const [shift] = await tx
    .select({ id: shifts.id })
    .from(shifts)
    .where(and(gte(shifts.tradingDay, since), lte(shifts.tradingDay, tradingDay)))
    .limit(1);
  if (shift) return true;
  const [till] = await tx
    .select({ id: tillSessions.id })
    .from(tillSessions)
    .where(and(gte(tillSessions.tradingDay, since), lte(tillSessions.tradingDay, tradingDay)))
    .limit(1);
  return till !== undefined;
}
