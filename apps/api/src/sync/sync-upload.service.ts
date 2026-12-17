import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { and, devices, eq, syncUploads, type TenantDatabase, type TenantTx } from '@dip-ledger/db';
import { effectiveGrant } from '@dip-ledger/domain';
import {
  DEVICE_REVOKED,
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

/**
 * DEV-02 / DEV-05 / DEV-09: POST /sync/upload. Every change is journaled in sync_uploads, once per
 * device and opId, so a re-upload is a no-op. A live device's changes go through the table's
 * registered handler, inside a savepoint, as the signed-in staff member at the device's station.
 * A removed device's changes are never applied: those made before removal are kept, flagged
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
    const context: SyncContext = {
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
        if (!(await this.claim(tx, context, entry, false))) return { status: 'duplicate' } as const;
        const result = await this.apply(tx, context, entry, features);
        if (result.status !== 'applied') await this.settle(tx, context, entry, result);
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
          // TODO(PRD-GAP): DEV-02 says records made before removal are "accepted and flagged", but
          // not whose permission they are applied under (the device has no session left) or who
          // approves them. Meanwhile they are kept, flagged and not applied, for a manager to review.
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
    context: SyncContext,
    entry: SyncUploadEntry,
    features: Record<string, boolean>,
  ): Promise<Outcome> {
    const handler = this.registry.get(entry.table);
    if (!handler) {
      return { status: 'rejected', code: 'UNKNOWN_TABLE', reason: `${entry.table} is not synced` };
    }
    if (!effectiveGrant(context.assignments, handler.permission, context.stationId)) {
      return {
        status: 'rejected',
        code: 'PERMISSION_DENIED',
        reason: `Missing permission ${handler.permission}`,
      };
    }
    if (handler.entitlement && !features[handler.entitlement]) {
      // BR-SUB-09: accepted and flagged, never dropped.
      // TODO(PRD-GAP): BR-SUB-09 says "accepted": should a change for a feature the plan no longer
      // has be applied, or kept for review? Meanwhile it is kept, flagged and not applied.
      return {
        status: 'held',
        code: 'FEATURE_NOT_IN_PLAN',
        reason: `Your plan no longer includes ${handler.entitlement}`,
      };
    }
    try {
      // A savepoint: a refused change leaves nothing behind but its journal row.
      await tx.transaction((savepoint) => handler.apply(savepoint, entry, context));
      return { status: 'applied' };
    } catch (error) {
      if (error instanceof SyncRejection) {
        return { status: 'rejected', code: error.code, reason: error.reason };
      }
      throw error;
    }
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
        status: outcome.status,
        code: outcome.code ?? null,
        reason: outcome.reason ?? null,
        fromRevokedDevice,
      })
      .onConflictDoNothing()
      .returning({ id: syncUploads.id });
    return inserted.length > 0;
  }

  /** Records a refusal or a hold on the change's journal row, in the same transaction. */
  private async settle(
    tx: TenantTx,
    context: SyncContext,
    entry: SyncUploadEntry,
    outcome: Outcome,
  ): Promise<void> {
    await tx
      .update(syncUploads)
      .set({ status: outcome.status, code: outcome.code ?? null, reason: outcome.reason ?? null })
      .where(
        and(
          eq(syncUploads.tenantId, context.tenantId),
          eq(syncUploads.deviceId, context.deviceId),
          eq(syncUploads.opId, entry.opId),
        ),
      );
  }
}
