import { Controller, Get, Inject } from '@nestjs/common';
import {
  and,
  eq,
  isNull,
  memberships,
  sampleRemovals,
  sampleTenants,
  tenants,
  users,
  type TenantDatabase,
} from '@dip-ledger/db';
import { PERMISSIONS, stationsWithPermission, SUPPORT_NAME } from '@dip-ledger/domain';
import { TENANT_DATABASE } from '../database/database.module.js';
import type { RequestAuth } from '../common/http.js';
import { NO_EMAIL_DOMAIN } from '../mail/mail.service.js';
import { CurrentAuth, UserScoped } from './decorators.js';

/**
 * Who am I, which businesses can I switch to, and what may I do in the active one (PLT-08, ROLE-06).
 * The web uses `permissions` to hide what the user can't do; the server still checks every call.
 */
@Controller('me')
export class MeController {
  constructor(@Inject(TENANT_DATABASE) private readonly db: TenantDatabase) {}

  @Get()
  @UserScoped()
  async me(@CurrentAuth() auth: RequestAuth) {
    if (auth.support && auth.tenantId) return this.support(auth, auth.tenantId, auth.support);
    // No tenant set: the policies show only this user's own active memberships and their tenants.
    const { user, businesses } = await this.db.withUser(auth.userId, async (tx) => {
      const [user] = await tx
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(eq(users.id, auth.userId));
      const businesses = await tx
        .select({
          id: tenants.id,
          name: tenants.name,
          logo: tenants.logo,
          // ONB-05: the business it is a sample for.
          sampleOf: sampleTenants.realTenantId,
        })
        .from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .leftJoin(sampleTenants, eq(sampleTenants.tenantId, tenants.id))
        .leftJoin(sampleRemovals, eq(sampleRemovals.sampleId, tenants.id))
        .where(
          and(
            eq(memberships.userId, auth.userId),
            isNull(memberships.deactivatedAt),
            // One that is being erased is gone for its owner from the moment they asked.
            isNull(sampleRemovals.sampleId),
          ),
        );
      return { user, businesses };
    });
    return {
      user: user && {
        ...user,
        email: user.email.endsWith(`@${NO_EMAIL_DOMAIN}`) ? null : user.email,
      },
      activeTenantId: auth.tenantId,
      membershipId: auth.membershipId,
      deviceId: auth.deviceId,
      businesses,
      roles: auth.assignments,
      permissions: permissionsOf(auth),
    };
  }

  /** ADM-06: a platform admin in this one business. */
  private async support(
    auth: RequestAuth,
    tenantId: string,
    { email, until, mayWrite }: NonNullable<RequestAuth['support']>,
  ) {
    const businesses = await this.db.withTenant({ tenantId, userId: null }, (tx) =>
      tx.select({ id: tenants.id, name: tenants.name, logo: tenants.logo }).from(tenants),
    );
    return {
      user: { id: auth.userId, name: SUPPORT_NAME, email },
      activeTenantId: tenantId,
      membershipId: auth.membershipId,
      deviceId: null,
      businesses,
      roles: auth.assignments,
      permissions: permissionsOf(auth),
      support: { until: until.toISOString(), mayWrite },
    };
  }
}

const permissionsOf = (auth: RequestAuth) =>
  Object.fromEntries(
    PERMISSIONS.map(
      (permission) => [permission, stationsWithPermission(auth.assignments, permission)] as const,
    ).filter(([, where]) => where === 'all' || where.length > 0),
  );
