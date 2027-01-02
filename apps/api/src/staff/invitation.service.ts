import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { hashPassword } from 'better-auth/crypto';
import {
  accounts,
  and,
  desc,
  eq,
  gt,
  invitations,
  memberships,
  roleAssignments,
  staffPins,
  type TenantDatabase,
  type TenantTx,
  users,
  sql,
} from '@dip-ledger/db';
import {
  assignmentProblem,
  INVITATION_TTL_SECONDS,
  isInviteCode,
  stationsWithPermission,
  type RoleAssignment,
} from '@dip-ledger/domain';
import type {
  AcceptInvitationInput,
  CreateInvitationInput,
  RedeemInviteCodeInput,
} from '@dip-ledger/contracts';
import { TENANT_DATABASE } from '../database/database.module.js';
import { AuditService } from '../audit/audit.service.js';
import { EntitlementService } from '../auth/entitlement.service.js';
import { MailService, NO_EMAIL_DOMAIN } from '../mail/mail.service.js';
import type { TenantAuth } from '../common/http.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { fillNumbers, readNumbers } from '../contact/contact-numbers.js';
import { assertUncommonPassword } from '../auth/common-passwords.js';
import { hashInviteCode, hashPin, randomInviteCode, randomToken, sha256 } from '../auth/tokens.js';
import {
  DeviceService,
  type DeviceCredential,
  type DeviceSession,
} from '../device/device.service.js';
import {
  activeAssignments,
  actorOf,
  assertMayGrant,
  assertNotSimplePin,
  assertStationExists,
  nextStaffNumber,
  tenantContext,
  permissionsAt,
} from './staff-access.js';

export interface CreatedInvitation {
  id: string;
  expiresAt: string;
  /** PLT-04: only for an invitation without email; shown once, as text and as a QR code. */
  code?: string;
}

/** PLT-04: invitations by email link or by code, expiring after 7 days, revocable. */
@Injectable()
export class InvitationService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
    private readonly mail: MailService,
    private readonly devices: DeviceService,
    private readonly limits: RateLimiter,
  ) {}

  async create(auth: TenantAuth, input: CreateInvitationInput): Promise<CreatedInvitation> {
    const roles = dedupe(input.roles);
    for (const role of roles) {
      const problem = assignmentProblem(role);
      if (problem) throw new BadRequestException(problem);
      assertMayGrant(auth, 'staff.invite', role);
    }
    // ONB-03: Dip Ledger calls a station's manager, so their invitation needs a number.
    const numbers = readNumbers(input, {
      phoneNeeded: roles.some(({ role }) => role === 'station_manager'),
    });
    if (input.email) await this.limits.perInbox('invitation', auth.tenantId, input.email);
    const token = input.email ? randomToken() : null;
    const code = input.email ? null : randomInviteCode();

    const created = await this.db.withTenant(tenantContext(auth), async (tx) => {
      for (const role of roles) await assertStationExists(tx, role.stationId);
      // BR-SUB-04: pending invitations count towards the plan's user limit.
      await this.entitlements.assertWithinLimit(tx, 'users');
      const [row] = await tx
        .insert(invitations)
        .values({
          tenantId: auth.tenantId,
          email: input.email?.toLowerCase() ?? null,
          name: input.name,
          ...numbers,
          roles,
          tokenHash: token ? sha256(token) : null,
          codeHash: code ? hashInviteCode(code) : null,
          expiresAt: new Date(Date.now() + INVITATION_TTL_SECONDS * 1000),
          inviterId: auth.userId,
        })
        .returning({ id: invitations.id, expiresAt: invitations.expiresAt });
      if (!row) throw new Error('Invitation insert returned nothing');
      const [tenant] = await tx
        .execute<{ name: string }>(sql`SELECT name FROM tenants`)
        .then((r) => r.rows);
      await this.audit.record(tx, actorOf(auth), {
        action: 'staff.invite',
        entityType: 'invitation',
        entityId: row.id,
        stationId: roles.find((r) => r.stationId)?.stationId ?? null,
        after: {
          email: input.email ?? null,
          name: input.name,
          roles,
          by: input.email ? 'email' : 'code',
        },
      });
      return { ...row, tenantName: tenant?.name ?? 'Dip Ledger' };
    });

    if (input.email && token) {
      const link = new URL('/invitations/accept', process.env.APP_URL ?? 'http://localhost:3000');
      link.searchParams.set('tenant', auth.tenantId);
      link.searchParams.set('token', token);
      await this.mail.send({
        to: input.email,
        subject: `You're invited to ${created.tenantName} on Dip Ledger`,
        text:
          `Hello ${input.name},\n\nYou have been invited to join ${created.tenantName} on Dip Ledger. ` +
          `Accept the invitation here:\n\n${link.toString()}\n\nThe link expires in 7 days.`,
      });
    }
    return {
      id: created.id,
      expiresAt: created.expiresAt.toISOString(),
      ...(code ? { code } : {}),
    };
  }

  async list(auth: TenantAuth) {
    const where = stationsWithPermission(auth.assignments, 'staff.invite');
    const rows = await this.db.withTenant(tenantContext(auth), (tx) =>
      tx.select().from(invitations).orderBy(desc(invitations.createdAt)),
    );
    const now = Date.now();
    return rows
      .filter(
        (row) =>
          where === 'all' ||
          row.roles.every((r) => r.stationId !== null && where.includes(r.stationId)),
      )
      .map((row) => ({
        id: row.id,
        email: row.email,
        name: row.name,
        roles: row.roles,
        by: row.email ? 'email' : 'code',
        status: row.status === 'pending' && row.expiresAt.getTime() <= now ? 'expired' : row.status,
        expiresAt: row.expiresAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
      }));
  }

  async revoke(auth: TenantAuth, invitationId: string): Promise<void> {
    await this.db.withTenant(tenantContext(auth), async (tx) => {
      const [row] = await tx.select().from(invitations).where(eq(invitations.id, invitationId));
      if (!row) throw new NotFoundException('No such invitation');
      for (const role of row.roles) assertMayGrant(auth, 'staff.invite', role as RoleAssignment);
      if (row.status !== 'pending')
        throw new ConflictException(`The invitation is already ${row.status}`);
      await tx
        .update(invitations)
        .set({
          status: 'revoked',
          revokedAt: new Date(),
          revokedBy: auth.userId,
          phone: null,
          whatsapp: null,
        })
        .where(eq(invitations.id, row.id));
      await this.audit.record(tx, actorOf(auth), {
        action: 'staff.invite.revoke',
        entityType: 'invitation',
        entityId: row.id,
        before: { status: row.status },
        after: { status: 'revoked' },
      });
    });
  }

  /**
   * PLT-04: accepting an email invitation. The link proves the email address. A person new to Dip
   * Ledger sets a password; someone who already has an account just gains the membership (PLT-08).
   */
  async accept(
    input: AcceptInvitationInput,
  ): Promise<{ membershipId: string; staffNumber: string }> {
    return this.db.withTenant({ tenantId: input.tenantId, userId: null }, async (tx) => {
      const invitation = await this.pending(tx, eq(invitations.tokenHash, sha256(input.token)));
      if (!invitation.email) throw new NotFoundException('No such invitation');

      const [existing] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(sql`lower(${users.email})`, invitation.email.toLowerCase()));
      let userId = existing?.id;
      if (!userId) {
        if (!input.password) {
          throw new BadRequestException({
            code: 'PASSWORD_REQUIRED',
            message: 'Choose a password',
          });
        }
        assertUncommonPassword(input.password);
        userId = randomUUID();
        await tx.insert(users).values({
          id: userId,
          name: invitation.name ?? invitation.email,
          email: invitation.email,
          emailVerified: true,
        });
        await tx.insert(accounts).values({
          accountId: userId,
          providerId: 'credential',
          userId,
          password: await hashPassword(input.password),
        });
      }
      return this.join(tx, invitation, userId, null);
    });
  }

  /**
   * PLT-04 / PLT-05: a person without email types the invite code on a registered device and chooses
   * a PIN. They get an account with a reserved address that is never mailed (ADR 0002), a staff
   * number, and a device session.
   */
  async redeemCode(
    credential: DeviceCredential,
    input: RedeemInviteCodeInput,
    userAgent?: string,
  ): Promise<DeviceSession> {
    if (!isInviteCode(input.code)) throw new NotFoundException('No such invitation');
    assertNotSimplePin(input.pin);
    return this.db.withTenant({ tenantId: credential.tenantId, userId: null }, async (tx) => {
      const device = await this.devices.assertDevice(tx, credential);
      const invitation = await this.pending(
        tx,
        eq(invitations.codeHash, hashInviteCode(input.code)),
      );
      const userId = randomUUID();
      const name = invitation.name ?? 'Staff member';
      await tx.insert(users).values({ id: userId, name, email: `${userId}@${NO_EMAIL_DOMAIN}` });
      const joined = await this.join(tx, invitation, userId, device.id);
      await tx.insert(staffPins).values({
        tenantId: credential.tenantId,
        membershipId: joined.membershipId,
        pinHash: await hashPin(input.pin),
        setBy: userId,
      });
      const session = await this.devices.createSession(tx, {
        userId,
        tenantId: credential.tenantId,
        deviceId: device.id,
        userAgent,
      });
      const [tenant] = await tx
        .execute<{ idle: number }>(sql`SELECT device_idle_minutes AS idle FROM tenants`)
        .then((r) => r.rows);
      return {
        ...session,
        userId,
        staffNumber: joined.staffNumber,
        name,
        mustChangePin: false,
        pinTooSimple: false,
        idleMinutes: tenant?.idle ?? 5,
        permissions: permissionsAt(
          await activeAssignments(tx, joined.membershipId),
          device.stationId,
        ),
      };
    });
  }

  private async pending(tx: TenantTx, match: ReturnType<typeof eq>) {
    const [invitation] = await tx
      .select()
      .from(invitations)
      .where(and(match, eq(invitations.status, 'pending'), gt(invitations.expiresAt, new Date())))
      // Used twice at the same moment, it counts once: the second waits here and then finds it used.
      .for('update');
    // Expired, revoked, used and unknown look the same to the caller.
    if (!invitation) throw new NotFoundException('This invitation is no longer valid');
    return invitation;
  }

  private async join(
    tx: TenantTx,
    invitation: typeof invitations.$inferSelect,
    userId: string,
    deviceId: string | null,
  ): Promise<{ membershipId: string; staffNumber: string }> {
    const [already] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(eq(memberships.userId, userId));
    // PLT-04: a deactivated person is reactivated, not re-invited (CTO decision, 16 Dec 2026), so an invitation for an
    // existing member, active or not, is refused.
    if (already) throw new ConflictException('This person is already a member of the business');

    // BR-SUB-04: this invitation is already counted in usage, so it may complete at the limit.
    await this.entitlements.assertWithinLimit(tx, 'users', 0n);

    await fillNumbers(tx, userId, invitation);
    const staffNumber = await nextStaffNumber(tx);
    const [membership] = await tx
      .insert(memberships)
      .values({ tenantId: invitation.tenantId, userId, staffNumber })
      .returning({ id: memberships.id });
    if (!membership) throw new Error('Membership insert returned nothing');
    for (const role of invitation.roles) {
      await tx.insert(roleAssignments).values({
        tenantId: invitation.tenantId,
        membershipId: membership.id,
        role: role.role,
        stationId: role.stationId,
        createdBy: invitation.inviterId,
      });
    }
    await tx
      .update(invitations)
      .set({
        status: 'accepted',
        acceptedAt: new Date(),
        acceptedMembershipId: membership.id,
        phone: null,
        whatsapp: null,
      })
      .where(eq(invitations.id, invitation.id));
    await this.audit.record(
      tx,
      { tenantId: invitation.tenantId, userId, deviceId },
      {
        action: 'staff.invite.accept',
        entityType: 'membership',
        entityId: membership.id,
        after: { staffNumber, roles: invitation.roles },
      },
    );
    return { membershipId: membership.id, staffNumber };
  }
}

function dedupe(roles: readonly RoleAssignment[]): RoleAssignment[] {
  const seen = new Map<string, RoleAssignment>();
  for (const role of roles) seen.set(`${role.role}:${role.stationId ?? ''}`, role);
  return [...seen.values()];
}
