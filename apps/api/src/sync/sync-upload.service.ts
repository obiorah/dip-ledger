import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import {
  and,
  auditLog,
  devices,
  eq,
  isNull,
  memberships,
  roleAssignments,
  sql,
  syncUploads,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  effectiveGrant,
  ROLE_KEYS,
  type FeatureKey,
  type RoleAssignment,
} from '@dip-ledger/domain';
import {
  DEVICE_REVOKED,
  FEATURE_NOT_IN_PLAN,
  type SyncUploadEntry,
  type SyncUploadInput,
  type SyncUploadResponse,
  type SyncUploadResult,
} from '@dip-ledger/contracts';
import type { RevokedDevice, TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { deviceRevoked } from '../device/device.service.js';
import { EntitlementService } from '../auth/entitlement.service.js';
import { SyncHandlerRegistry, SyncRejection, type SyncContext } from './sync-handlers.js';

type Outcome = Omit<SyncUploadResult, 'opId'>;

/** The live device an upload comes from, and who is signed in on it now. */
interface Uploader {
  tenantId: string;
  deviceId: string;
  stationId: string;
  userId: string;
  assignments: RoleAssignment[];
}

/**
 * DEV-02 / DEV-03 / DEV-05 / DEV-09: POST /sync/upload. Every change is journaled in sync_uploads,
 * once per device and opId, so a re-upload is a no-op. A live device's changes go through the
 * table's registered handler, inside a savepoint, as the staff member who made them at the device's
 * station. A removed device's changes are never applied: those made before removal are kept, flagged
 * "from revoked device", for a manager; later ones are refused.
 */
@Injectable()
export class SyncUploadService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly registry: SyncHandlerRegistry,
    private readonly entitlements: EntitlementService,
  ) {}

  async fromDevice(auth: TenantAuth, input: SyncUploadInput): Promise<SyncUploadResponse> {
    const deviceId = auth.deviceId;
    if (!deviceId) {
      throw new ForbiddenException({
        code: 'DEVICE_ONLY',
        message: 'Only a registered station device can upload',
      });
    }
    const scope = { tenantId: auth.tenantId, userId: auth.userId };
    const { stationId, features } = await this.db.withTenant(scope, async (tx) => {
      const [device] = await tx
        .select({ stationId: devices.stationId, revokedAt: devices.revokedAt })
        .from(devices)
        .where(eq(devices.id, deviceId));
      if (!device || device.revokedAt) throw deviceRevoked();
      const current = await this.entitlements.load(tx);
      return { stationId: device.stationId, features: current.entitlements.features };
    });
    const uploader: Uploader = {
      tenantId: auth.tenantId,
      deviceId,
      stationId,
      userId: auth.userId,
      assignments: auth.assignments,
    };

    const results: SyncUploadResult[] = [];
    for (const entry of input.entries) {
      // One transaction per change: a committed change stays committed if a later one fails, and
      // the device's retry sees it as a duplicate.
      const outcome = await this.db.withTenant(scope, async (tx) => {
        if (!(await this.claim(tx, uploader, entry, false)))
          return { status: 'duplicate' } as const;
        const result = await this.apply(tx, uploader, entry, features);
        if (result.status !== 'applied' || result.code)
          await this.settle(tx, uploader, entry, result);
        return result;
      });
      results.push({ opId: entry.opId, ...outcome });
    }
    return { results, deviceRevoked: false };
  }

  /** DEV-02: a removed device's last upload, before it wipes itself. */
  async fromRevokedDevice(
    device: RevokedDevice,
    input: SyncUploadInput,
  ): Promise<SyncUploadResponse> {
    const context = { tenantId: device.tenantId, deviceId: device.deviceId, userId: null };
    const results: SyncUploadResult[] = [];
    for (const entry of input.entries) {
      const outcome = await this.db.withTenant(
        { tenantId: device.tenantId, userId: null },
        async (tx) => {
          const madeBefore = new Date(entry.createdAt) <= device.revokedAt;
          // Decision (CTO, 18 Dec 2026; DEV-02): a removed device's records made before removal are
          // accepted and kept, flagged "from revoked device" and held for a manager to approve. They
          // are never applied here: the device has no session left to apply them under. Records made
          // after removal are refused.
          const result: Outcome = madeBefore
            ? {
                status: 'held',
                code: 'FROM_REVOKED_DEVICE',
                reason: 'Made on this device before it was removed. Kept for a manager to review.',
              }
            : {
                status: 'rejected',
                code: DEVICE_REVOKED,
                reason: 'Made after this device was removed',
              };
          if (!(await this.claim(tx, context, entry, true, result)))
            return { status: 'duplicate' } as const;
          return result;
        },
      );
      results.push({ opId: entry.opId, ...outcome });
    }
    return { results, deviceRevoked: true };
  }

  private async apply(
    tx: TenantTx,
    uploader: Uploader,
    entry: SyncUploadEntry,
    features: Record<string, boolean>,
  ): Promise<Outcome> {
    const handler = this.registry.get(entry.table);
    if (!handler) {
      return { status: 'rejected', code: 'UNKNOWN_TABLE', reason: `${entry.table} is not synced` };
    }
    const creator = await this.creator(tx, uploader, entry.createdBy);
    if (!creator) {
      return {
        status: 'rejected',
        code: 'UNKNOWN_CREATOR',
        reason: 'The person who made this record has never signed in on this device',
      };
    }
    // DEV-03: the actor is the creator, so the permission is theirs, at the device's station.
    // TODO(PRD-GAP): DEV-03: should a queued record be checked against the creator's roles when it
    // was made, or now? Meanwhile it is checked now: a creator deactivated or demoted since is
    // refused, and the record stays in the device's "needs attention" list for a manager.
    if (!effectiveGrant(creator.assignments, handler.permission, uploader.stationId)) {
      return {
        status: 'rejected',
        code: 'PERMISSION_DENIED',
        reason: `Missing permission ${handler.permission}`,
      };
    }
    let flag: Outcome | null = null;
    if (handler.entitlement && !features[handler.entitlement]) {
      // BR-SUB-09 / BIL-08 (CTO decision, 18 Dec 2026): made before the device was shown the
      // feature's removal, it is applied and flagged; made after, it is refused.
      const shownAt = await this.removalShownAt(tx, uploader.deviceId, handler.entitlement);
      if (shownAt && new Date(entry.createdAt) >= shownAt) {
        return {
          status: 'rejected',
          code: FEATURE_NOT_IN_PLAN,
          reason: `Your plan no longer includes ${handler.entitlement}; this device knew when this was made`,
        };
      }
      flag = {
        status: 'applied',
        code: FEATURE_NOT_IN_PLAN,
        reason: `Your plan no longer includes ${handler.entitlement}; made before this device knew`,
      };
    }
    const context: SyncContext = {
      tenantId: uploader.tenantId,
      deviceId: uploader.deviceId,
      stationId: uploader.stationId,
      userId: creator.userId,
      assignments: creator.assignments,
      uploadedBy: uploader.userId,
      deviceAt: new Date(entry.createdAt),
    };
    try {
      // A savepoint: a refused change leaves nothing behind but its journal row.
      await tx.transaction((savepoint) => handler.apply(savepoint, entry, context));
      return flag ?? { status: 'applied' };
    } catch (error) {
      if (error instanceof SyncRejection) {
        return { status: 'rejected', code: error.code, reason: error.reason };
      }
      throw error;
    }
  }

  /**
   * DEV-03: the staff member who made the record, with their current roles; null unless they are a
   * member of this tenant who has acted on this device (their device sign-in or invitation is in the
   * audit log), so a device cannot name anyone else as the creator.
   */
  private async creator(
    tx: TenantTx,
    uploader: Uploader,
    userId: string,
  ): Promise<{ userId: string; assignments: RoleAssignment[] } | null> {
    if (userId === uploader.userId) return { userId, assignments: uploader.assignments };
    const [seen] = await tx
      .select({ seq: auditLog.seq })
      .from(auditLog)
      .where(and(eq(auditLog.userId, userId), eq(auditLog.deviceId, uploader.deviceId)))
      .limit(1);
    if (!seen) return null;
    const [membership] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.userId, userId), isNull(memberships.deactivatedAt)));
    if (!membership) return { userId, assignments: [] };
    const rows = await tx
      .select({ role: roleAssignments.role, stationId: roleAssignments.stationId })
      .from(roleAssignments)
      .where(
        and(eq(roleAssignments.membershipId, membership.id), isNull(roleAssignments.revokedAt)),
      );
    const assignments = rows
      .filter((row): row is RoleAssignment => (ROLE_KEYS as readonly string[]).includes(row.role))
      .map((row) => ({ role: row.role, stationId: row.stationId }));
    return { userId, assignments };
  }

  /**
   * BR-SUB-09: when this device was first handed entitlements without the feature, after it last
   * had it; null if it has never been shown the removal.
   */
  private async removalShownAt(
    tx: TenantTx,
    deviceId: string,
    feature: FeatureKey,
  ): Promise<Date | null> {
    const { rows } = await tx.execute<{ shown_at: string | Date | null }>(sql`
      SELECT min(synced_at) AS shown_at FROM device_entitlement_syncs
       WHERE device_id = ${deviceId}
         AND coalesce((features ->> ${feature})::boolean, false) = false
         AND synced_at > coalesce(
           (SELECT max(synced_at) FROM device_entitlement_syncs
             WHERE device_id = ${deviceId} AND (features ->> ${feature})::boolean),
           '-infinity'::timestamptz)`);
    const shownAt = rows[0]?.shown_at;
    return shownAt ? new Date(shownAt) : null;
  }

  /**
   * DEV-05: journals the change, or returns false when this device already uploaded this opId. The
   * unique key makes a concurrent re-upload wait for the first and then see it.
   */
  private async claim(
    tx: TenantTx,
    context: { tenantId: string; deviceId: string; userId: string | null },
    entry: SyncUploadEntry,
    fromRevokedDevice: boolean,
    outcome: Outcome = { status: 'applied' },
  ): Promise<boolean> {
    const inserted = await tx
      .insert(syncUploads)
      .values({
        tenantId: context.tenantId,
        deviceId: context.deviceId,
        opId: entry.opId,
        op: entry.op,
        tableName: entry.table,
        recordId: entry.id,
        payload: entry.data,
        clientCreatedAt: new Date(entry.createdAt),
        userId: context.userId,
        createdBy: entry.createdBy,
        status: outcome.status,
        code: outcome.code ?? null,
        reason: outcome.reason ?? null,
        fromRevokedDevice,
      })
      .onConflictDoNothing()
      .returning({ id: syncUploads.id });
    return inserted.length > 0;
  }

  /** Records a refusal, a hold or a flag on the change's journal row, in the same transaction. */
  private async settle(
    tx: TenantTx,
    uploader: Uploader,
    entry: SyncUploadEntry,
    outcome: Outcome,
  ): Promise<void> {
    await tx
      .update(syncUploads)
      .set({ status: outcome.status, code: outcome.code ?? null, reason: outcome.reason ?? null })
      .where(
        and(
          eq(syncUploads.tenantId, uploader.tenantId),
          eq(syncUploads.deviceId, uploader.deviceId),
          eq(syncUploads.opId, entry.opId),
        ),
      );
  }
}
