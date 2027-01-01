import { tenants, type TenantTx } from '@dip-ledger/db';
import { stockRecordLayoutInput } from '@dip-ledger/contracts';
import { stockRecordLayout, type StockRecordLayout } from '@dip-ledger/domain';

/** RPT-10: the business's columns and reporting month, or as they come. */
export async function readLayout(tx: TenantTx): Promise<StockRecordLayout> {
  const [tenant] = await tx.select({ saved: tenants.stockRecordLayout }).from(tenants);
  const saved = stockRecordLayoutInput.safeParse(tenant?.saved);
  return stockRecordLayout(saved.success ? saved.data : null);
}
