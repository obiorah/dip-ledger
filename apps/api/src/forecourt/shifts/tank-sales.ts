import {
  and,
  eq,
  shiftClosings,
  shiftClosingSegments,
  shiftNozzles,
  shiftReopenings,
  tankLedger,
  type shifts,
  type TenantTx,
} from '@dip-ledger/db';
import { salesByTank } from '@dip-ledger/domain';

/**
 * BR-WET-02, WET-07, SHF-17: a closing's meter sales leave its tanks' book stock, one `sale` entry per tank,
 * posted with the closing's version. A sale's tank is the shift's (`shift_nozzles.tank_id`), and
 * `sold_milli` is already net of pump tests, so a pump test counts once. The entries count in the shift's
 * own trading day (TODO(PRD-GAP) default, CTO 26 Dec 2026: a shift that runs past the day start stays in
 * the day it opened).
 *
 * A corrected shift (version 2 and on) first reverses what the version before it posted, with the
 * reopening as the source, in the same transaction; the reconciliation of that day and every later one is
 * worked out on read, so nothing else changes.
 */
export async function postTankSales(
  tx: TenantTx,
  made: {
    closingId: string;
    shift: typeof shifts.$inferSelect;
    version: number;
    closedAt: Date;
  },
): Promise<void> {
  const { shift } = made;
  if (made.version > 1) await reverseEarlier(tx, shift, made.version - 1);
  const sold = await tx
    .select({
      tankId: shiftNozzles.tankId,
      productId: shiftNozzles.productId,
      soldMilli: shiftClosingSegments.soldMilli,
    })
    .from(shiftClosingSegments)
    .innerJoin(
      shiftNozzles,
      and(
        eq(shiftNozzles.shiftId, shiftClosingSegments.shiftId),
        eq(shiftNozzles.nozzleId, shiftClosingSegments.nozzleId),
      ),
    )
    .where(eq(shiftClosingSegments.closingId, made.closingId));
  const productOf = new Map(sold.map((row) => [row.tankId, row.productId]));
  const entries = [...salesByTank(sold)]
    .filter(([, soldMilli]) => soldMilli !== 0n)
    .map(([tankId, soldMilli]) => ({
      tenantId: shift.tenantId,
      stationId: shift.stationId,
      tankId,
      productId: productOf.get(tankId)!,
      entryType: 'sale',
      quantityMilli: -soldMilli,
      tradingDay: shift.tradingDay,
      occurredAt: made.closedAt,
      sourceType: 'shift_closing',
      sourceId: made.closingId,
      closingVersion: made.version,
    }));
  if (entries.length > 0) await tx.insert(tankLedger).values(entries);
}

/** SHF-17: the negative twin of each sale the earlier version posted, in the day it counted in. */
async function reverseEarlier(tx: TenantTx, shift: typeof shifts.$inferSelect, version: number) {
  const [earlier] = await tx
    .select({ id: shiftClosings.id, reopeningId: shiftReopenings.id })
    .from(shiftClosings)
    .innerJoin(shiftReopenings, eq(shiftReopenings.closingId, shiftClosings.id))
    .where(and(eq(shiftClosings.shiftId, shift.id), eq(shiftClosings.version, version)));
  if (!earlier) throw new Error(`Version ${version} of shift ${shift.id} was not reopened`);
  const posted = await tx
    .select()
    .from(tankLedger)
    .where(
      and(
        eq(tankLedger.sourceType, 'shift_closing'),
        eq(tankLedger.sourceId, earlier.id),
        eq(tankLedger.entryType, 'sale'),
      ),
    );
  if (posted.length === 0) return;
  const now = new Date();
  await tx.insert(tankLedger).values(
    posted.map((entry) => ({
      tenantId: entry.tenantId,
      stationId: entry.stationId,
      tankId: entry.tankId,
      productId: entry.productId,
      entryType: 'reversal',
      quantityMilli: -entry.quantityMilli,
      tradingDay: entry.tradingDay,
      occurredAt: now,
      sourceType: 'shift_reopening',
      sourceId: earlier.reopeningId,
      closingVersion: version,
      reversesId: entry.id,
    })),
  );
}
