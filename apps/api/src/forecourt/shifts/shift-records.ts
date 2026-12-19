import { tenants, type TenantTx } from '@dip-ledger/db';
import { tradingDayOf } from '@dip-ledger/domain';
import type { SyncUploadEntry } from '@dip-ledger/contracts';
import type { Schema } from '../../common/http.js';
import { SyncRejection } from '../../sync/sync-handlers.js';

/** A new record from a device, checked against its contract. These records are never changed (hard rule 4). */
export function newRecord<T>(entry: SyncUploadEntry, schema: Schema<T>): T {
  if (entry.op !== 'PUT')
    throw new SyncRejection('INVALID_OPERATION', 'A shift, sale or void is never changed.');
  const record = schema.safeParse(entry.data);
  if (!record.success) throw new SyncRejection('INVALID_RECORD', record.error.issues[0]!.message);
  return record.data;
}

/** BR-NUM-04: the trading day a moment belongs to, by the tenant's day start. */
export async function tradingDayAt(tx: TenantTx, at: Date): Promise<string> {
  const [tenant] = await tx.select({ dayStart: tenants.tradingDayStart }).from(tenants);
  return tradingDayOf(at, tenant!.dayStart);
}
