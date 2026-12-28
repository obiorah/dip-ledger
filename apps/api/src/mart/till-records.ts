import {
  and,
  eq,
  shiftClosings,
  sql,
  tillClosings,
  tillSessions,
  vatRates,
  type TenantTx,
} from '@dip-ledger/db';
import { effectiveGrant, formatNaira, vatRateAt, type Permission } from '@dip-ledger/domain';
import { hasUsedDevice, rolesAt } from '../staff/staff-access.js';
import { SyncRejection, type SyncContext, type SyncFlag } from '../sync/sync-handlers.js';

/** ROLE-02: whoever holds a permission at station or company scope here manages the till's records. */
export function managesHere(
  assignments: SyncContext['assignments'],
  permission: Permission,
  stationId: string,
): boolean {
  const scope = effectiveGrant(assignments, permission, stationId)?.scope;
  return scope === 'station' || scope === 'company';
}

/**
 * POS-01, POS-14: the till a record belongs to, at this station, held until the transaction ends so it
 * can't close in between (closing locks it for update). A cashier works only in their own till.
 */
export async function openTill(tx: TenantTx, tillId: string, context: SyncContext) {
  const [till] = await tx
    .select()
    .from(tillSessions)
    .where(and(eq(tillSessions.id, tillId), eq(tillSessions.stationId, context.stationId)))
    .for('share');
  if (!till) throw new SyncRejection('NOT_FOUND', 'There is no such till at this station.');
  if (
    till.cashierId !== context.userId &&
    !managesHere(context.assignments, 'mart.sale.record', context.stationId)
  )
    throw new SyncRejection('PERMISSION_DENIED', 'This is another cashier’s till.');
  if (till.status === 'open') return { ...till, late: false };
  // TODO(PRD-GAP): the PRD says nothing of a record made before the till's count but uploaded after it.
  // Meanwhile it is applied, with its stock, the count is left as it was and the record is flagged in
  // "Needs attention"; a shift's correction counts it. One made after the count is refused.
  const counted = await countedAt(tx, till);
  if (!counted || context.deviceAt >= counted)
    throw new SyncRejection('TILL_CLOSED', 'The till is closed.');
  return { ...till, late: true };
}

/** When the till's money was first counted: a forecourt till's with its shift, a mart till's on its own. */
export async function countedAt(
  tx: TenantTx,
  till: { id: string; shiftId: string | null },
): Promise<Date | null> {
  const [row] = till.shiftId
    ? await tx
        .select({ at: sql<string | Date | null>`min(${shiftClosings.closedAt})` })
        .from(shiftClosings)
        .where(eq(shiftClosings.shiftId, till.shiftId))
    : await tx
        .select({ at: sql<string | Date | null>`min(${tillClosings.closedAt})` })
        .from(tillClosings)
        .where(eq(tillClosings.tillSessionId, till.id));
  return row?.at ? new Date(row.at) : null;
}

/** A record of a till that was counted before it arrived, though it was made before the count. */
export const MADE_BEFORE_COUNT = 'MADE_BEFORE_COUNT';

/**
 * The flag of such a record, with what a manager needs to check it against the count, such as
 * "Sale on receipt KJ-01-000123, ₦1,075.00 by card".
 */
export function madeBeforeCount(what: string, other?: SyncFlag): SyncFlag {
  return {
    code: MADE_BEFORE_COUNT,
    reason: [
      `Made before the count, arrived after it: ${what}. The count is as it was.`,
      other?.reason,
    ]
      .filter(Boolean)
      .join(' '),
  };
}

/** "₦1,000.00 in cash and ₦75.00 by card". */
export function paidText(payments: readonly { method: string; amountKobo: bigint }[]): string {
  if (payments.length === 0) return '₦0.00';
  return payments
    .map(
      ({ method, amountKobo }) =>
        `₦${formatNaira(amountKobo)} ${method === 'cash' ? 'in cash' : `by ${method}`}`,
    )
    .join(' and ');
}

/** BR-MRT-06: the VAT rate in force at an instant, from the platform's rates. */
export async function vatRateBpAt(tx: TenantTx, at: Date): Promise<number> {
  const rates = await tx
    .select({ rateBp: vatRates.rateBp, effectiveAt: vatRates.effectiveAt })
    .from(vatRates);
  return vatRateAt(rates, at);
}

/**
 * POS-06, POS-09 (like SHF-06): the person who allowed something above the cashier's limit. The person
 * doing it, when they hold the permission here, or the manager whose PIN the device checked. The server
 * can't check a PIN entered offline, so it takes only a manager of this station who has signed in on this
 * device. Null when nobody did and nobody had to.
 */
export async function approverOf(
  tx: TenantTx,
  permission: Permission,
  named: string | null,
  needed: boolean,
  context: SyncContext,
): Promise<string | null> {
  if (managesHere(context.assignments, permission, context.stationId))
    return needed || named ? context.userId : null;
  if (named) {
    // ROLE-03, BR-APR-04: nobody approves their own.
    if (named !== context.userId) {
      const roles = await rolesAt(tx, named, context.deviceAt);
      if (
        roles &&
        managesHere(roles.then, permission, context.stationId) &&
        (await hasUsedDevice(tx, named, context.deviceId))
      )
        return named;
    }
    throw new SyncRejection('NOT_A_MANAGER', 'This was not approved by a manager here.');
  }
  if (needed)
    throw new SyncRejection('MANAGER_PIN_REQUIRED', 'A manager must approve this with their PIN.');
  return null;
}
