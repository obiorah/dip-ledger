import { Controller, Get, Inject } from '@nestjs/common';
import { and, eq, isNull, memberships, tenants, users, type TenantDatabase } from '@dip-ledger/db';
import { PERMISSIONS, stationsWithPermission } from '@dip-ledger/domain';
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
    // No tenant set: the policies show only this user's own active memberships and their tenants.
    const { user, businesses } = await this.db.withUser(auth.userId, async (tx) => {
      const [user] = await tx
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(eq(users.id, auth.userId));
      const businesses = await tx
        .select({ id: tenants.id, name: tenants.name, logo: tenants.logo })
        .from(memberships)
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(and(eq(memberships.userId, auth.userId), isNull(memberships.deactivatedAt)));
      return { user, businesses };
    });
    const permissions = Object.fromEntries(
      PERMISSIONS.map(
        (permission) => [permission, stationsWithPermission(auth.assignments, permission)] as const,
      ).filter(([, where]) => where === 'all' || where.length > 0),
    );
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
      permissions,
    };
  }
}
