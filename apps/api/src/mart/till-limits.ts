import { and, asc, auditLog, desc, eq, gt, lte, tenants, type TenantTx } from '@dip-ledger/db';

/** POS-06, POS-09: what a cashier may give or refund without a manager. */
export interface CashierLimits {
  discountLimitBp: number;
  returnLimitKobo: bigint;
}

type Saved = { cashierDiscountLimitBp?: unknown; cashierReturnLimitKobo?: unknown } | null;

const limitsOf = (saved: Saved): CashierLimits | null => {
  if (!saved || typeof saved.cashierDiscountLimitBp !== 'number') return null;
  if (typeof saved.cashierReturnLimitKobo !== 'string') return null;
  return {
    discountLimitBp: saved.cashierDiscountLimitBp,
    returnLimitKobo: BigInt(saved.cashierReturnLimitKobo),
  };
};

/**
 * POS-06, POS-09: the cashier's limits in force at `at`, when an offline sale or return was made, not when
 * it uploads. Each change of the till settings is audited with its values before and after
 * ('settings.till'), so the last change by then gives them; before the first change, its "before" does;
 * with no change at all, the tenant's own values stand.
 */
export async function cashierLimitsAt(tx: TenantTx, at: Date): Promise<CashierLimits> {
  const changes = and(eq(auditLog.action, 'settings.till'), eq(auditLog.entityType, 'tenant'));
  const [last] = await tx
    .select({ after: auditLog.after })
    .from(auditLog)
    .where(and(changes, lte(auditLog.serverAt, at)))
    .orderBy(desc(auditLog.serverAt), desc(auditLog.seq))
    .limit(1);
  const then = limitsOf((last?.after ?? null) as Saved);
  if (then) return then;
  const [next] = await tx
    .select({ before: auditLog.before })
    .from(auditLog)
    .where(and(changes, gt(auditLog.serverAt, at)))
    .orderBy(asc(auditLog.serverAt), asc(auditLog.seq))
    .limit(1);
  const before = limitsOf((next?.before ?? null) as Saved);
  if (before) return before;
  const [tenant] = await tx
    .select({
      discountLimitBp: tenants.cashierDiscountLimitBp,
      returnLimitKobo: tenants.cashierReturnLimitKobo,
    })
    .from(tenants);
  if (!tenant) throw new Error('The active tenant is not visible');
  return tenant;
}
