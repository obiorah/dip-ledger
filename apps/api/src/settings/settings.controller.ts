import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Patch,
  Post,
} from '@nestjs/common';
import { eq, tenants, tradingDays, type TenantDatabase, type TenantTx } from '@dip-ledger/db';
import {
  changeDayStart,
  dayStartForPhones,
  dayStartOn,
  nextDayStart,
  tradingDayOf,
  type DayStart,
} from '@dip-ledger/domain';
import { logoUploadInput, setLogoInput, updateSettingsInput } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { parse, type TenantAuth } from '../common/http.js';
import { RequirePermission, TenantCaller } from '../auth/decorators.js';
import { AuditService } from '../audit/audit.service.js';
import { JobQueue } from '../notifications/job-queue.js';
import { StorageService } from '../storage/storage.service.js';
import { assertImageArrived, IMAGE_ENDINGS } from '../storage/image-type.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';

const LOGO_PATH = /^branding\/logo-[0-9a-f-]{36}\.(png|jpg|webp)$/;

/** PLT-14: company settings. Every member can read them (receipts and the station app need them). */
@Controller('settings')
export class SettingsController {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly jobs: JobQueue,
  ) {}

  @Get()
  async get(@TenantCaller() auth: TenantAuth) {
    const settings = await this.db.withTenant(tenantContext(auth), (tx) => read(tx));
    return {
      ...settings,
      logoUrl: settings.logo ? await this.storage.presignGet(auth.tenantId, settings.logo) : null,
    };
  }

  @Patch()
  @RequirePermission('company.settings.manage')
  async update(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    const input = parse(updateSettingsInput, body);
    const { varianceTier1Kobo, varianceTier2Kobo, tradingDayStart, ...rest } = input;
    const settings = await this.db.withTenant(tenantContext(auth), async (tx) => {
      const before = await read(tx);
      if (Object.keys(input).length === 0) return before;
      await tx
        .update(tenants)
        .set({
          ...rest,
          ...(tradingDayStart ? await newDayStart(tx, tradingDayStart, new Date()) : {}),
          ...(varianceTier1Kobo && varianceTier2Kobo
            ? {
                varianceTier1Kobo: BigInt(varianceTier1Kobo),
                varianceTier2Kobo: BigInt(varianceTier2Kobo),
              }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(tenants.id, auth.tenantId));
      const after = await read(tx);
      const changed = Object.keys(input) as (keyof typeof input)[];
      await this.audit.record(tx, actorOf(auth), {
        action: 'settings.update',
        entityType: 'tenant',
        entityId: auth.tenantId,
        before: Object.fromEntries(changed.map((key) => [key, audited(before, key)])),
        after: Object.fromEntries(changed.map((key) => [key, audited(after, key)])),
      });
      return after;
    });
    // The worker gives the phones the new start when it begins, and sends the reminders of the day by it.
    if (tradingDayStart) this.jobs.add({ name: 'tanks', tenantId: auth.tenantId });
    return settings;
  }

  /** Step 1 of a logo change: a short-lived URL the browser uploads the image to. */
  @Post('logo-upload')
  @RequirePermission('company.settings.manage')
  async logoUpload(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    const { contentType } = parse(logoUploadInput, body);
    const key = `branding/logo-${randomUUID()}.${IMAGE_ENDINGS[contentType]}`;
    return { key, uploadUrl: await this.storage.presignPut(auth.tenantId, key, contentType) };
  }

  /** Step 2: use the uploaded image as the logo. */
  @Post('logo')
  @HttpCode(204)
  @RequirePermission('company.settings.manage')
  async setLogo(@TenantCaller() auth: TenantAuth, @Body() body: unknown) {
    const { key } = parse(setLogoInput, body);
    if (!LOGO_PATH.test(key)) throw new BadRequestException('Not a logo upload key');
    await assertImageArrived(this.storage, auth.tenantId, key);
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const before = await read(tx);
      await tx
        .update(tenants)
        .set({ logo: key, updatedAt: new Date() })
        .where(eq(tenants.id, auth.tenantId));
      await this.audit.record(tx, actorOf(auth), {
        action: 'settings.logo',
        entityType: 'tenant',
        entityId: auth.tenantId,
        before: { logo: before.logo },
        after: { logo: key },
      });
    });
  }
}

/** PLT-14: a new day start counts from the next trading day; the list of them is read and written under a lock. */
async function newDayStart(tx: TenantTx, start: string, now: Date) {
  const [tenant] = await tx.select({ dayStart: tradingDays }).from(tenants).for('no key update');
  const dayStart = changeDayStart(tenant!.dayStart, start, now);
  return {
    tradingDayStart: dayStartForPhones(dayStart, now).start,
    tradingDayStarts: typeof dayStart === 'string' ? [] : dayStart,
  };
}

type Settings = Awaited<ReturnType<typeof read>>;

/** PLT-13: a day start is audited with the day it counts from. */
const audited = (
  settings: Settings,
  key: Exclude<keyof Settings, 'logo' | 'tradingDays' | 'nextDayStart'>,
) =>
  key === 'tradingDayStart' && settings.nextDayStart
    ? `${settings.nextDayStart.start} from ${settings.nextDayStart.from}`
    : settings[key];

async function read(tx: TenantTx) {
  const [tenant] = await tx
    .select({
      name: tenants.name,
      logo: tenants.logo,
      address: tenants.address,
      rcNumber: tenants.rcNumber,
      tin: tenants.tin,
      tradingDays,
      currencyDisplay: tenants.currencyDisplay,
      receiptFooter: tenants.receiptFooter,
      deviceIdleMinutes: tenants.deviceIdleMinutes,
      varianceTier1Kobo: tenants.varianceTier1Kobo,
      varianceTier2Kobo: tenants.varianceTier2Kobo,
    })
    .from(tenants);
  if (!tenant) throw new Error('The active tenant is not visible');
  const now = new Date();
  const dayStart: DayStart = tenant.tradingDays;
  return {
    ...tenant,
    /** PLT-14: the start of the trading day that runs now, and the one that is to come. */
    tradingDayStart: dayStartOn(tradingDayOf(now, dayStart), dayStart),
    nextDayStart: nextDayStart(dayStart, now),
    varianceTier1Kobo: tenant.varianceTier1Kobo.toString(),
    varianceTier2Kobo: tenant.varianceTier2Kobo.toString(),
  };
}
