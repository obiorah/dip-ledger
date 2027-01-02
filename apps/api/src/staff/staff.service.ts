import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  devices,
  eq,
  isNull,
  memberships,
  pinLockouts,
  roleAssignments,
  staffPins,
  users,
  type TenantDatabase,
} from '@dip-ledger/db';
import {
  assignmentProblem,
  removesLastOwner,
  stationsWithPermission,
  type RoleKey,
} from '@dip-ledger/domain';
import type { ResetPinInput, RoleAssignmentInput, UnlockPinInput } from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementService } from '../auth/entitlement.service.js';
import { namesOf } from '../forecourt/shifts/shift-records.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { NO_EMAIL_DOMAIN } from '../mail/mail.service.js';
import type { TenantAuth } from '../common/http.js';
import { hashPin } from '../auth/tokens.js';
import { endSessionsInTenant } from '../device/device.service.js';
import {
  activeOwnerMemberships,
  actorOf,
  assertMayGrant,
  assertMayManage,
  assertMayResetPin,
  assertNotSimplePin,
  assertStationExists,
  tenantContext,
} from './staff-access.js';

/** PLT-06, PLT-09, PLT-10, ROLE-01, ROLE-04: the staff list and what managers do to it. */
@Injectable()
export class StaffService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(auth: TenantAuth) {
    const where = stationsWithPermission(auth.assignments, 'staff.edit');
    // ONB-03: an owner sees their managers' numbers, and nobody else in the business does. Support has the console.
    const seesNumbers =
      stationsWithPermission(auth.assignments, 'company.settings.manage') === 'all' &&
      !auth.deviceId &&
      !auth.support;
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const people = await tx
        .select({
          membershipId: memberships.id,
          userId: memberships.userId,
          name: users.name,
          email: users.email,
          phone: users.phone,
          whatsapp: users.whatsapp,
          staffNumber: memberships.staffNumber,
          deactivatedAt: memberships.deactivatedAt,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .orderBy(asc(users.name));
      const roles = await tx
        .select({
          id: roleAssignments.id,
          membershipId: roleAssignments.membershipId,
          role: roleAssignments.role,
          stationId: roleAssignments.stationId,
        })
        .from(roleAssignments)
        .where(isNull(roleAssignments.revokedAt));
      return people
        .map(({ phone, whatsapp, ...person }) => {
          const own = roles
            .filter((role) => role.membershipId === person.membershipId)
            .map(({ id, role, stationId }) => ({ id, role, stationId }));
          const manager =
            own.some(({ role }) => role === 'station_manager') &&
            !own.some(({ role }) => role === 'owner');
          return {
            ...person,
            email: person.email.endsWith(`@${NO_EMAIL_DOMAIN}`) ? null : person.email,
            deactivatedAt: person.deactivatedAt?.toISOString() ?? null,
            roles: own,
            ...(seesNumbers && manager ? { numbers: { phone, whatsapp } } : {}),
          };
        })
        .filter(
          (person) =>
            where === 'all' ||
            person.roles.some((role) => role.stationId !== null && where.includes(role.stationId)),
        );
    });
  }

  /** PLT-10: ends their web sessions now (device sessions too); every record they made stays. */
  async deactivate(auth: TenantAuth, membershipId: string, reason: string | null): Promise<void> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const target = await assertMayManage(tx, auth, 'staff.edit', membershipId);
      if (target.deactivatedAt) throw new ConflictException('Already deactivated');
      // ROLE-04: the last active owner can't be deactivated.
      if (removesLastOwner(await activeOwnerMemberships(tx), membershipId)) {
        throw new ForbiddenException({
          code: 'LAST_OWNER',
          message: 'The business must keep at least one owner',
        });
      }
      await tx
        .update(memberships)
        .set({ deactivatedAt: new Date(), deactivatedBy: auth.userId })
        .where(eq(memberships.id, membershipId));
      await endSessionsInTenant(tx, target.userId, auth.tenantId);
      await this.audit.record(tx, actorOf(auth), {
        action: 'staff.deactivate',
        entityType: 'membership',
        entityId: membershipId,
        before: { deactivated: false },
        after: { deactivated: true },
        reason,
      });
    });
  }

  /**
   * PLT-10: a returning person is reactivated, not re-invited (CTO decision, 17 Dec 2026). They get
   * back the same account and roles; every record they made stayed attached anyway. They must choose
   * a new PIN at their next device sign-in, as after a PLT-06 reset (CTO decision, 18 Dec 2026).
   * They count against the users limit again (BIL-12, BR-SUB-04).
   */
  async reactivate(auth: TenantAuth, membershipId: string, reason: string | null): Promise<void> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const target = await assertMayManage(tx, auth, 'staff.edit', membershipId);
      if (!target.deactivatedAt) throw new ConflictException('Not deactivated');
      await this.entitlements.assertWithinLimit(tx, 'users');
      await tx
        .update(memberships)
        .set({ deactivatedAt: null, deactivatedBy: null })
        .where(eq(memberships.id, membershipId));
      // PLT-06 flow: the old PIN still signs them in once, then they must replace it.
      await tx
        .update(staffPins)
        .set({ mustChange: true })
        .where(eq(staffPins.membershipId, membershipId));
      await this.audit.record(tx, actorOf(auth), {
        action: 'staff.reactivate',
        entityType: 'membership',
        entityId: membershipId,
        before: { deactivated: true },
        after: { deactivated: false },
        reason,
      });
    });
  }

  /** PLT-09 / ROLE-01: grant a role at a station, or company-wide. Applies on the next request (ROLE-05). */
  async assignRole(auth: TenantAuth, membershipId: string, input: RoleAssignmentInput) {
    const problem = assignmentProblem(input);
    if (problem) throw new BadRequestException(problem);
    assertMayGrant(auth, 'staff.edit', input);
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const target = await assertMayManage(tx, auth, 'staff.edit', membershipId);
      if (target.deactivatedAt) throw new ConflictException('This person is deactivated');
      await assertStationExists(tx, input.stationId);
      const duplicate = target.assignments.some(
        (a) => a.role === input.role && a.stationId === input.stationId,
      );
      if (duplicate) throw new ConflictException('They already have this role there');
      const [row] = await tx
        .insert(roleAssignments)
        .values({
          tenantId: auth.tenantId,
          membershipId,
          role: input.role,
          stationId: input.stationId,
          createdBy: auth.userId,
        })
        .returning({ id: roleAssignments.id });
      if (!row) throw new Error('Role assignment insert returned nothing');
      await this.audit.record(tx, actorOf(auth), {
        action: 'role.assign',
        entityType: 'role_assignment',
        entityId: row.id,
        stationId: input.stationId,
        after: { membershipId, role: input.role, stationId: input.stationId },
      });
      return { id: row.id };
    });
  }

  /** ROLE-04: the Owner role can't be taken from the last owner. */
  async revokeRole(auth: TenantAuth, membershipId: string, assignmentId: string): Promise<void> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const [assignment] = await tx
        .select()
        .from(roleAssignments)
        .where(
          and(
            eq(roleAssignments.id, assignmentId),
            eq(roleAssignments.membershipId, membershipId),
            isNull(roleAssignments.revokedAt),
          ),
        );
      if (!assignment) throw new NotFoundException('No such role assignment');
      assertMayGrant(auth, 'staff.edit', {
        role: assignment.role as RoleKey,
        stationId: assignment.stationId,
      });
      if (assignment.role === 'owner') {
        const owners = await activeOwnerMemberships(tx);
        const otherOwnerRows = await tx
          .select({ id: roleAssignments.id })
          .from(roleAssignments)
          .where(
            and(
              eq(roleAssignments.membershipId, membershipId),
              eq(roleAssignments.role, 'owner'),
              isNull(roleAssignments.revokedAt),
            ),
          );
        // Only the last owner assignment of the last owner is protected.
        if (otherOwnerRows.length === 1 && removesLastOwner(owners, membershipId)) {
          throw new ForbiddenException({
            code: 'LAST_OWNER',
            message: 'The business must keep at least one owner',
          });
        }
      }
      await tx
        .update(roleAssignments)
        .set({ revokedAt: new Date(), revokedBy: auth.userId })
        .where(eq(roleAssignments.id, assignmentId));
      await this.audit.record(tx, actorOf(auth), {
        action: 'role.revoke',
        entityType: 'role_assignment',
        entityId: assignmentId,
        stationId: assignment.stationId,
        before: { membershipId, role: assignment.role, stationId: assignment.stationId },
      });
    });
  }

  /** PLT-06: a manager sets a temporary PIN; the person must change it at next sign-in. */
  async resetPin(auth: TenantAuth, membershipId: string, input: ResetPinInput): Promise<void> {
    assertNotSimplePin(input.temporaryPin);
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const target = await assertMayManage(tx, auth, 'staff.edit', membershipId);
      await assertMayResetPin(tx, auth, membershipId);
      if (target.deactivatedAt) throw new ConflictException('This person is deactivated');
      const values = {
        pinHash: await hashPin(input.temporaryPin),
        mustChange: true,
        setAt: new Date(),
        setBy: auth.userId,
      };
      await tx
        .insert(staffPins)
        .values({ tenantId: auth.tenantId, membershipId, ...values })
        .onConflictDoUpdate({ target: staffPins.membershipId, set: values });
      // A reset also clears every device lock for the person.
      await tx
        .update(pinLockouts)
        .set({ failedCount: 0, lockedAt: null, updatedAt: new Date() })
        .where(eq(pinLockouts.membershipId, membershipId));
      await this.audit.record(tx, actorOf(auth), {
        action: 'pin.reset',
        entityType: 'membership',
        entityId: membershipId,
      });
      // PLT-06 (CTO, 2 Jan 2027): the person is told, in case they did not ask for it.
      const person = (await namesOf(tx, [auth.userId]))(auth.userId);
      await this.notifications.raise(tx, {
        tenantId: auth.tenantId,
        stationId: null,
        type: 'security_notice',
        entityType: 'membership',
        entityId: membershipId,
        dedupeKey: `pin-reset:${membershipId}:${values.setAt.toISOString()}`,
        params: { record: 'pin_reset', ...(person ? { person } : {}) },
        to: [target.userId],
      });
    });
    this.notifications.announce(auth.tenantId);
  }

  /** PLT-05: a manager unlocks a person on one device after five wrong PINs. */
  // PLT-05: unlocking needs staff.edit over the person at that station (CTO decision, 16 Dec 2026).
  async unlockPin(auth: TenantAuth, membershipId: string, input: UnlockPinInput): Promise<void> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      await assertMayManage(tx, auth, 'staff.edit', membershipId);
      const [device] = await tx
        .select({ stationId: devices.stationId })
        .from(devices)
        .where(eq(devices.id, input.deviceId));
      if (!device) throw new NotFoundException('No such device');
      const changed = await tx
        .update(pinLockouts)
        .set({ failedCount: 0, lockedAt: null, updatedAt: new Date() })
        .where(
          and(eq(pinLockouts.membershipId, membershipId), eq(pinLockouts.deviceId, input.deviceId)),
        )
        .returning({ id: pinLockouts.id });
      if (changed.length === 0) throw new NotFoundException('They are not locked on that device');
      await this.audit.record(tx, actorOf(auth), {
        action: 'pin.unlock',
        entityType: 'membership',
        entityId: membershipId,
        stationId: device.stationId,
      });
    });
  }
}
