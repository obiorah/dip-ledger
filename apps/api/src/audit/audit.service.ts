import { Injectable } from '@nestjs/common';
import { auditLog, type TenantTx } from '@dip-ledger/db';

/** Who did it (PLT-11). userId and deviceId are null for the system itself. */
export interface AuditActor {
  tenantId: string;
  userId: string | null;
  deviceId: string | null;
  /**
   * DEV-03: for a record made offline and uploaded later, the staff member signed in at upload.
   * userId stays whoever made it.
   */
  uploadedBy?: string | null;
}

export interface AuditEntry {
  /** e.g. 'staff.deactivate', 'role.assign', 'settings.update'. */
  action: string;
  entityType: string;
  entityId?: string | null;
  stationId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  /** When the device says it happened, for records made offline. */
  deviceAt?: Date | null;
}

/**
 * PLT-11: writes audit entries. Always pass the transaction that makes the change, so the entry and
 * the change commit or roll back together (hard rule 4). The table is append-only (PLT-12).
 */
@Injectable()
export class AuditService {
  async record(tx: TenantTx, actor: AuditActor, entry: AuditEntry): Promise<void> {
    await tx.insert(auditLog).values({
      tenantId: actor.tenantId,
      userId: actor.userId,
      deviceId: actor.deviceId,
      uploadedBy: actor.uploadedBy ?? null,
      stationId: entry.stationId ?? null,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      before: entry.before ?? null,
      after: entry.after ?? null,
      reason: entry.reason ?? null,
      deviceAt: entry.deviceAt ?? null,
    });
  }
}
