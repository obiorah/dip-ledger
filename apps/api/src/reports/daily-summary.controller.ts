import { Body, Controller, Get, Inject, Put } from '@nestjs/common';
import { summaryTimeInput, type SummaryTime } from '@dip-ledger/contracts';
import { eq, tenants, tradingDays, type TenantDatabase, type TenantTx } from '@dip-ledger/db';
import { dayStartOn, nextSummaryRun } from '@dip-ledger/domain';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission, TenantCaller } from '../auth/decorators.js';
import { parse, type TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { alreadyRaised } from './daily-summary.service.js';

/** NOT-04: when the daily owner summary goes out: any time of day, one for the business, set by an owner. */
@Controller('settings/daily-summary')
export class DailySummaryController {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  @Get()
  @RequirePermission('company.settings.manage')
  get(@TenantCaller() auth: TenantAuth): Promise<SummaryTime> {
    return this.db.withTenant(tenantContext(auth), (tx) => read(tx, new Date()));
  }

  @Put()
  @RequirePermission('company.settings.manage')
  async set(@TenantCaller() auth: TenantAuth, @Body() body: unknown): Promise<SummaryTime> {
    const { time } = parse(summaryTimeInput, body);
    const now = new Date();
    const after = await this.db.withTenant(tenantContext(auth), async (tx) => {
      const before = await read(tx, now);
      if (before.time === time) return before;
      await tx
        .update(tenants)
        .set({ summaryTime: time, summaryTimeSetAt: now, updatedAt: now })
        .where(eq(tenants.id, auth.tenantId));
      await this.audit.record(tx, actorOf(auth), {
        action: 'settings.daily_summary',
        entityType: 'tenant',
        entityId: auth.tenantId,
        before: { summaryTime: before.time },
        after: { summaryTime: time },
      });
      return read(tx, now);
    });
    // The worker works out again when to come back.
    this.notifications.checkTanks(auth.tenantId);
    return after;
  }
}

async function read(tx: TenantTx, now: Date): Promise<SummaryTime> {
  const [tenant] = await tx
    .select({ time: tenants.summaryTime, dayStart: tradingDays })
    .from(tenants);
  if (!tenant) throw new Error('The active tenant is not visible');
  let next = nextSummaryRun(now, tenant.time, tenant.dayStart);
  // The day it would cover was already told: the one after it.
  if (await alreadyRaised(tx, next.tradingDay))
    next = nextSummaryRun(next.at, tenant.time, tenant.dayStart);
  return {
    time: tenant.time.slice(0, 5),
    tradingDayStart: dayStartOn(next.tradingDay, tenant.dayStart),
    next: { at: next.at.toISOString(), tradingDay: next.tradingDay, whole: next.whole },
  };
}
