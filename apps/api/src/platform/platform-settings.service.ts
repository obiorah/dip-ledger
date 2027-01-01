import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  and,
  desc,
  gte,
  lt,
  minAppVersions,
  platformSettings,
  sql,
  vatRates,
  type ConsoleDatabase,
} from '@dip-ledger/db';
import { DAY_MS, lagosDate, lagosMidnight, readPhone } from '@dip-ledger/domain';
import {
  companySettingsInput,
  type CompanySettings,
  type PlatformSettings,
} from '@dip-ledger/contracts';
import {
  SIGN_UP_EMAILS_KEY,
  signUpEmailsOf,
  TRIAL_DAYS_KEY,
  trialDaysOf,
} from '../billing/platform-settings.js';
import { logAdmin, type PlatformAdmin } from './admin-log.js';
import { CONSOLE_DATABASE } from './console-database.js';

const KEYS = Object.keys(companySettingsInput.shape) as (keyof CompanySettings)[];

/** ADM-09: what the platform keeps for everybody. Statutory payroll rates come with Phase 2. */
@Injectable()
export class PlatformSettingsService {
  constructor(@Inject(CONSOLE_DATABASE) private readonly database: ConsoleDatabase | null) {}

  read(now = new Date()): Promise<PlatformSettings> {
    return this.database!.tx(async (tx) => {
      const rows = await tx.select().from(platformSettings);
      const value = new Map(rows.map((row) => [row.key, row.value]));
      const rates = await tx.select().from(vatRates).orderBy(desc(vatRates.effectiveAt));
      const versions = await tx
        .select()
        .from(minAppVersions)
        .orderBy(desc(minAppVersions.effectiveAt), desc(minAppVersions.createdAt));
      const rate = rates.find((row) => row.effectiveAt <= now);
      const version = versions.find((row) => row.effectiveAt <= now);
      return {
        trialDays: trialDaysOf(rows),
        signUpEmailsPerHour: signUpEmailsOf(rows),
        company: Object.fromEntries(
          KEYS.map((key) => [key, value.get(key) ?? '']),
        ) as CompanySettings,
        vatRates: rates.map((row) => ({
          rateBp: row.rateBp,
          from: row.effectiveAt.toISOString(),
          reason: row.reason,
          current: row === rate,
        })),
        minAppVersions: versions.map((row) => ({
          version: row.version,
          from: row.effectiveAt.toISOString(),
          reason: row.reason,
          current: row === version,
        })),
      };
    });
  }

  async setCompany(admin: PlatformAdmin, input: CompanySettings): Promise<void> {
    const { company: before } = await this.read();
    input = { ...input };
    for (const key of ['support_phone', 'support_whatsapp'] as const) {
      const number = input[key] && readPhone(input[key]);
      if (number === null)
        throw new BadRequestException({
          code: 'INVALID_PHONE',
          message: 'Enter the support numbers like 0803 123 4567, or with a + and the country.',
        });
      input[key] = number;
    }
    const changed = KEYS.filter((key) => before[key] !== input[key]);
    if (changed.length === 0) return;
    await this.database!.tx(async (tx) => {
      for (const key of changed)
        await tx
          .insert(platformSettings)
          .values({ key, value: input[key] })
          .onConflictDoUpdate({
            target: platformSettings.key,
            set: { value: input[key], updatedAt: new Date() },
          });
      await logAdmin(tx, admin, {
        action: 'settings.company',
        entityType: 'platform_settings',
        before: Object.fromEntries(changed.map((key) => [key, before[key]])),
        after: Object.fromEntries(changed.map((key) => [key, input[key]])),
      });
    });
  }

  /** ADM-05: for businesses that sign up from now on; a trial that runs keeps its end (ADM-04 extends one). */
  async setTrialDays(admin: PlatformAdmin, days: number): Promise<void> {
    const { trialDays: before } = await this.read();
    await this.setNumber(admin, TRIAL_DAYS_KEY, 'settings.trial_days', 'days', before, days);
  }

  /** ONB-01: how many sign-up codes may go out in an hour, over all sign-ups. */
  async setSignUpEmails(admin: PlatformAdmin, perHour: number): Promise<void> {
    const { signUpEmailsPerHour: before } = await this.read();
    await this.setNumber(
      admin,
      SIGN_UP_EMAILS_KEY,
      'settings.sign_up_emails',
      'perHour',
      before,
      perHour,
    );
  }

  private async setNumber(
    admin: PlatformAdmin,
    key: string,
    action: string,
    name: string,
    before: number,
    after: number,
  ): Promise<void> {
    if (before === after) return;
    await this.database!.tx(async (tx) => {
      await tx
        .insert(platformSettings)
        .values({ key, value: String(after) })
        .onConflictDoUpdate({
          target: platformSettings.key,
          set: { value: String(after), updatedAt: new Date() },
        });
      await logAdmin(tx, admin, {
        action,
        entityType: 'platform_settings',
        before: { [name]: before },
        after: { [name]: after },
      });
    });
  }

  /** From a day after today, so no sale or bill already made gets another rate. */
  async addVatRate(
    admin: PlatformAdmin,
    { rateBp, from, reason }: { rateBp: number; from: string; reason: string },
    now = new Date(),
  ): Promise<void> {
    if (from <= lagosDate(now))
      throw new BadRequestException({
        code: 'INVALID_DAY',
        message: 'A new VAT rate starts tomorrow or later.',
      });
    const day = lagosMidnight(from);
    await this.database!.tx(async (tx) => {
      // Rates are never changed or taken out. Another for the same day replaces the first, a moment after it.
      const [same] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(vatRates)
        .where(
          and(
            gte(vatRates.effectiveAt, day),
            lt(vatRates.effectiveAt, new Date(day.getTime() + DAY_MS)),
          ),
        );
      const effectiveAt = new Date(day.getTime() + same!.n);
      await tx.insert(vatRates).values({ rateBp, effectiveAt, reason });
      await logAdmin(tx, admin, {
        action: 'settings.vat_rate',
        entityType: 'vat_rate',
        after: { rateBp, from },
        reason,
      });
    });
  }

  async addMinAppVersion(
    admin: PlatformAdmin,
    {
      version,
      from,
      reason,
    }: { version: string | null; from?: string | undefined; reason: string },
    now = new Date(),
  ): Promise<void> {
    if (from && from < lagosDate(now))
      throw new BadRequestException({
        code: 'INVALID_DAY',
        message: 'Choose today or a later day.',
      });
    const effectiveAt = from && from > lagosDate(now) ? lagosMidnight(from) : now;
    await this.database!.tx(async (tx) => {
      await tx
        .insert(minAppVersions)
        .values({ version, effectiveAt, reason, createdBy: admin.adminId });
      await logAdmin(tx, admin, {
        action: 'settings.min_app_version',
        entityType: 'min_app_version',
        after: { version, from: effectiveAt },
        reason,
      });
    });
  }
}
