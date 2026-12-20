// Users, roles and permissions (PRD "Users, roles and permissions", PLT-09, ROLE-01 to ROLE-04).
// Access is granted by permission, never by role name. Each role is a bundle of permissions with a
// scope, and a user holds roles per station or company-wide. This file is the Phase 1 default matrix.

/** C = company-wide, S = own stations only, O = own records only (PRD key). */
export type PermissionScope = 'company' | 'station' | 'own';

/**
 * Limits written next to a cell in the PRD matrix. The guard reports them; the feature that owns
 * the permission enforces them (e.g. a manager approving a stock adjustment checks the limit).
 */
export type PermissionQualifier =
  | 'view_only'
  | 'own_nozzles'
  | 'request_only'
  | 'below_limit'
  | 'within_limit'
  | 'stock_only'
  | 'sales_only';

export interface PermissionGrant {
  scope: PermissionScope;
  qualifier?: PermissionQualifier;
}

export const ROLE_KEYS = [
  'owner',
  'station_manager',
  'pump_attendant',
  'mart_cashier',
  'storekeeper',
  'accountant',
] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export const ROLE_NAMES: Readonly<Record<RoleKey, string>> = {
  owner: 'Owner',
  station_manager: 'Station manager',
  pump_attendant: 'Pump attendant',
  mart_cashier: 'Mart cashier',
  storekeeper: 'Storekeeper',
  accountant: 'Accountant',
};

/** Where each role can be assigned (PRD "Roles" table, Scope column). */
export const ROLE_ASSIGNABLE_TO: Readonly<Record<RoleKey, readonly ('company' | 'station')[]>> = {
  owner: ['company'],
  station_manager: ['station'],
  pump_attendant: ['station'],
  mart_cashier: ['station'],
  storekeeper: ['station'],
  accountant: ['company', 'station'],
};

const C: PermissionGrant = { scope: 'company' };
const S: PermissionGrant = { scope: 'station' };
const O: PermissionGrant = { scope: 'own' };
const q = (grant: PermissionGrant, qualifier: PermissionQualifier): PermissionGrant => ({
  ...grant,
  qualifier,
});

type Row = Partial<Record<RoleKey, PermissionGrant>>;

/**
 * The Phase 1 rows of the PRD default permissions matrix. Rows the PRD writes as "a / b" are two
 * permissions with the same cells. Phase 2 and 3 rows are added with the modules that use them.
 */
const MATRIX = {
  'company.settings.manage': { owner: C },
  'subscription.manage': { owner: C },
  'staff.invite': { owner: C, station_manager: S },
  'staff.edit': { owner: C, station_manager: S },
  'device.register': { owner: C, station_manager: S },
  // DEV-09 (CTO decision, 18 Dec 2026): see uploads the server held or refused (Needs attention).
  // Looking only: deciding has its own permission (CTO decision, 19 Dec 2026).
  'sync.attention.view': { owner: C, station_manager: S },
  // DEV-09 (CTO decision, 19 Dec 2026): approve or refuse a held upload.
  'sync.attention.decide': { owner: C, station_manager: S },
  'device.revoke': { owner: C, station_manager: S },
  'station.setup': { owner: C, station_manager: q(S, 'view_only'), accountant: q(C, 'view_only') },
  'product.catalogue.manage': { owner: C, accountant: C },
  'price.set': { owner: C },
  // SET-10 (CTO decision, 19 Dec 2026): end a station's own price now, so the company price applies.
  // A row of its own: a station manager may end a station price without being able to set one.
  'price.station.end': { owner: C, station_manager: S },
  // SET-S4 (CTO decision, 19 Dec 2026): take a pump out of service and back. A row of its own, because
  // station.setup only lets a station manager look.
  'pump.service.set': { owner: C, station_manager: S },
  'shift.open': { owner: C, station_manager: S, pump_attendant: q(O, 'own_nozzles') },
  'shift.close': { owner: C, station_manager: S, pump_attendant: q(O, 'own_nozzles') },
  'fuel.sale.record': { owner: C, station_manager: S, pump_attendant: O },
  'shift.variance.approve.tier1': { owner: C, station_manager: S },
  'shift.variance.approve.tier2': { owner: C },
  'shift.reopen': { owner: C },
  'tank.dip.record': { owner: C, station_manager: S, storekeeper: S },
  'pump.test.record': { owner: C, station_manager: S, storekeeper: S },
  'delivery.receive': { owner: C, station_manager: S, storekeeper: S },
  'mart.sale.record': { owner: C, station_manager: S, mart_cashier: O },
  'mart.return': { owner: C, station_manager: S, mart_cashier: q(O, 'request_only') },
  'mart.void': { owner: C, station_manager: S, mart_cashier: q(O, 'request_only') },
  'mart.discount.override': { owner: C, station_manager: S },
  'till.open': { owner: C, station_manager: S, mart_cashier: O },
  'till.close': { owner: C, station_manager: S, mart_cashier: O },
  'purchase.order.create': { owner: C, station_manager: S, storekeeper: S, accountant: C },
  'goods.receive': { owner: C, station_manager: S, storekeeper: S },
  'stock.count': { owner: C, station_manager: S, storekeeper: S },
  'stock.writeoff.request': { owner: C, station_manager: S, storekeeper: S },
  'stock.adjustment.approve': {
    owner: C,
    station_manager: q(S, 'below_limit'),
    accountant: C,
  },
  'stock.transfer': { owner: C, station_manager: S, storekeeper: S },
  'supplier.manage': { owner: C, accountant: C },
  'expense.request': {
    owner: C,
    station_manager: S,
    pump_attendant: O,
    mart_cashier: O,
    storekeeper: O,
    accountant: C,
  },
  'expense.approve': {
    owner: C,
    station_manager: q(S, 'within_limit'),
    accountant: q(C, 'within_limit'),
  },
  'reports.station.view': {
    owner: C,
    station_manager: S,
    storekeeper: q(S, 'stock_only'),
    accountant: C,
  },
  'reports.company.view': { owner: C, accountant: C },
  'reports.company.export': { owner: C, accountant: C },
  'audit.log.view': { owner: C, station_manager: S, accountant: C },
} as const satisfies Record<string, Row>;

export type Permission = keyof typeof MATRIX;
export const PERMISSIONS = Object.keys(MATRIX) as Permission[];

export function isPermission(value: string): value is Permission {
  return Object.hasOwn(MATRIX, value);
}

/** The grant a role's default bundle gives for a permission, if any. */
export function roleGrant(role: RoleKey, permission: Permission): PermissionGrant | undefined {
  return (MATRIX[permission] as Row)[role];
}

/** Every permission in a role's default bundle. */
export function rolePermissions(role: RoleKey): Permission[] {
  return PERMISSIONS.filter((permission) => roleGrant(role, permission) !== undefined);
}

/** A (role, station or company) assignment held by one user in one tenant (PLT-09). */
export interface RoleAssignment {
  role: RoleKey;
  /** null for a company-wide assignment. */
  stationId: string | null;
}

const SCOPE_RANK: Record<PermissionScope, number> = { own: 1, station: 2, company: 3 };

function better(a: PermissionGrant | null, b: PermissionGrant): PermissionGrant {
  if (!a) return b;
  if (SCOPE_RANK[b.scope] !== SCOPE_RANK[a.scope]) {
    return SCOPE_RANK[b.scope] > SCOPE_RANK[a.scope] ? b : a;
  }
  // Same scope: a cell without a limit beats one with a limit.
  return a.qualifier && !b.qualifier ? b : a;
}

/**
 * The user's effective grant for a permission (ROLE-01, PLT-09).
 *
 * - `stationId` given: the grant at that station. A company-wide assignment applies at every
 *   station; a station assignment applies only at its own station, and a company cell in a role
 *   held at a station is capped to that station.
 * - `stationId` null: a company-level action, which needs a company cell from a company-wide
 *   assignment.
 *
 * Returns null when the user may not do it at all.
 */
export function effectiveGrant(
  assignments: readonly RoleAssignment[],
  permission: Permission,
  stationId: string | null,
): PermissionGrant | null {
  let best: PermissionGrant | null = null;
  for (const assignment of assignments) {
    const grant = roleGrant(assignment.role, permission);
    if (!grant) continue;
    if (stationId === null) {
      if (assignment.stationId === null && grant.scope === 'company') best = better(best, grant);
      continue;
    }
    if (assignment.stationId === null) {
      best = better(best, grant);
    } else if (assignment.stationId === stationId) {
      best = better(best, grant.scope === 'company' ? { ...grant, scope: 'station' } : grant);
    }
  }
  return best;
}

/**
 * Where the user holds a permission: 'all' through a company-wide assignment, otherwise the
 * stations where they hold it. Used to filter lists (for example the audit log) to the user's scope.
 */
export function stationsWithPermission(
  assignments: readonly RoleAssignment[],
  permission: Permission,
): 'all' | string[] {
  const stations = new Set<string>();
  for (const assignment of assignments) {
    if (!roleGrant(assignment.role, permission)) continue;
    if (assignment.stationId === null) return 'all';
    stations.add(assignment.stationId);
  }
  return [...stations];
}

/** Why an assignment is not allowed for the role, or null if it is (PRD "Roles" table). */
export function assignmentProblem(assignment: RoleAssignment): string | null {
  const allowed = ROLE_ASSIGNABLE_TO[assignment.role];
  const target = assignment.stationId === null ? 'company' : 'station';
  if (allowed.includes(target)) return null;
  return target === 'company'
    ? `${ROLE_NAMES[assignment.role]} is assigned per station`
    : `${ROLE_NAMES[assignment.role]} is a company-wide role`;
}

/**
 * ROLE-03 (BR-APR-04): nobody approves something they raised or that is about them. Approval
 * features call this before recording an approval; routing to the next approver is theirs.
 */
export function isSelfApproval(input: {
  approverUserId: string;
  raisedByUserId: string;
  subjectUserIds?: readonly string[];
}): boolean {
  return (
    input.approverUserId === input.raisedByUserId ||
    (input.subjectUserIds ?? []).includes(input.approverUserId)
  );
}

/**
 * ROLE-04: true when taking the Owner role from `membershipId` (by revoking it or deactivating the
 * person) would leave the tenant with no active owner.
 */
export function removesLastOwner(
  activeOwnerMembershipIds: readonly string[],
  membershipId: string,
): boolean {
  const remaining = new Set(activeOwnerMembershipIds);
  remaining.delete(membershipId);
  return activeOwnerMembershipIds.includes(membershipId) && remaining.size === 0;
}
