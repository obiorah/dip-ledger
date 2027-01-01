import { eq, sampleTenants, tenants, type TenantTx } from '@dip-ledger/db';

/** ONB-05 (ADR 0034): whether the business of this transaction is made of sample data. */
export async function isSample(tx: TenantTx): Promise<boolean> {
  const [row] = await tx
    .select({ id: sampleTenants.tenantId })
    .from(sampleTenants)
    .innerJoin(tenants, eq(tenants.id, sampleTenants.tenantId));
  return row !== undefined;
}

/** What stands in place of an email or a push message that a sample would have sent. */
export const SAMPLE_SENDS_NOTHING = 'Sample data: nothing is sent';
