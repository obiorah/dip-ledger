import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  and,
  auditLog,
  desc,
  eq,
  inArray,
  isNull,
  lte,
  memberships,
  roleAssignments,
  stations,
  type TenantTx,
} from '@dip-ledger/db';
import {
  effectiveGrant,
  isSimplePin,
  PERMISSIONS,
  ROLE_KEYS,
  ROLE_NAMES,
  rolePermissions,
  SIMPLE_PIN_TEXT,
  stationsWithPermission,
  type Permission,
  type RoleAssignment,
  type RoleKey,
} from '@dip-ledger/domain';
import type { TenantAuth } from '../common/http.js';
import type { AuditActor } from '../audit/audit.service.js';

// Shared checks for the staff endpoints (ROLE-01, ROLE-02).

export function actorOf(auth: TenantAuth): AuditActor {
  return { tenantId: auth.tenantId, userId: auth.userId, deviceId: auth.deviceId };
}

export function tenantContext(auth: TenantAuth) {
  return { tenantId: auth.tenantId, userId: auth.userId };
}

/** ROLE-01: the caller may grant or take away this assignment: company roles need a company grant. */
export function assertMayGrant(
  auth: TenantAuth,
  permission: Permission,
  assignment: RoleAssignment,
) {
  // ROLE-02: a station manager may grant station roles, Station manager included, at their own
  // stations (CTO decision, 16 Dec 2026).
  if (effectiveGrant(auth.assignments, permission, assignment.stationId)) {
    // ROLE-02: nobody hands out, or takes, what they may not do there themselves. A manager so grants the roles that
    // work at the station; an accountant's, which opens costs and the bank, needs the owner.
    const beyond = rolePermissions(assignment.role).some(
      (each) => !effectiveGrant(auth.assignments, each, assignment.stationId),
    );
    if (!beyond) return;
    throw new ForbiddenException({
      code: 'PERMISSION_DENIED',
      message: `Only an owner can give or take away the role ${ROLE_NAMES[assignment.role]}`,
    });
  }
  throw new ForbiddenException({
    code: 'PERMISSION_DENIED',
    message:
      assignment.stationId === null
        ? 'Only a company-wide role can grant company-wide roles'
        : 'You can only manage staff at your own stations',
  });
}

/** What a person may do at one station, so a device can hide the rest. The server still checks. */
export function permissionsAt(
  assignments: readonly RoleAssignment[],
  stationId: string,
): Permission[] {
  return PERMISSIONS.filter((permission) => effectiveGrant(assignments, permission, stationId));
}

export async function activeAssignments(
  tx: TenantTx,
  membershipId: string,
): Promise<RoleAssignment[]> {
  const rows = await tx
    .select({ role: roleAssignments.role, stationId: roleAssignments.stationId })
    .from(roleAssignments)
    .where(and(eq(roleAssignments.membershipId, membershipId), isNull(roleAssignments.revokedAt)));
  return rows.map((row) => ({ role: row.role as RoleKey, stationId: row.stationId }));
}

/** DEV-03: a member's roles at a moment, all they held until then, and the ones they hold now; null for someone not in the tenant. */
export async function rolesAt(
  tx: TenantTx,
  userId: string,
  at: Date,
): Promise<{ then: RoleAssignment[]; before: RoleAssignment[]; now: RoleAssignment[] } | null> {
  const [membership] = await tx
    .select({ id: memberships.id, deactivatedAt: memberships.deactivatedAt })
    .from(memberships)
    .where(eq(memberships.userId, userId));
  if (!membership) return null;
  const rows = await tx
    .select({
      role: roleAssignments.role,
      stationId: roleAssignments.stationId,
      createdAt: roleAssignments.createdAt,
      revokedAt: roleAssignments.revokedAt,
    })
    .from(roleAssignments)
    .where(eq(roleAssignments.membershipId, membership.id));
  const known = rows.filter((row) => (ROLE_KEYS as readonly string[]).includes(row.role));
  const role = (row: (typeof known)[number]): RoleAssignment => ({
    role: row.role as RoleKey,
    stationId: row.stationId,
  });
  const activeThen = !membership.deactivatedAt || membership.deactivatedAt > at;
  return {
    then: activeThen
      ? known
          .filter((row) => row.createdAt <= at && (!row.revokedAt || row.revokedAt > at))
          .map(role)
      : [],
    before: known.filter((row) => row.createdAt <= at).map(role),
    now: membership.deactivatedAt ? [] : known.filter((row) => !row.revokedAt).map(role),
  };
}

/** ROLE-05: when this person last signed in on this device before a moment: then it knew what they may do. */
export async function lastSignInBefore(
  tx: TenantTx,
  userId: string,
  deviceId: string,
  at: Date,
): Promise<Date | null> {
  const [seen] = await tx
    .select({ at: auditLog.serverAt })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.userId, userId),
        eq(auditLog.deviceId, deviceId),
        inArray(auditLog.action, ['device.sign_in', 'staff.invite.accept']),
        lte(auditLog.serverAt, at),
      ),
    )
    .orderBy(desc(auditLog.serverAt))
    .limit(1);
  return seen?.at ?? null;
}

/** DEV-03: this person has signed in on this device, so a record from it may name them. */
export async function hasUsedDevice(
  tx: TenantTx,
  userId: string,
  deviceId: string,
): Promise<boolean> {
  const [seen] = await tx
    .select({ seq: auditLog.seq })
    .from(auditLog)
    .where(and(eq(auditLog.userId, userId), eq(auditLog.deviceId, deviceId)))
    .limit(1);
  return seen !== undefined;
}

/**
 * ROLE-01: a company-wide grant manages everyone; a station grant manages only people whose roles are
 * all at the caller's stations, so a station manager can't touch an owner or a company accountant.
 */
export async function assertMayManage(
  tx: TenantTx,
  auth: TenantAuth,
  permission: Permission,
  membershipId: string,
): Promise<{
  id: string;
  userId: string;
  deactivatedAt: Date | null;
  assignments: RoleAssignment[];
}> {
  const [target] = await tx
    .select({
      id: memberships.id,
      userId: memberships.userId,
      deactivatedAt: memberships.deactivatedAt,
    })
    .from(memberships)
    .where(eq(memberships.id, membershipId));
  if (!target) throw new NotFoundException('No such staff member');
  const assignments = await activeAssignments(tx, membershipId);
  const where = stationsWithPermission(auth.assignments, permission);
  if (where === 'all') return { ...target, assignments };
  const manageable =
    assignments.length > 0 &&
    assignments.every((a) => a.stationId !== null && where.includes(a.stationId));
  if (!manageable) {
    throw new ForbiddenException({
      code: 'PERMISSION_DENIED',
      message: 'You can only manage staff at your own stations',
    });
  }
  return { ...target, assignments };
}

/** PLT-05 (CTO, 2 Jan 2027): a PIN somebody sets is not one that is easy to guess. */
export function assertNotSimplePin(pin: string) {
  if (isSimplePin(pin))
    throw new BadRequestException({ code: 'PIN_TOO_SIMPLE', message: SIMPLE_PIN_TEXT });
}

/**
 * PLT-06 (CTO, 2 Jan 2027): a manager's PIN approves what others do, so only an owner resets it, or an owner's. So is
 * it with somebody who was a manager here before, whose PIN would count again with the role.
 */
export async function assertMayResetPin(tx: TenantTx, auth: TenantAuth, membershipId: string) {
  if (auth.assignments.some(({ role, stationId }) => role === 'owner' && stationId === null))
    return;
  const [manager] = await tx
    .select({ id: roleAssignments.id })
    .from(roleAssignments)
    .where(
      and(
        eq(roleAssignments.membershipId, membershipId),
        inArray(roleAssignments.role, ['owner', 'station_manager']),
      ),
    )
    .limit(1);
  if (manager)
    throw new ForbiddenException({
      code: 'OWNER_ONLY',
      message: 'Only an owner can reset the PIN of a manager',
    });
}

export async function assertStationExists(tx: TenantTx, stationId: string | null) {
  if (stationId === null) return;
  const [station] = await tx
    .select({ id: stations.id })
    .from(stations)
    .where(and(eq(stations.id, stationId), isNull(stations.archivedAt)));
  // RLS hides other tenants' stations, so this is also the cross-tenant check.
  if (!station) throw new NotFoundException('No such station');
}

/** ROLE-04: the active owners' memberships in the tenant. */
export async function activeOwnerMemberships(tx: TenantTx): Promise<string[]> {
  const rows = await tx
    .select({ id: memberships.id })
    .from(memberships)
    .innerJoin(
      roleAssignments,
      and(eq(roleAssignments.membershipId, memberships.id), isNull(roleAssignments.revokedAt)),
    )
    .where(and(eq(roleAssignments.role, 'owner'), isNull(memberships.deactivatedAt)));
  return [...new Set(rows.map((row) => row.id))];
}

/** Next free staff number: 0001, 0002, ... */
// PLT-05: staff numbers are 4 digits, numbered per tenant and assigned by the API (CTO decision, 16 Dec 2026).
export async function nextStaffNumber(tx: TenantTx): Promise<string> {
  const rows = await tx.select({ staffNumber: memberships.staffNumber }).from(memberships);
  const highest = rows
    .map((row) => (row.staffNumber && /^\d+$/.test(row.staffNumber) ? Number(row.staffNumber) : 0))
    .reduce((a, b) => Math.max(a, b), 0);
  return String(highest + 1).padStart(4, '0');
}
