import {
  and,
  eq,
  inArray,
  isNull,
  martSalePayments,
  martSales,
  martSaleVoids,
  products,
  shifts,
  sql,
  tillSessions,
  type TenantTx,
} from '@dip-ledger/db';
import { effectiveGrant, type Permission } from '@dip-ledger/domain';
import { SyncRejection, type SyncContext } from '../sync/sync-handlers.js';
import { managesHere } from './till-records.js';

// POS-12: an attendant sells mart items marked "forecourt" from their shift screen. The phone opens a
// forecourt till for the shift, so the sale, its receipt, promotions, voids and stock are the till's own;
// its cash is counted with the shift's (expected cash on its own line) and the till closes with it.
//
// TODO(PRD-GAP): the roles table gives a pump attendant no mart.sale.record, yet POS-12 lets attendants
// sell. Meanwhile a person sells at the forecourt with fuel.sale.record, in their own open shift, and only
// items marked forecourt; a free item of a running promotion may be any item.

/** POS-12: what an attendant needs to sell at the forecourt. */
export const FORECOURT_SALE: Permission = 'fuel.sale.record';

/** Refuses as the sync gate does for a missing permission (DEV-03). */
export function need(context: SyncContext, permission: Permission): void {
  if (!effectiveGrant(context.assignments, permission, context.stationId))
    throw new SyncRejection('PERMISSION_DENIED', `Missing permission ${permission}`);
}

/**
 * POS-12: a forecourt till opens with no float, for the attendant's own shift, open at this station.
 * A manager may open it for the attendant of a shift here.
 */
export async function checkForecourtOpening(
  tx: TenantTx,
  input: { cashier_id: string; opening_float_kobo: bigint; shift_id: string },
  context: SyncContext,
): Promise<void> {
  need(context, FORECOURT_SALE);
  if (input.opening_float_kobo !== 0n)
    throw new SyncRejection('INVALID_RECORD', 'A forecourt till opens with no float.');
  const [shift] = await tx
    .select({ attendantId: shifts.attendantId, status: shifts.status })
    .from(shifts)
    .where(and(eq(shifts.id, input.shift_id), eq(shifts.stationId, context.stationId)));
  if (!shift) throw new SyncRejection('NOT_FOUND', 'There is no such shift at this station.');
  if (shift.attendantId !== input.cashier_id)
    throw new SyncRejection('INVALID_RECORD', 'A forecourt till is the shift attendant’s own.');
  if (
    input.cashier_id !== context.userId &&
    !managesHere(context.assignments, FORECOURT_SALE, context.stationId)
  )
    throw new SyncRejection('PERMISSION_DENIED', 'This is another attendant’s shift.');
  if (shift.status !== 'open') throw new SyncRejection('SHIFT_CLOSED', 'The shift is closed.');
  const [held] = await tx
    .select({ id: tillSessions.id })
    .from(tillSessions)
    .where(eq(tillSessions.shiftId, input.shift_id));
  if (held)
    throw new SyncRejection('TILL_ALREADY_OPEN', 'This shift already has a forecourt till.');
}

/** POS-12: only items marked forecourt are sold there; a free item of a promotion may be any. */
export async function checkForecourtItems(
  tx: TenantTx,
  lines: readonly { product_id: string; promotion_id: string | null }[],
): Promise<void> {
  const paid = [...new Set(lines.filter((line) => !line.promotion_id).map((l) => l.product_id))];
  if (paid.length === 0) return;
  const rows = await tx
    .select({ name: products.name, forecourt: products.forecourt })
    .from(products)
    .where(inArray(products.id, paid));
  const not = rows.find((row) => !row.forecourt);
  if (not) throw new SyncRejection('NOT_FORECOURT', `${not.name} is not sold at the forecourt.`);
}

/** POS-12, BR-SHF-06: the cash the shift's forecourt sales took, voided sales left out. */
export async function forecourtCashKobo(tx: TenantTx, shiftId: string): Promise<bigint> {
  const [row] = await tx
    .select({ cash: sql<string | null>`sum(${martSalePayments.amountKobo})` })
    .from(martSalePayments)
    .innerJoin(martSales, eq(martSales.id, martSalePayments.saleId))
    .innerJoin(tillSessions, eq(tillSessions.id, martSales.tillSessionId))
    .leftJoin(martSaleVoids, eq(martSaleVoids.saleId, martSales.id))
    .where(
      and(
        eq(tillSessions.shiftId, shiftId),
        eq(martSalePayments.method, 'cash'),
        isNull(martSaleVoids.id),
      ),
    );
  return BigInt(row?.cash ?? 0);
}

/** POS-12: the shift's cash is counted, so its forecourt till takes no more sales. */
export async function closeForecourtTill(tx: TenantTx, shiftId: string): Promise<void> {
  await tx
    .update(tillSessions)
    .set({ status: 'closed' })
    .where(and(eq(tillSessions.shiftId, shiftId), sql`${tillSessions.status} <> 'closed'`));
}
