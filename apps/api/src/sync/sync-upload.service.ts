import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import {
  and,
  devices,
  eq,
  sql,
  syncUploads,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  appVersionSupported,
  effectiveGrant,
  isUuidV7,
  type FeatureKey,
  type RoleAssignment,
} from '@dip-ledger/domain';
import {
  CREATOR_CHANGED,
  DEVICE_REVOKED,
  FEATURE_NOT_IN_PLAN,
  FROM_REVOKED_DEVICE,
  INVALID_RECORD_ID,
  SUBSCRIPTION_READ_ONLY,
  type SyncUploadEntry,
  type SyncUploadInput,
  type SyncUploadResponse,
  type SyncUploadResult,
} from '@dip-ledger/contracts';
import type { RevokedDevice, TenantAuth } from '../common/http.js';
import { Turns } from '../common/turns.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { deviceRevoked } from '../device/device.service.js';
import { EntitlementService } from '../auth/entitlement.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import { hasUsedDevice, lastSignInBefore, rolesAt } from '../staff/staff-access.js';
import { READ_ONLY_SYNC_TABLES } from '../billing/read-only-access.js';
import { READ_ONLY_KEY } from './sync-token.service.js';
import { recordTimeFlag } from './record-time.js';
import { openWorkOf } from './open-work.js';
import { appUpdateRequired, minimumAppVersionNow } from './app-version.js';
import {
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
  type SyncFlag,
  type SyncHandler,
} from './sync-handlers.js';

export type Outcome = Omit<SyncUploadResult, 'opId'>;

/** The live device an upload comes from, and who is signed in on it now: nobody, for an upload with only the credential. */
interface Uploader {
  tenantId: string;
  deviceId: string;
  stationId: string;
  userId: string | null;
  /** The signed-in session's roles; null when nobody is signed in. */
  assignments: RoleAssignment[] | null;
}

/**
 * Who sends a live device's upload: a signed-in session on it, or (DEV-06, ADR 0010) the device
 * itself with only its credential, when userId and assignments are null.
 */
export interface UploadSender {
  tenantId: string;
  deviceId: string | null;
  userId: string | null;
  assignments: RoleAssignment[] | null;
}

/** Where an upload came from; nobody is signed in on a removed device. */
type Origin = Pick<Uploader, 'tenantId' | 'deviceId' | 'stationId'> & { userId: string | null };

interface Creator {
  userId: string;
  then: RoleAssignment[];
  /** All they held until then. */
  before: RoleAssignment[];
  /** ROLE-05: the right was gone when they made it, and this device did not know yet. */
  unaware?: true;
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
  /**
   * NFR-02, ADR 0028: when the phones of many stations come back together, the changes of a few are applied at a time.
   * The others wait without a database connection, so the web keeps its own, and every phone gets on in turn.
   */
  private readonly turns = new Turns(3);

  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly registry: SyncHandlerRegistry,
    private readonly entitlements: EntitlementService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * DEV-12: `appVersion` is what the app sent. A build older than the minimum is refused as a whole,
   * before anything is journaled, so its changes stay queued on the device until it is updated.
   */
  async fromDevice(
    auth: TenantAuth | UploadSender,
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
    const told = new Set<string>();
    for (const entry of input.entries) {
      // One transaction per change: a committed change stays committed if a later one fails, and
      // the device's retry sees it as a duplicate.
      const outcome = await this.inTurn(scope, async (tx) => {
        const uploadId = await this.claim(tx, uploader, entry, false);
        // DEV-06 (ADR 0010): a device with nobody signed in cannot ask what became of a change
        // whose answer it lost, so the answer to its write says it: the first outcome.
        if (!uploadId) {
          return uploader.userId === null
            ? this.firstOutcome(tx, deviceId, entry.opId)
            : ({ status: 'duplicate' } as const);
        }
        const result = await this.apply(tx, uploader, entry, features);
        if (result.status === 'held') await this.askToDecide(tx, uploader, entry, uploadId, told);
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
    this.notifications.announce(auth.tenantId);
    return { results, deviceRevoked: false };
  }

  private inTurn<T>(
    scope: { tenantId: string; userId: string | null },
    work: (tx: TenantTx) => Promise<T>,
  ): Promise<T> {
    return this.turns.take(() => this.db.withTenant(scope, work));
  }

  /**
   * DEV-06 / DEV-09 (ADR 0010): what this device's change with this opId came to, as its journal row
   * says now: refused, held, or applied (a held change a manager approved since). "duplicate" when
   * this device never sent that opId: the record was created by another change (DEV-05).
   */
  private async firstOutcome(tx: TenantTx, deviceId: string, opId: string): Promise<Outcome> {
    const [row] = await tx
      .select({ status: syncUploads.status, code: syncUploads.code, reason: syncUploads.reason })
      .from(syncUploads)
      .where(and(eq(syncUploads.deviceId, deviceId), eq(syncUploads.opId, opId)));
    if (!row) return { status: 'duplicate' };
    return {
      status: row.status as Outcome['status'],
      ...(row.code ? { code: row.code } : {}),
      ...(row.reason ? { reason: row.reason } : {}),
    };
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
    const told = new Set<string>();
    for (const entry of input.entries) {
      const outcome = await this.inTurn({ tenantId: device.tenantId, userId: null }, async (tx) => {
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
        const uploadId = await this.claim(tx, context, entry, true, result);
        if (!uploadId) return { status: 'duplicate' } as const;
        if (madeBefore) await this.askToDecide(tx, device, entry, uploadId, told);
        return result;
      });
      results.push({ opId: entry.opId, ...outcome });
    }
    this.notifications.announce(device.tenantId);
    return { results, deviceRevoked: true };
  }

  /**
   * DEV-09: applies a held change after a manager approved it, as its creator and with every check an
   * upload gets except that the creator may have left or changed role since. A refusal means nothing
   * was written.
   */
  async applyApproved(
    tx: TenantTx,
    origin: Origin,
    entry: SyncUploadEntry,
    receivedAt: Date,
  ): Promise<Outcome> {
    const checked = await this.check(tx, origin, entry, null);
    if ('refusal' in checked) return checked.refusal;
    const { entitlements } = await this.entitlements.load(tx);
    return this.run(tx, origin, entry, entitlements.features, checked, receivedAt);
  }

  private async apply(
    tx: TenantTx,
    uploader: Uploader,
    entry: SyncUploadEntry,
    features: Record<string, boolean>,
  ): Promise<Outcome> {
    const checked = await this.check(tx, uploader, entry, uploader.assignments);
    if ('refusal' in checked) return checked.refusal;
    if (!allowed(checked.creator.now, checked.handler, uploader.stationId)) {
      // DEV-09: a manager approves or refuses it (SyncAttentionService).
      return {
        status: 'held',
        code: CREATOR_CHANGED,
        reason: checked.creator.unaware
          ? 'The person who made this was deactivated or lost the role before, and this device did not know yet. Kept for a manager to approve.'
          : 'The person who made this has since been deactivated or lost the role. Kept for a manager to approve.',
      };
    }
    return this.run(tx, uploader, entry, features, checked, new Date());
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
    // ROLE-02, DEV-09: the permission this entry needs, the same for the roles then and now.
    const needs = handler.permissionOf
      ? { ...handler, permission: await handler.permissionOf(tx, entry) }
      : handler;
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
    if (!allowed(creator.then, needs, uploader.stationId)) {
      // ROLE-05: taken away before it was made, and the device could not know: kept for a manager, never refused. Once a
      // manager approves it (no session), what counts is that the creator ever had the right.
      const known = sessionRoles
        ? await this.rolesDeviceKnew(tx, uploader.deviceId, creator.userId, madeAt)
        : creator.before;
      if (allowed(known, needs, uploader.stationId))
        return { handler: needs, creator: { ...creator, then: known, unaware: true } };
      // ROLE-05: their own shift or till, opened while they had the right, can still be closed; a manager looks at it.
      const own = await openWorkOf(tx, entry);
      if (own?.finishes && own.ownerId === creator.userId) {
        const held = (await rolesAt(tx, creator.userId, own.openedAt))?.then ?? [];
        if (allowed(held, needs, uploader.stationId))
          return { handler: needs, creator: { ...creator, then: held } };
      }
      return refuse(
        'PERMISSION_DENIED',
        needs.permission ? `Missing permission ${needs.permission}` : 'No role at this station',
      );
    }
    return { handler: needs, creator };
  }

  /** Writes a change through its module's handler, or refuses it, leaving nothing written. */
  private async run(
    tx: TenantTx,
    uploader: Origin,
    entry: SyncUploadEntry,
    features: Record<string, boolean>,
    { handler, creator }: { handler: SyncHandler; creator: Creator },
    receivedAt: Date,
  ): Promise<Outcome> {
    let flag: SyncFlag | null = null;
    const needed: readonly FeatureKey[] =
      handler.entitlement === undefined
        ? []
        : typeof handler.entitlement === 'string'
          ? [handler.entitlement]
          : handler.entitlement;
    if (needed.length > 0 && !needed.some((feature) => features[feature])) {
      // BR-SUB-09 / BIL-08 (CTO decision, 18 Dec 2026): made before the device was shown the
      // feature's removal, it is applied and flagged; made after, it is refused. With a list, the device
      // was shown the removal once it was shown the last of them gone.
      const named = needed.join(' or ');
      const shown = await Promise.all(
        needed.map((feature) => this.removalShownAt(tx, uploader.deviceId, feature)),
      );
      const shownAt = shown.some((at) => at === null)
        ? null
        : new Date(Math.max(...shown.map((at) => at!.getTime())));
      const knew = shownAt !== null && new Date(entry.createdAt) >= shownAt;
      // BIL-08: an open shift or till runs on and closes, as it does while the business is read-only (BR-SUB-03).
      const work = knew ? await openWorkOf(tx, entry) : null;
      if (knew && !(work && work.openedAt < shownAt)) {
        return {
          status: 'rejected',
          code: FEATURE_NOT_IN_PLAN,
          reason: `Your plan no longer includes ${named}; this device knew when this was made`,
        };
      }
      flag = {
        code: FEATURE_NOT_IN_PLAN,
        reason: knew
          ? `Your plan no longer includes ${named}; of a shift or till that was open already`
          : `Your plan no longer includes ${named}; made before this device knew`,
      };
    }
    const { readOnly } = await this.entitlements.load(tx);
    if (readOnly && READ_ONLY_SYNC_TABLES[entry.table] !== 'allowed') {
      // BR-SUB-03, BR-SUB-09: made before the device knew, it is applied and flagged; after, refused.
      const knownAt = await this.readOnlyShownAt(tx, uploader.deviceId);
      if (knownAt && new Date(entry.createdAt) >= knownAt) {
        return {
          status: 'rejected',
          code: SUBSCRIPTION_READ_ONLY,
          reason:
            'The subscription has ended, so nothing new can be started; this device knew when this was made',
        };
      }
      flag ??= {
        code: SUBSCRIPTION_READ_ONLY,
        reason: 'The subscription had ended; started before this device knew',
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
      const noted = await tx.transaction(async (savepoint) => {
        const own = await handler.apply(savepoint, entry, context);
        return recordTimeFlag(savepoint, entry, context, receivedAt, flag ?? (own || undefined));
      });
      return noted
        ? { status: 'applied', code: noted.code, reason: noted.reason }
        : { status: 'applied' };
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
    // Nobody signed in (DEV-06, ADR 0010): every creator must have used this device.
    const self = uploader.userId !== null && userId === uploader.userId;
    if (!self && !(await hasUsedDevice(tx, userId, uploader.deviceId))) return null;
    const roles = await rolesAt(tx, userId, madeAt);
    if (!roles) return self ? null : { userId, then: [], before: [], now: [] };
    // The uploader's roles now are the ones their session was signed in with.
    const now = self && sessionRoles ? sessionRoles : roles.now;
    return { userId, then: roles.then, before: roles.before, now };
  }

  /**
   * ROLE-05: the roles this device knew somebody to have when they made a record: from their last sign-in on it, or from
   * the last list of its people it says it has kept (POST /sync/token). Kept since then, that says nothing of before.
   */
  private async rolesDeviceKnew(
    tx: TenantTx,
    deviceId: string,
    userId: string,
    madeAt: Date,
  ): Promise<RoleAssignment[]> {
    const [device] = await tx
      .select({ at: devices.peopleKnownAt })
      .from(devices)
      .where(eq(devices.id, deviceId));
    const signedIn = await lastSignInBefore(tx, userId, deviceId, madeAt);
    const listed = device?.at && device.at <= madeAt ? device.at : null;
    const knownAt = listed && (!signedIn || listed > signedIn) ? listed : signedIn;
    return knownAt ? ((await rolesAt(tx, userId, knownAt))?.then ?? []) : [];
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

  /** BR-SUB-03: since when this device has known, without a break, that the business is read-only. */
  private async readOnlyShownAt(tx: TenantTx, deviceId: string): Promise<Date | null> {
    const { rows } = await tx.execute<{ shown_at: string | Date | null }>(sql`
      SELECT min(synced_at) AS shown_at FROM device_entitlement_syncs
       WHERE device_id = ${deviceId} AND features ? ${READ_ONLY_KEY}
         AND synced_at > coalesce(
           (SELECT max(synced_at) FROM device_entitlement_syncs
             WHERE device_id = ${deviceId} AND NOT features ? ${READ_ONLY_KEY}),
           '-infinity'::timestamptz)`);
    const shownAt = rows[0]?.shown_at;
    return shownAt ? new Date(shownAt) : null;
  }

  /**
   * DEV-09, NOT-02: asks those who may decide on a held change, never the person who made it unless
   * nobody else may. One upload asks once per creator, however many of their records it holds.
   */
  private async askToDecide(
    tx: TenantTx,
    { tenantId, stationId }: Pick<Origin, 'tenantId' | 'stationId'>,
    { createdBy }: SyncUploadEntry,
    uploadId: string,
    told: Set<string>,
  ): Promise<void> {
    if (told.has(createdBy)) return;
    told.add(createdBy);
    const holders = await this.notifications.holders(tx, 'sync.attention.decide', stationId);
    const others = holders.filter((userId) => userId !== createdBy);
    const person = (await namesOf(tx, [createdBy]))(createdBy);
    await this.notifications.raise(tx, {
      tenantId,
      stationId,
      type: 'approval_requested',
      entityType: 'sync_upload',
      entityId: uploadId,
      dedupeKey: `held:${uploadId}`,
      params: { record: 'held', ...(person ? { person } : {}) },
      to: others.length > 0 ? others : holders,
    });
  }

  /**
   * DEV-05: journals the change and returns its journal id, or null when this device already uploaded this opId, or
   * when this record was already created (a PUT of its id applied or held: sync_uploads_record_put_key).
   * The unique keys make a concurrent re-upload wait for the first and then see it.
   */
  private async claim(
    tx: TenantTx,
    context: { tenantId: string; deviceId: string; userId: string | null },
    entry: SyncUploadEntry,
    fromRevokedDevice: boolean,
    outcome: Outcome = { status: 'applied' },
  ): Promise<string | null> {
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
    return inserted[0]?.id ?? null;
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

function allowed(roles: RoleAssignment[], { permission }: SyncHandler, stationId: string): boolean {
  if (permission) return effectiveGrant(roles, permission, stationId) !== null;
  return roles.some((role) => role.stationId === null || role.stationId === stationId);
}
