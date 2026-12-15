import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  and,
  devices,
  eq,
  isNull,
  memberships,
  roleAssignments,
  staffPins,
  type TenantDatabase,
} from '@dip-ledger/db';
import { ROLE_KEYS, type RoleAssignment, type RoleKey } from '@dip-ledger/domain';
import { TENANT_DATABASE } from '../database/database.module.js';
import { toHeaders, type ApiRequest, type RequestAuth } from '../common/http.js';
import { AUTH } from './auth.tokens.js';
import type { Auth } from './auth.config.js';
import { DEVICE_PIN_CHANGE, IS_PUBLIC, USER_SCOPED } from './decorators.js';

/** The session fields we read. Better Auth returns the plugin's name for the active tenant. */
interface SessionFields {
  token: string;
  activeOrganizationId?: string | null;
  deviceId?: string | null;
}

/**
 * ROLE-02: runs first on every route. Resolves the session (cookie or bearer token), then, inside the
 * session's active tenant, the caller's membership and role assignments. Nothing is cached: a
 * deactivation or a role change applies on the very next request (PLT-10, ROLE-05).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const flag = (key: string) =>
      this.reflector.getAllAndOverride<boolean | undefined>(key, [
        context.getHandler(),
        context.getClass(),
      ]) === true;
    if (flag(IS_PUBLIC)) return true;

    const request = context.switchToHttp().getRequest<ApiRequest>();
    const found = await this.db.withUser(null, () =>
      this.auth.api.getSession({ headers: toHeaders(request.headers) }),
    );
    if (!found) throw new UnauthorizedException('Sign in first');

    const session = found.session as unknown as SessionFields;
    const userId = found.user.id;
    const base: RequestAuth = {
      userId,
      sessionToken: session.token,
      tenantId: null,
      deviceId: session.deviceId ?? null,
      membershipId: null,
      assignments: [],
    };
    const tenantId = session.activeOrganizationId ?? null;

    const loaded = tenantId ? await this.loadTenantAccess(tenantId, userId, base.deviceId) : null;
    if (loaded?.deviceRevoked) throw new UnauthorizedException('This device has been removed');

    if (!loaded?.membershipId) {
      // PLT-08: no business chosen yet, or the chosen one no longer has this person (PLT-10).
      if (flag(USER_SCOPED)) {
        request.auth = base;
        return true;
      }
      throw new ForbiddenException({
        code: 'NO_ACTIVE_TENANT',
        message: 'Choose a business first',
      });
    }

    // PLT-06: after a manager's reset, a device session can only change the PIN.
    if (loaded.mustChangePin && !flag(DEVICE_PIN_CHANGE)) {
      throw new ForbiddenException({
        code: 'PIN_CHANGE_REQUIRED',
        message: 'Choose a new PIN first',
      });
    }

    request.auth = {
      ...base,
      tenantId,
      membershipId: loaded.membershipId,
      assignments: loaded.assignments,
    };
    return true;
  }

  private loadTenantAccess(tenantId: string, userId: string, deviceId: string | null) {
    return this.db.withTenant({ tenantId, userId }, async (tx) => {
      const [membership] = await tx
        .select({ id: memberships.id })
        .from(memberships)
        .where(and(eq(memberships.userId, userId), isNull(memberships.deactivatedAt)));
      if (!membership)
        return { membershipId: null, assignments: [], deviceRevoked: false, mustChangePin: false };

      const rows = await tx
        .select({ role: roleAssignments.role, stationId: roleAssignments.stationId })
        .from(roleAssignments)
        .where(
          and(eq(roleAssignments.membershipId, membership.id), isNull(roleAssignments.revokedAt)),
        );
      const assignments: RoleAssignment[] = rows
        .filter((row): row is { role: RoleKey; stationId: string | null } =>
          (ROLE_KEYS as readonly string[]).includes(row.role),
        )
        .map((row) => ({ role: row.role, stationId: row.stationId }));

      let deviceRevoked = false;
      let mustChangePin = false;
      if (deviceId) {
        const [device] = await tx
          .select({ revokedAt: devices.revokedAt })
          .from(devices)
          .where(eq(devices.id, deviceId));
        deviceRevoked = !device || device.revokedAt !== null;
        const [pin] = await tx
          .select({ mustChange: staffPins.mustChange })
          .from(staffPins)
          .where(eq(staffPins.membershipId, membership.id));
        mustChangePin = pin?.mustChange ?? false;
      }
      return { membershipId: membership.id, assignments, deviceRevoked, mustChangePin };
    });
  }
}
