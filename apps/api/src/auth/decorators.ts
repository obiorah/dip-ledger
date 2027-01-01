import {
  applyDecorators,
  createParamDecorator,
  SetMetadata,
  type ExecutionContext,
} from '@nestjs/common';
import type { FeatureKey, Permission } from '@dip-ledger/domain';
import type { ApiRequest, RequestAuth, TenantAuth } from '../common/http.js';

// Route metadata read by the global guards (ROLE-02). Every route is checked unless it says otherwise:
// no decorator means "signed in, with an active tenant".

export const IS_PUBLIC = 'dl:public';
export const USER_SCOPED = 'dl:user-scoped';
export const DEVICE_PIN_CHANGE = 'dl:device-pin-change';
export const DEVICE_CREDENTIAL_ALLOWED = 'dl:device-credential-allowed';
export const REQUIRED_PERMISSION = 'dl:permission';
export const COMPANY_WIDE = 'dl:company-wide';
export const REQUIRED_ENTITLEMENT = 'dl:entitlement';

/** No session needed. Say in the route registry why the route serves no tenant data. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Signed in, but no tenant needed (PLT-08: before the user picks a business). */
export const UserScoped = () => SetMetadata(USER_SCOPED, true);

/** PLT-06: reachable by a device session whose PIN must be changed first. */
export const AllowedBeforePinChange = () => SetMetadata(DEVICE_PIN_CHANGE, true);

/**
 * A device that proves its credential may call this route without a session. DEV-02: a removed
 * device (its sessions ended when it was removed); the route reads request.revokedDevice. DEV-06
 * (ADR 0010): a live device while nobody is signed in on it; the route reads
 * request.credentialDevice. Any other caller needs a session as usual.
 */
export const AllowsDeviceCredential = () => SetMetadata(DEVICE_CREDENTIAL_ALLOWED, true);

/**
 * ROLE-02: the caller must hold the permission somewhere in the tenant. A route acting on one
 * station also checks that station in its service, with effectiveGrant.
 */
export const RequirePermission = (permission: Permission) =>
  SetMetadata(REQUIRED_PERMISSION, permission);

/**
 * ROLE-02: for what every station of the business shares, such as its suppliers: the caller must hold the permission for
 * the whole business. Holding it at one station is not enough.
 */
export const RequireCompanyPermission = (permission: Permission) =>
  applyDecorators(RequirePermission(permission), SetMetadata(COMPANY_WIDE, true));

/** BIL-08: the tenant's plan must include the feature. */
/** One feature, or a list of which any one is enough (EXP1-01: forecourt.shifts or mart.pos). */
export const RequireEntitlement = (feature: FeatureKey | readonly FeatureKey[]) =>
  SetMetadata(REQUIRED_ENTITLEMENT, feature);

/** The caller, as AuthGuard resolved it. */
export const CurrentAuth = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const auth = context.switchToHttp().getRequest<ApiRequest>().auth;
  if (!auth) throw new Error('CurrentAuth used on a route without AuthGuard');
  return auth satisfies RequestAuth;
});

/** The caller on a tenant route; AuthGuard has already refused requests without a tenant. */
export const TenantCaller = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const auth = context.switchToHttp().getRequest<ApiRequest>().auth;
  if (!auth?.tenantId || !auth.membershipId)
    throw new Error('TenantCaller used on a non-tenant route');
  return auth as TenantAuth;
});
