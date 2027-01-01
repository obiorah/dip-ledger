import { platformAdminLog, type ConsoleTx, type TenantTx } from '@dip-ledger/db';

/** Who did it in the platform console. */
export interface PlatformAdmin {
  adminId: string;
  email: string;
}

export interface AdminLogEntry {
  action: string;
  tenantId?: string;
  entityType: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
  reason?: string;
}

/**
 * ADR 0031: the console's own audit log, written in the transaction that makes the change. That is a tenant's
 * transaction for what is done to a tenant, whose own audit log gets an entry too, and the console's otherwise.
 */
export async function logAdmin(
  tx: TenantTx | ConsoleTx,
  admin: PlatformAdmin | null,
  entry: AdminLogEntry,
): Promise<void> {
  await tx.insert(platformAdminLog).values({
    adminId: admin?.adminId ?? null,
    adminEmail: admin?.email ?? null,
    action: entry.action,
    tenantId: entry.tenantId ?? null,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    before: entry.before ?? null,
    after: entry.after ?? null,
    reason: entry.reason ?? null,
  });
}
