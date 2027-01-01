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
import {
  toHeaders,
  type ApiRequest,
  type CredentialDevice,
  type RequestAuth,
  type RevokedDevice,
} from '../common/http.js';
import {
  DEVICE_CREDENTIAL_HEADER,
  deviceCredentialFrom,
  deviceRevoked,
  findDevice,
} from '../device/device.service.js';
import { SupportAccess } from '../platform/support-access.js';
import { AUTH } from './auth.tokens.js';
import type { Auth } from './auth.config.js';
import {
  DEVICE_CREDENTIAL_ALLOWED,
  DEVICE_PIN_CHANGE,
  IS_PUBLIC,
  USER_SCOPED,
} from './decorators.js';

/** The session fields we read. Better Auth returns the plugin's name for the active tenant. */
interface SessionFields {
  id: string;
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
    private readonly support: SupportAccess,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const flag = (key: string) =>
      this.reflector.getAllAndOverride<boolean | undefined>(key, [
        context.getHandler(),
        context.getClass(),
      ]) === true;
    if (flag(IS_PUBLIC)) return true;

    const request = context.switchToHttp().getRequest<ApiRequest>();
    // ADM-06: before any session of this browser's own.
    const support = await this.support.enter(request);
    if (support) {
      request.auth = support;
      return true;
    }
    const device = flag(DEVICE_CREDENTIAL_ALLOWED) ? await this.credentialDevice(request) : null;
    if (device && isRevoked(device)) {
      request.revokedDevice = device;
      return true;
    }
    const found = await this.db.withUser(null, () =>
      this.auth.api.getSession({ headers: toHeaders(request.headers) }),
    );
    if (!found) {
      // DEV-06 (ADR 0010): a live device's credential stands in only while nobody is signed in; a
      // signed-in phone also sends it, and then uploads as that person.
      if (device) {
        request.credentialDevice = device;
        return true;
      }
      throw new UnauthorizedException('Sign in first');
    }

    const session = found.session as unknown as SessionFields;
    const userId = found.user.id;
    const base: RequestAuth = {
      userId,
      sessionToken: session.token,
      sessionId: session.id,
      tenantId: null,
      deviceId: session.deviceId ?? null,
      membershipId: null,
      assignments: [],
    };
    const tenantId = session.activeOrganizationId ?? null;

    const loaded = tenantId ? await this.loadTenantAccess(tenantId, userId, base.deviceId) : null;
    // DEV-02: a removed device's session gets the code the app wipes itself on.
    if (loaded?.deviceRevoked) throw deviceRevoked();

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

  /**
   * The device the request's credential proves, if it names one: removed (DEV-02) or live (DEV-06,
   * ADR 0010). Null without a credential, or when it names no device of its tenant or the secret is
   * wrong; the request then needs a session like any other.
   */
  private async credentialDevice(
    request: ApiRequest,
  ): Promise<RevokedDevice | CredentialDevice | null> {
    if (!request.headers[DEVICE_CREDENTIAL_HEADER]) return null;
    const credential = deviceCredentialFrom(request);
    const device = await this.db.withTenant({ tenantId: credential.tenantId, userId: null }, (tx) =>
      findDevice(tx, credential),
    );
    if (!device) return null;
    const found = {
      tenantId: credential.tenantId,
      deviceId: device.id,
      stationId: device.stationId,
    };
    return device.revokedAt ? { ...found, revokedAt: device.revokedAt } : found;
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

function isRevoked(device: RevokedDevice | CredentialDevice): device is RevokedDevice {
  return 'revokedAt' in device;
}
