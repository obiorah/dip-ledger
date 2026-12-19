import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import {
  and,
  auditLog,
  devices,
  eq,
  memberships,
  roleAssignments,
  sql,
  syncUploads,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  appVersionSupported,
  effectiveGrant,
  isUuidV7,
  ROLE_KEYS,
  type FeatureKey,
  type RoleAssignment,
} from '@dip-ledger/domain';
import {
  CREATOR_CHANGED,
  DEVICE_REVOKED,
  FEATURE_NOT_IN_PLAN,
  FROM_REVOKED_DEVICE,
  INVALID_RECORD_ID,
  type SyncUploadEntry,
  type SyncUploadInput,
  type SyncUploadResponse,
  type SyncUploadResult,
} from '@dip-ledger/contracts';
import type { RevokedDevice, TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { deviceRevoked } from '../device/device.service.js';
import { EntitlementService } from '../auth/entitlement.service.js';
import { appUpdateRequired, minimumAppVersionNow } from './app-version.js';
import {
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
  type SyncHandler,
} from './sync-handlers.js';

export type Outcome = Omit<SyncUploadResult, 'opId'>;

/** The live device an upload comes from, and who is signed in on it now. */
interface Uploader {
  tenantId: string;
  deviceId: string;
  stationId: string;
  userId: string;
  assignments: RoleAssignment[];
}

/** Where an upload came from; nobody is signed in on a removed device. */
type Origin = Pick<Uploader, 'tenantId' | 'deviceId' | 'stationId'> & { userId: string | null };

interface Creator {
  userId: string;
  then: RoleAssignment[];
  now: RoleAssignment[];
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

  /**
   * DEV-12: `appVersion` is what the app sent. A build older than the minimum is refused as a whole,
   * before anything is journaled, so its changes stay queued on the device until it is updated.
   */
  async fromDevice(
    auth: TenantAuth,
    input: SyncUploadInput,
    appVersion: string | null,
  ): Promise<SyncUploadResponse> {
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
      const minimum = await minimumAppVersionNow(tx);
      if (minimum !== null && !appVersionSupported(appVersion, minimum))
        throw appUpdateRequired(minimum);
      // DEV-S3: an upload is a sync too.
      await tx.update(devices).set({ lastSyncedAt: new Date() }).where(eq(devices.id, deviceId));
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
    // DEV-10: recorded once the changes are handled, as it counts what is left after them.
    const { status } = input;
    if (status) {
      await this.db.withTenant(scope, (tx) =>
        tx.update(devices).set(status).where(eq(devices.id, deviceId)),
      );
    }
    return { results, deviceRevoked: false };
  }

  /**
   * DEV-02: a removed device's last upload, before it wipes itself. DEV-12: any app version may send
   * it, as what is refused here would be wiped; nothing in it is applied, only held for a manager.
   */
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
                code: FROM_REVOKED_DEVICE,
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

  /**
   * DEV-09: applies a held change after a manager approved it, as its creator and with every check an
   * upload gets except that the creator may have left or changed role since. A refusal means nothing
   * was written.
   */
  async applyApproved(tx: TenantTx, origin: Origin, entry: SyncUploadEntry): Promise<Outcome> {
    const checked = await this.check(tx, origin, entry, null);
    if ('refusal' in checked) return checked.refusal;
    const { entitlements } = await this.entitlements.load(tx);
    return this.run(tx, origin, entry, entitlements.features, checked);
  }

  private async apply(
    tx: TenantTx,
    uploader: Uploader,
    entry: SyncUploadEntry,
    features: Record<string, boolean>,
  ): Promise<Outcome> {
    const checked = await this.check(tx, uploader, entry, uploader.assignments);
    if ('refusal' in checked) return checked.refusal;
    if (!effectiveGrant(checked.creator.now, checked.handler.permission, uploader.stationId)) {
      // DEV-09: a manager approves or refuses it (SyncAttentionService).
      return {
        status: 'held',
        code: CREATOR_CHANGED,
        reason:
          'The person who made this has since been deactivated or lost the role. Kept for a manager to approve.',
      };
    }
    return this.run(tx, uploader, entry, features, checked);
  }

  /** DEV-03 / DEV-05: whether the creator was allowed to make this change when they made it. */
  private async check(
    tx: TenantTx,
    uploader: Origin,
    entry: SyncUploadEntry,
    /** The roles the signed-in uploader's session has; null when there is no session. */
    sessionRoles: RoleAssignment[] | null,
  ): Promise<{ refusal: Outcome } | { handler: SyncHandler; creator: Creator }> {
    const refuse = (code: string, reason: string) => ({
      refusal: { status: 'rejected', code, reason } as const,
    });
    // DEV-05: a record made on a device has a UUIDv7 made there; the id is what makes a re-upload
    // of the record a no-op, so a record without one is refused, never given a server id.
    if (entry.op === 'PUT' && !isUuidV7(entry.id)) {
      return refuse(INVALID_RECORD_ID, 'A new record needs a UUIDv7 id made on the device');
    }
    const handler = this.registry.get(entry.table);
    if (!handler) return refuse('UNKNOWN_TABLE', `${entry.table} is not synced`);
    const madeAt = new Date(entry.createdAt);
    const creator = await this.creator(tx, uploader, entry.createdBy, madeAt, sessionRoles);
    if (!creator) {
      return refuse(
        'UNKNOWN_CREATOR',
        'The person who made this record has never signed in on this device',
      );
    }
    // DEV-03: the actor is the creator, so the permission is theirs, at the device's station.
    // Decision (CTO, 18 Dec 2026; DEV-03): a queued record is checked against the roles the creator
    // held when it was made (createdAt, server-corrected per DEV-04). Not allowed then: refused. Allowed
    // then, but the creator has since been deactivated or lost the role: accepted and held for a
    // manager to approve, not applied and not refused.
    if (!effectiveGrant(creator.then, handler.permission, uploader.stationId)) {
      return refuse('PERMISSION_DENIED', `Missing permission ${handler.permission}`);
    }
    return { handler, creator };
  }

  /** Writes a change through its module's handler, or refuses it, leaving nothing written. */
  private async run(
    tx: TenantTx,
    uploader: Origin,
    entry: SyncUploadEntry,
    features: Record<string, boolean>,
    { handler, creator }: { handler: SyncHandler; creator: Creator },
  ): Promise<Outcome> {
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
      assignments: creator.then,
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
   * DEV-03: the staff member who made the record, with the roles they held when they made it and
   * the roles they hold now; null unless they are a member of this tenant who has acted on this
   * device (their device sign-in or invitation is in the audit log), so a device cannot name anyone
   * else as the creator.
   */
  private async creator(
    tx: TenantTx,
    uploader: Origin,
    userId: string,
    madeAt: Date,
    sessionRoles: RoleAssignment[] | null,
  ): Promise<Creator | null> {
    const self = userId === uploader.userId;
    if (!self) {
      const [seen] = await tx
        .select({ seq: auditLog.seq })
        .from(auditLog)
        .where(and(eq(auditLog.userId, userId), eq(auditLog.deviceId, uploader.deviceId)))
        .limit(1);
      if (!seen) return null;
    }
    const [membership] = await tx
      .select({ id: memberships.id, deactivatedAt: memberships.deactivatedAt })
      .from(memberships)
      .where(eq(memberships.userId, userId));
    if (!membership) return self ? null : { userId, then: [], now: [] };
    const rows = await tx
      .select({
        role: roleAssignments.role,
        stationId: roleAssignments.stationId,
        createdAt: roleAssignments.createdAt,
        revokedAt: roleAssignments.revokedAt,
      })
      .from(roleAssignments)
      .where(eq(roleAssignments.membershipId, membership.id));
    const known = rows.filter((row) => (ROLE_KEYS as readonly string[]).includes(row.role));
    const role = (row: (typeof known)[number]): RoleAssignment => ({
      role: row.role as RoleAssignment['role'],
      stationId: row.stationId,
    });
    const activeThen = !membership.deactivatedAt || membership.deactivatedAt > madeAt;
    const then = activeThen
      ? known
          .filter((row) => row.createdAt <= madeAt && (!row.revokedAt || row.revokedAt > madeAt))
          .map(role)
      : [];
    // The uploader's roles now are the ones their session was signed in with.
    const now =
      self && sessionRoles
        ? sessionRoles
        : membership.deactivatedAt
          ? []
          : known.filter((row) => !row.revokedAt).map(role);
    return { userId, then, now };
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
   * DEV-05: journals the change, or returns false when this device already uploaded this opId, or
   * when this record was already created (a PUT of its id applied or held: sync_uploads_record_put_key).
   * The unique keys make a concurrent re-upload wait for the first and then see it.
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
