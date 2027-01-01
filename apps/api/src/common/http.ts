import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestException } from '@nestjs/common';
import type { RoleAssignment } from '@dip-ledger/domain';

/** Who is calling, resolved by AuthGuard from the session (PLT-08, PLT-09). */
export interface RequestAuth {
  userId: string;
  sessionToken: string;
  sessionId: string;
  /** The session's active tenant; null until the user picks one. */
  tenantId: string | null;
  /** Set for a shared-device session (PLT-05). */
  deviceId: string | null;
  /** The caller's active membership in tenantId; null when no tenant is active. */
  membershipId: string | null;
  /** Active role assignments in tenantId (PLT-09). Empty when no tenant is active. */
  assignments: RoleAssignment[];
  /** ADM-06: a platform admin looking in with the owner's consent, and not a person of the business. */
  support?: { email: string; until: Date; mayWrite: boolean };
}

/** A request with an active tenant, as tenant routes receive it. */
export interface TenantAuth extends RequestAuth {
  tenantId: string;
  membershipId: string;
}

/** DEV-02: a removed device calling a route marked @AllowsDeviceCredential, with its credential proved. */
export interface RevokedDevice {
  tenantId: string;
  deviceId: string;
  stationId: string;
  revokedAt: Date;
}

/**
 * DEV-06 (ADR 0010): a live device calling a route marked @AllowsDeviceCredential with its credential
 * proved and no session: nobody is signed in on it.
 */
export interface CredentialDevice {
  tenantId: string;
  deviceId: string;
  stationId: string;
}

export interface ApiRequest extends IncomingMessage {
  originalUrl: string;
  body?: unknown;
  query: Record<string, unknown>;
  params: Record<string, string>;
  auth?: RequestAuth;
  revokedDevice?: RevokedDevice;
  credentialDevice?: CredentialDevice;
}

export type ApiResponse = ServerResponse;

/** Node's header object as a fetch Headers, for Better Auth. */
export function toHeaders(headers: IncomingHttpHeaders): Headers {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) result.append(name, item);
    else result.set(name, value);
  }
  return result;
}

/** Validates input against a contracts schema; a failure is a 400 listing the problems. */
export interface Schema<T> {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
}

export function parse<T>(schema: Schema<T>, value: unknown): T {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  throw new BadRequestException({
    message: 'Invalid request',
    issues: result.error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    })),
  });
}
