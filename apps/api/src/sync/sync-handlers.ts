import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@dip-ledger/db';
import type { FeatureKey, Permission, RoleAssignment } from '@dip-ledger/domain';
import type { SyncUploadEntry } from '@dip-ledger/contracts';

/** Who an upload is applied for: the staff member signed in on the device, at the device's station. */
export interface SyncContext {
  tenantId: string;
  deviceId: string;
  stationId: string;
  userId: string;
  assignments: RoleAssignment[];
}

/**
 * Applies one uploaded change through the module's domain service, the same code path as the web
 * (docs/ARCHITECTURE.md offline rule 3). Each module registers one handler per synced table.
 */
export interface SyncHandler {
  /** ROLE-02: checked at the device's station before apply runs. */
  permission: Permission;
  /** BIL-08: when the plan lacks it, the change is held and flagged, never dropped (BR-SUB-09). */
  entitlement?: FeatureKey;
  apply(tx: TenantTx, entry: SyncUploadEntry, context: SyncContext): Promise<void>;
}

/** A validation or business-rule refusal: the device keeps the record in "needs attention" (DEV-09). */
export class SyncRejection extends Error {
  constructor(
    readonly code: string,
    readonly reason: string,
  ) {
    super(reason);
  }
}

/** The synced tables and their handlers. Modules register theirs when they start. */
@Injectable()
export class SyncHandlerRegistry {
  private readonly handlers = new Map<string, SyncHandler>();

  register(table: string, handler: SyncHandler): void {
    if (this.handlers.has(table))
      throw new Error(`A sync handler for ${table} is already registered`);
    this.handlers.set(table, handler);
  }

  get(table: string): SyncHandler | undefined {
    return this.handlers.get(table);
  }
}
