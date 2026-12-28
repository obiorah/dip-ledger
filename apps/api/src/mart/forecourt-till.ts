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
import type { SyncUploadEntry } from '@dip-ledger/contracts';
import { SyncRejection, type SyncContext } from '../sync/sync-handlers.js';
import { countedAt, managesHere } from './till-records.js';

// POS-12: an attendant sells mart items marked "forecourt" from their shift screen. The phone opens a
// forecourt till for the shift, so the sale, its receipt, promotions, voids and stock are the till's own;
// its cash is counted with the shift's (expected cash on its own line) and the till closes with it.
//
// TODO(PRD-GAP): the roles table gives a pump attendant no mart.sale.record, yet POS-12 lets attendants
// sell. Meanwhile a person sells at the forecourt with fuel.sale.record, in their own open shift, and only
// items marked forecourt; a free item of a running promotion may be any item.

/** POS-12: what an attendant needs to sell at the forecourt. */
export const FORECOURT_SALE: Permission = 'fuel.sale.record';

/**
 * ROLE-02, DEV-09 (POS-12): the permission a till's entry needs, by the kind of till, so the sync gate checks
 * the creator's roles then and now against the same one: a forecourt till's by fuel.sale.record, a mart
 * till's by its own. Null when the till is not found: the handler refuses it.
 */
export async function tillPermission(
  tx: TenantTx,
  entry: SyncUploadEntry,
  mart: Permission,
): Promise<Permission | null> {
  const data = entry.data as Record<string, unknown>;
  if (entry.table === 'till_sessions') return data.shift_id ? FORECOURT_SALE : mart;
  if (typeof data.till_session_id !== 'string') return null;
  const [till] = await tx
    .select({ shiftId: tillSessions.shiftId, cashierId: tillSessions.cashierId })
    .from(tillSessions)
    .where(eq(tillSessions.id, data.till_session_id));
  if (!till) return null;
  if (!till.shiftId) return mart;
  // A void at a forecourt till is the attendant's own, with a manager's PIN; a manager's is a mart void.
  if (entry.table === 'mart_sale_voids' && till.cashierId !== entry.createdBy) return mart;
  return FORECOURT_SALE;
}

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
): Promise<'open' | 'closed'> {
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
  // POS-12: a till opened before the shift's first count but uploaded after it is kept, as closed, so that
  // its sales made before the count are applied and flagged by openTill, and one made after it is refused.
  // TODO(PRD-GAP): the same question as in openTill (till-records.ts).
  let status: 'open' | 'closed' = 'open';
  if (shift.status !== 'open') {
    const counted = await countedAt(tx, { id: input.shift_id, shiftId: input.shift_id });
    if (!counted || context.deviceAt >= counted)
      throw new SyncRejection('SHIFT_CLOSED', 'The shift is closed.');
    status = 'closed';
  }
  const [held] = await tx
    .select({ id: tillSessions.id })
    .from(tillSessions)
    .where(
      and(eq(tillSessions.shiftId, input.shift_id), eq(tillSessions.deviceId, context.deviceId)),
    );
  // POS-12: one per shift and device, so a second phone in the same shift sells from its own.
  if (held)
    throw new SyncRejection(
      'TILL_ALREADY_OPEN',
      'This shift already has a forecourt till on this device.',
    );
  return status;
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
  return (await forecourtTakings(tx, [shiftId])).get(shiftId)?.cashKobo ?? 0n;
}

/** POS-12: what a shift's forecourt sales took, by method. */
export interface ShopTakings {
  cashKobo: bigint;
  cardKobo: bigint;
  transferKobo: bigint;
}

export const NO_SHOP_TAKINGS: ShopTakings = { cashKobo: 0n, cardKobo: 0n, transferKobo: 0n };

/**
 * POS-12, BR-SHF-09: what the forecourt sales of these shifts took, by shift and method, voided sales left
 * out. Their card sales went through the same terminals as the fuel's, so the terminal comparison adds them.
 */
export async function forecourtTakings(
  tx: TenantTx,
  shiftIds: readonly string[],
): Promise<Map<string, ShopTakings>> {
  const taken = new Map<string, ShopTakings>();
  if (shiftIds.length === 0) return taken;
  const rows = await tx
    .select({
      shiftId: tillSessions.shiftId,
      method: martSalePayments.method,
      amount: sql<string>`sum(${martSalePayments.amountKobo})`,
    })
    .from(martSalePayments)
    .innerJoin(martSales, eq(martSales.id, martSalePayments.saleId))
    .innerJoin(tillSessions, eq(tillSessions.id, martSales.tillSessionId))
    .leftJoin(martSaleVoids, eq(martSaleVoids.saleId, martSales.id))
    .where(and(inArray(tillSessions.shiftId, [...shiftIds]), isNull(martSaleVoids.id)))
    .groupBy(tillSessions.shiftId, martSalePayments.method);
  for (const row of rows) {
    const each = taken.get(row.shiftId!) ?? { ...NO_SHOP_TAKINGS };
    const amount = BigInt(row.amount);
    if (row.method === 'cash') each.cashKobo += amount;
    else if (row.method === 'card') each.cardKobo += amount;
    else if (row.method === 'transfer') each.transferKobo += amount;
    taken.set(row.shiftId!, each);
  }
  return taken;
}

/** POS-12: the shift's cash is counted, so its forecourt till takes no more sales. */
export async function closeForecourtTill(tx: TenantTx, shiftId: string): Promise<void> {
  await tx
    .update(tillSessions)
    .set({ status: 'closed' })
    .where(and(eq(tillSessions.shiftId, shiftId), sql`${tillSessions.status} <> 'closed'`));
}
