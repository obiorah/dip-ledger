import {
  ForbiddenException,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { TenantDatabase } from '@dip-ledger/db';
import {
  effectiveGrant,
  stationsWithPermission,
  type FeatureKey,
  type Permission,
} from '@dip-ledger/domain';
import type { ApiRequest } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { COMPANY_WIDE, REQUIRED_ENTITLEMENT, REQUIRED_PERMISSION } from './decorators.js';
import { EntitlementService, notInPlan } from './entitlement.service.js';

/**
 * ROLE-02: refuses a route marked @RequirePermission unless the caller holds the permission at some
 * station or company-wide. Per-station checks are the service's, with effectiveGrant.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const permission = this.reflector.getAllAndOverride<Permission | undefined>(
      REQUIRED_PERMISSION,
      [context.getHandler(), context.getClass()],
    );
    if (!permission) return true;
    const auth = context.switchToHttp().getRequest<ApiRequest>().auth;
    const company = this.reflector.getAllAndOverride<boolean | undefined>(COMPANY_WIDE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (company && auth?.tenantId) {
      if (effectiveGrant(auth.assignments, permission, null)) return true;
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: `Missing permission ${permission} for the whole business`,
      });
    }
    const where = auth?.tenantId ? stationsWithPermission(auth.assignments, permission) : [];
    if (where === 'all' || where.length > 0) return true;
    throw new ForbiddenException({
      code: 'PERMISSION_DENIED',
      message: `Missing permission ${permission}`,
    });
  }
}

const READS = new Set(['GET', 'HEAD']);

/** BIL-08: refuses a route marked @RequireEntitlement when the tenant's plan lacks the feature. */
@Injectable()
export class EntitlementGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly entitlements: EntitlementService,
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const feature = this.reflector.getAllAndOverride<
      FeatureKey | readonly FeatureKey[] | undefined
    >(REQUIRED_ENTITLEMENT, [context.getHandler(), context.getClass()]);
    if (!feature) return true;
    const features: readonly FeatureKey[] = typeof feature === 'string' ? [feature] : feature;
    const request = context.switchToHttp().getRequest<ApiRequest>();
    const auth = request.auth;
    if (!auth?.tenantId) throw new ForbiddenException({ code: 'NO_ACTIVE_TENANT' });
    const caller = { tenantId: auth.tenantId, userId: auth.userId };
    const current = await this.db.withTenant(caller, (tx) => this.entitlements.load(tx));
    if (features.some((each) => current.entitlements.features[each])) return true;
    // BR-SUB-09: a feature the business had and lost is read-only: what it recorded can be seen and exported.
    if (
      READS.has(request.method ?? '') &&
      (await this.db.withTenant(caller, (tx) =>
        this.entitlements.readable(tx, current.entitlements, features),
      ))
    )
      return true;
    throw notInPlan(features);
  }
}
