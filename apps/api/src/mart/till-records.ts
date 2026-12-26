import { and, eq, tillSessions, vatRates, type TenantTx } from '@dip-ledger/db';
import { effectiveGrant, vatRateAt, type Permission } from '@dip-ledger/domain';
import { hasUsedDevice, rolesAt } from '../staff/staff-access.js';
import { SyncRejection, type SyncContext } from '../sync/sync-handlers.js';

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
  if (till.status !== 'open') throw new SyncRejection('TILL_CLOSED', 'The till is closed.');
  return till;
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
