import {
  and,
  eq,
  inArray,
  isNull,
  or,
  prices,
  shifts,
  tenants,
  type TenantTx,
} from '@dip-ledger/db';
import { effectiveGrant, tradingDayOf } from '@dip-ledger/domain';
import type { SyncUploadEntry } from '@dip-ledger/contracts';
import type { Schema } from '../../common/http.js';
import { SyncRejection, type SyncContext } from '../../sync/sync-handlers.js';

/** A new record from a device, checked against its contract. These records are never changed (hard rule 4). */
export function newRecord<T>(entry: SyncUploadEntry, schema: Schema<T>): T {
  if (entry.op !== 'PUT')
    throw new SyncRejection('INVALID_OPERATION', 'What a shift recorded is never changed.');
  const record = schema.safeParse(entry.data);
  if (!record.success) throw new SyncRejection('INVALID_RECORD', record.error.issues[0]!.message);
  return record.data;
}

/** ROLE-02: attendants close their own shifts, managers any at their station. */
export function closesForOthers(context: SyncContext): boolean {
  const scope = effectiveGrant(context.assignments, 'shift.close', context.stationId)?.scope;
  return scope === 'station' || scope === 'company';
}

/** The shift, locked until the transaction ends: closing and deciding happen one at a time. */
export async function lockedShift(tx: TenantTx, shiftId: string, stationId: string) {
  const [shift] = await tx
    .select()
    .from(shifts)
    .where(and(eq(shifts.id, shiftId), eq(shifts.stationId, stationId)))
    .for('update');
  if (!shift) throw new SyncRejection('NOT_FOUND', 'There is no such shift at this station.');
  return shift;
}

/** Every price of these products that can apply at this station, past and future. */
export function pricesAt(tx: TenantTx, productIds: string[], stationId: string) {
  return tx
    .select()
    .from(prices)
    .where(
      and(
        inArray(prices.productId, productIds),
        isNull(prices.unitId),
        or(isNull(prices.stationId), eq(prices.stationId, stationId)),
      ),
    );
}

/** BR-NUM-04: the trading day a moment belongs to, by the tenant's day start. */
export async function tradingDayAt(tx: TenantTx, at: Date): Promise<string> {
  const [tenant] = await tx.select({ dayStart: tenants.tradingDayStart }).from(tenants);
  return tradingDayOf(at, tenant!.dayStart);
}
