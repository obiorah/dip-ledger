import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@dip-ledger/db';
import type { FeatureKey, Permission, RoleAssignment } from '@dip-ledger/domain';
import type { SyncUploadEntry } from '@dip-ledger/contracts';
import type { AuditActor } from '../audit/audit.service.js';

/**
 * Who an upload is applied for, at the device's station. DEV-03 (CTO decision, 18 Dec 2026): the
 * actor is the staff member who made the record on the device (`userId`, with their roles in
 * `assignments`); the staff member signed in at upload (`uploadedBy`) and the device are recorded
 * beside them. Handlers write their audit entries with `auditActorFor(context)`.
 */
export interface SyncContext {
  tenantId: string;
  deviceId: string;
  stationId: string;
  /** The creator: signed in on this device when the record was made. */
  userId: string;
  /** The creator's role assignments, which the handler's permission is checked against. */
  assignments: RoleAssignment[];
  /**
   * Signed in when the record was uploaded; the same person when uploaded straight away;
   * null from a removed device, which uploads without a session (DEV-02).
   */
  uploadedBy: string | null;
  /** Device time the record was made (entry.createdAt). */
  deviceAt: Date;
}

/** The audit actor for a change applied from an upload: creator, uploader and device (DEV-03). */
export function auditActorFor(context: SyncContext): AuditActor {
  return {
    tenantId: context.tenantId,
    userId: context.userId,
    deviceId: context.deviceId,
    uploadedBy: context.uploadedBy,
  };
}

/**
 * Applies one uploaded change through the module's domain service, the same code path as the web
 * (docs/ARCHITECTURE.md offline rule 3). Each module registers one handler per synced table.
 */
export interface SyncHandler {
  /**
   * ROLE-02: checked at the device's station before apply runs. Null for a person's own records that need
   * no permission: any role at the station will do.
   */
  permission: Permission | null;
  /**
   * ROLE-02, DEV-09: when the permission depends on the entry, such as a till of a shift (POS-12), which one
   * this entry needs, in place of `permission`. The creator's roles then and now are both checked against it.
   */
  permissionOf?(tx: TenantTx, entry: SyncUploadEntry): Promise<Permission | null>;
  /**
   * BIL-08: when the plan lacks it, a change made before the device was shown the removal is applied
   * and flagged FEATURE_NOT_IN_PLAN; a later one is refused (BR-SUB-09, CTO decision 18 Dec 2026). A list
   * needs any one of its features (EXP1-01: forecourt.shifts or mart.pos).
   */
  entitlement?: FeatureKey | readonly FeatureKey[];
  /** Returns a flag when the change is applied but a manager should know of it, such as SHF-03's. */
  apply(tx: TenantTx, entry: SyncUploadEntry, context: SyncContext): Promise<void | SyncFlag>;
}

/**
 * A change applied with a note for the station's managers: it is kept on its journal row and listed in the
 * back office's "Needs attention" (SHF-03, ADR 0007 item 4).
 */
export interface SyncFlag {
  code: string;
  reason: string;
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

  tables(): string[] {
    return [...this.handlers.keys()];
  }

  get(table: string): SyncHandler | undefined {
    return this.handlers.get(table);
  }
}
