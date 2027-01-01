import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  billingNotices,
  eq,
  isNull,
  stationLicences,
  stations,
  subscriptions,
  tenantOverrides,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  DAY_MS,
  isFeatureKey,
  isLimitKey,
  lagosMidnight,
  LICENCE_SIGNATURE_BYTES,
  licenceTypeOf,
  overrideText,
  trialEndRefusal,
} from '@dip-ledger/domain';
import type { AddOverrideInput, LicenceDecisionInput } from '@dip-ledger/contracts';
import { AuditService, type AuditEntry } from '../audit/audit.service.js';
import { BillingService } from '../billing/billing.service.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { StorageService } from '../storage/storage.service.js';
import { logAdmin, type PlatformAdmin } from './admin-log.js';
import { noTenant, PlatformReader } from './platform-reader.js';

/** The moment a chosen last day is over. */
const endOf = (lastDay: string) => new Date(lagosMidnight(lastDay).getTime() + DAY_MS);
type Subscription = typeof subscriptions.$inferSelect;

/**
 * ADM-04, ADM-11: what an admin does to one business. It runs as app_user inside that business's own transaction,
 * like everything else that changes a tenant: the console's role cannot write there at all (ADR 0031). Each is
 * logged twice in that transaction: for the owner in the business's audit log, and in the console's.
 */
@Injectable()
export class TenantActionsService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly billing: BillingService,
    private readonly audit: AuditService,
    private readonly reader: PlatformReader,
    private readonly storage: StorageService,
  ) {}

  async extendTrial(
    admin: PlatformAdmin,
    tenantId: string,
    { lastDay, reason }: { lastDay: string; reason: string },
    now = new Date(),
  ): Promise<void> {
    const endsAt = endOf(lastDay);
    await this.change(tenantId, async (tx, subscription) => {
      const problem = trialEndRefusal(
        { trialEndsAt: subscription.trialEndsAt, paysForPlan: !!subscription.billingInterval },
        endsAt,
        now,
      );
      if (problem) throw new ConflictException({ code: 'TRIAL_NOT_EXTENDED', message: problem });
      await tx
        .update(subscriptions)
        .set({ trialEndsAt: endsAt, status: 'trialing', updatedAt: now })
        .where(eq(subscriptions.id, subscription.id));
      await this.record(tx, admin, tenantId, {
        action: 'trial_extended',
        entityType: 'subscription',
        entityId: subscription.id,
        before: { trialEndsAt: subscription.trialEndsAt },
        after: { trialEndsAt: endsAt },
        reason,
      });
    });
  }

  async applyCoupon(
    admin: PlatformAdmin,
    tenantId: string,
    { code, reason }: { code: string; reason: string },
    now = new Date(),
  ): Promise<void> {
    await this.change(tenantId, async (tx) => {
      // It writes the business's own audit entry.
      await this.billing.takeCoupon(
        tx,
        { tenantId, userId: null, deviceId: null },
        code,
        now,
        admin,
      );
      await logAdmin(tx, admin, {
        action: 'tenant.coupon_applied',
        tenantId,
        entityType: 'coupon',
        entityId: code,
        reason,
      });
    });
  }

  /**
   * Suspended: read-only until an admin takes it back, whatever it has paid, and nothing renews meanwhile.
   *
   * TODO(PRD-GAP): ADM-04 does not say whether the paid days of a suspension are given back. Default: they are not.
   */
  async setSuspended(
    admin: PlatformAdmin,
    tenantId: string,
    { suspended, reason }: { suspended: boolean; reason: string },
    now = new Date(),
  ): Promise<void> {
    await this.change(tenantId, async (tx, subscription) => {
      if (!!subscription.suspendedAt === suspended)
        throw new ConflictException({
          code: 'NOTHING_TO_CHANGE',
          message: suspended ? 'It is suspended already.' : 'It is not suspended.',
        });
      await tx
        .update(subscriptions)
        .set({
          suspendedAt: suspended ? now : null,
          suspendedReason: suspended ? reason : null,
          updatedAt: now,
        })
        .where(eq(subscriptions.id, subscription.id));
      await this.record(tx, admin, tenantId, {
        action: suspended ? 'suspended' : 'reactivated',
        entityType: 'subscription',
        entityId: subscription.id,
        before: { suspended: !suspended },
        after: { suspended },
        reason,
      });
      await this.write(tx, tenantId, {
        subject: suspended
          ? 'Your Dip Ledger business is suspended'
          : 'Your Dip Ledger business works again',
        text: suspended
          ? `We have suspended your business on Dip Ledger.\n\nReason: ${reason}\n\nNo new shifts, tills, orders or price changes can be made. What is open can close, reports work, and your records are kept. You will not be charged while it is suspended. Answer this email if you think this is wrong.`
          : `Your business on Dip Ledger is no longer suspended, and everything works as before.\n\nReason: ${reason}`,
      });
    });
  }

  /** ADM-04, ONB-06. Only a licence still waiting can be decided; the owner uploads another after a rejection. */
  async decideLicence(
    admin: PlatformAdmin,
    licenceId: string,
    input: LicenceDecisionInput,
    now = new Date(),
  ): Promise<void> {
    const { tenantId } = await this.reader.licenceFile(licenceId);
    const verified = input.decision === 'verified';
    const reason = input.decision === 'rejected' ? input.reason : undefined;
    await this.change(tenantId, async (tx) => {
      const [licence] = await tx
        .update(stationLicences)
        .set({
          status: input.decision,
          reason: reason ?? null,
          decidedBy: admin.adminId,
          decidedAt: now,
        })
        .where(and(eq(stationLicences.id, licenceId), eq(stationLicences.status, 'pending')))
        .returning();
      if (!licence)
        throw new ConflictException({
          code: 'ALREADY_DECIDED',
          message: 'Somebody has already decided this licence.',
        });
      const [station] = await tx
        .select({ name: stations.name })
        .from(stations)
        .where(eq(stations.id, licence.stationId));
      await this.record(tx, admin, tenantId, {
        action: verified ? 'licence_verified' : 'licence_rejected',
        entityType: 'station',
        entityId: licence.stationId,
        stationId: licence.stationId,
        before: { verification: 'pending' },
        after: { verification: input.decision },
        reason,
      });
      await this.write(tx, tenantId, {
        subject: verified
          ? `${station!.name} is verified`
          : `We could not verify the licence of ${station!.name}`,
        text: verified
          ? `We have checked the NMDPRA licence of ${station!.name}. The station is now verified on Dip Ledger.`
          : `We have looked at the NMDPRA licence of ${station!.name} and could not accept it.\n\nReason: ${reason}\n\nYou can send another file on the station’s page. Your stations go on working as before.`,
      });
    });
  }

  /** ONB-06: a link that works for five minutes. Opening a licence is logged. */
  async licenceLink(admin: PlatformAdmin, licenceId: string): Promise<{ url: string }> {
    const { tenantId, path, contentType } = await this.reader.licenceFile(licenceId);
    // Looked at again: an upload link lives a little longer than the check when it was stored.
    const first = await this.storage.firstBytes(tenantId, path, LICENCE_SIGNATURE_BYTES);
    if (licenceTypeOf(first) !== contentType)
      throw new ConflictException({
        code: 'INVALID_FILE',
        message: 'This file is not what it was when it was sent. Reject it.',
      });
    await this.db.withTenant({ tenantId, userId: null }, (tx) =>
      logAdmin(tx, admin, {
        action: 'tenant.licence_opened',
        tenantId,
        entityType: 'station_licence',
        entityId: licenceId,
      }),
    );
    return { url: await this.storage.presignGet(tenantId, path) };
  }

  /** ADM-11. */
  async addOverride(
    admin: PlatformAdmin,
    tenantId: string,
    input: AddOverrideInput,
    now = new Date(),
  ): Promise<void> {
    const isLimit = isLimitKey(input.key);
    if (!isLimit && !isFeatureKey(input.key)) throw invalid('There is no such feature or limit.');
    if (isLimit !== (input.value !== undefined))
      throw invalid(isLimit ? 'Enter the limit, or choose unlimited.' : 'A feature has no number.');
    const expiresAt = input.lastDay ? endOf(input.lastDay) : null;
    if (expiresAt && expiresAt <= now) throw invalid('Choose today or a later day.');
    const value = typeof input.value === 'string' ? BigInt(input.value) : null;
    await this.change(tenantId, async (tx) => {
      const [made] = await tx
        .insert(tenantOverrides)
        .values({
          tenantId,
          kind: isLimit ? 'limit' : 'feature',
          key: input.key,
          value,
          reason: input.reason,
          expiresAt,
          createdBy: admin.adminId,
          createdAt: now,
        })
        .returning({ id: tenantOverrides.id });
      await this.record(tx, admin, tenantId, {
        action: 'override_added',
        entityType: 'tenant_override',
        entityId: made!.id,
        after: { gives: overrideText({ key: input.key, value }), expiresAt },
        reason: input.reason,
      });
    });
  }

  async endOverride(
    admin: PlatformAdmin,
    tenantId: string,
    overrideId: string,
    { reason }: { reason: string },
    now = new Date(),
  ): Promise<void> {
    await this.change(tenantId, async (tx) => {
      const [ended] = await tx
        .update(tenantOverrides)
        .set({ endedAt: now, endedBy: admin.adminId })
        .where(and(eq(tenantOverrides.id, overrideId), isNull(tenantOverrides.endedAt)))
        .returning();
      if (!ended) throw new NotFoundException({ code: 'OVERRIDE_NOT_FOUND' });
      await this.record(tx, admin, tenantId, {
        action: 'override_ended',
        entityType: 'tenant_override',
        entityId: overrideId,
        before: { gives: overrideText(ended), expiresAt: ended.expiresAt },
        reason,
      });
    });
  }

  /** In the business's turn for billing changes, and the worker looks at it right after. */
  private change(
    tenantId: string,
    fn: (tx: TenantTx, subscription: Subscription) => Promise<void>,
  ): Promise<void> {
    return this.billing.change({ tenantId, userId: null }, async (tx) => {
      const [subscription] = await tx.select().from(subscriptions);
      if (!subscription) throw noTenant();
      await fn(tx, subscription);
      await this.billing.lookAgain(tx, tenantId, new Date());
    });
  }

  private async record(
    tx: TenantTx,
    admin: PlatformAdmin,
    tenantId: string,
    entry: AuditEntry & { entityId: string; reason?: string | undefined },
  ): Promise<void> {
    await this.audit.record(
      tx,
      { tenantId, userId: null, deviceId: null },
      {
        ...entry,
        action: `platform.${entry.action}`,
        after: { ...(entry.after as object | undefined), platformAdmin: admin.email },
      },
    );
    await logAdmin(tx, admin, {
      action: `tenant.${entry.action}`,
      tenantId,
      entityType: entry.entityType,
      entityId: entry.entityId,
      before: entry.before,
      after: entry.after,
      ...(entry.reason ? { reason: entry.reason } : {}),
    });
  }

  /** An email to the owners, sent by the worker and tried again until it goes. */
  private async write(
    tx: TenantTx,
    tenantId: string,
    message: { subject: string; text: string },
  ): Promise<void> {
    await tx
      .insert(billingNotices)
      .values({ tenantId, kind: 'platform', noticeKey: `platform:${randomUUID()}`, message });
  }
}

const invalid = (message: string) => new BadRequestException({ code: 'INVALID_OVERRIDE', message });
