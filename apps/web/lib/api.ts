// The back office's client for apps/api. The browser calls the API directly with the session cookie
// (CORS with credentials; in staging and production the cookie is shared across *.dipledger.com).
// Every check here is for the user's convenience only: the API checks permissions on every call.
import type { Permission, RoleAssignment, RoleKey } from '@dip-ledger/domain';

export type Fetch = typeof fetch;

export interface Business {
  id: string;
  name: string;
  logo: string | null;
}

export interface Me {
  user: { id: string; name: string; email: string | null } | null;
  activeTenantId: string | null;
  membershipId: string | null;
  businesses: Business[];
  roles: RoleAssignment[];
  permissions: Partial<Record<Permission, 'all' | string[]>>;
}

export interface Station {
  id: string;
  name: string;
}

export interface StaffMember {
  membershipId: string;
  userId: string;
  name: string;
  email: string | null;
  staffNumber: string | null;
  deactivatedAt: string | null;
  roles: { id: string; role: RoleKey; stationId: string | null }[];
}

export interface Invitation {
  id: string;
  email: string | null;
  name: string;
  roles: RoleAssignment[];
  by: 'email' | 'code';
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expiresAt: string;
  createdAt: string;
}

export interface CreatedInvitation {
  id: string;
  expiresAt: string;
  code?: string;
}

export interface AuditEntry {
  seq: string;
  serverAt: string;
  deviceAt: string | null;
  userId: string | null;
  deviceId: string | null;
  stationId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
}

export interface AuditFilters {
  from?: string;
  to?: string;
  userId?: string;
  stationId?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
}

export interface Device {
  id: string;
  name: string;
  stationId: string;
  stationName: string;
  createdAt: string;
  revokedAt: string | null;
  /** DEV-S3: when the device last synced; null if it never has. */
  lastSyncedAt: string | null;
  /** DEV-04: server time minus device time at its last sync, in ms; null until known. */
  clockOffsetMs: number | null;
  /** DEV-10: what the device reported at its last contact; null until it reports. */
  pendingUploads: number | null;
  appVersion: string | null;
  batteryPercent: number | null;
}

/** DEV-09: an upload the server held or refused, for the station's managers. */
export interface AttentionItem {
  id: string;
  deviceId: string;
  deviceName: string;
  stationId: string;
  stationName: string;
  table: string;
  recordId: string;
  status: 'held' | 'rejected';
  code: string | null;
  reason: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  receivedAt: string;
  fromRevokedDevice: boolean;
  /** What the record says. */
  data: Record<string, unknown>;
}

export interface RegistrationCode {
  id: string;
  code: string;
  qrPayload: string;
  stationId: string;
  name: string;
  expiresAt: string;
}

/** The API refused or failed. `code` is the API's machine-readable reason when it gave one. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function errorFrom(response: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  const record = (body ?? {}) as { code?: unknown; message?: unknown };
  const code = typeof record.code === 'string' ? record.code : undefined;
  const raw = Array.isArray(record.message) ? record.message.join('; ') : record.message;
  const message = typeof raw === 'string' && raw ? raw : defaultMessage(response.status);
  return new ApiError(response.status, message, code);
}

function defaultMessage(status: number): string {
  if (status === 401) return 'You are signed out. Sign in again.';
  if (status === 403) return 'You do not have permission to do that.';
  if (status === 404) return 'Not found. It may have been removed.';
  if (status >= 500) return 'Something went wrong on our side. Try again.';
  return 'The request was refused.';
}

/** Builds the audit query string: only the filters that are set, in a stable order. */
export function auditQuery(filters: AuditFilters, format: 'json' | 'csv' = 'json'): string {
  const params = new URLSearchParams();
  for (const key of [
    'from',
    'to',
    'userId',
    'stationId',
    'action',
    'entityType',
    'entityId',
  ] as const) {
    const value = filters[key]?.trim();
    if (value) params.set(key, value);
  }
  if (format === 'csv') params.set('format', 'csv');
  const text = params.toString();
  return text ? `?${text}` : '';
}

export function createApi(baseUrl: string, fetchImpl: Fetch = fetch) {
  const root = baseUrl.replace(/\/+$/, '');

  async function call(method: string, path: string, body?: unknown): Promise<Response> {
    const response = await fetchImpl(`${root}${path}`, {
      method,
      credentials: 'include',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw await errorFrom(response);
    return response;
  }

  async function json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await call(method, path, body);
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  return {
    // PLT-03: password or a 6-digit email code.
    signInWithPassword: (email: string, password: string) =>
      json<unknown>('POST', '/auth/sign-in/email', { email, password }),
    sendEmailCode: (email: string) =>
      json<unknown>('POST', '/auth/email-otp/send-verification-otp', { email, type: 'sign-in' }),
    signInWithCode: (email: string, otp: string) =>
      json<unknown>('POST', '/auth/sign-in/email-otp', { email, otp }),
    signOut: () => json<unknown>('POST', '/auth/sign-out', {}),

    // PLT-08: who am I, and which business is active.
    me: () => json<Me>('GET', '/me'),
    setActiveBusiness: (tenantId: string) =>
      json<unknown>('POST', '/auth/organization/set-active', { organizationId: tenantId }),

    stations: () => json<Station[]>('GET', '/stations'),

    // PLT-04 to PLT-10, ROLE-01 to ROLE-04.
    staff: () => json<StaffMember[]>('GET', '/staff'),
    invitations: () => json<Invitation[]>('GET', '/staff/invitations'),
    invite: (input: { name: string; email?: string; roles: RoleAssignment[] }) =>
      json<CreatedInvitation>('POST', '/staff/invitations', input),
    revokeInvitation: (id: string) => json<void>('POST', `/staff/invitations/${id}/revoke`),
    deactivate: (membershipId: string, reason: string) =>
      json<void>('POST', `/staff/${membershipId}/deactivate`, { reason }),
    // PLT-10: reactivated, not re-invited.
    reactivate: (membershipId: string, reason: string) =>
      json<void>('POST', `/staff/${membershipId}/reactivate`, { reason }),
    assignRole: (membershipId: string, role: RoleAssignment) =>
      json<{ id: string }>('POST', `/staff/${membershipId}/roles`, role),
    revokeRole: (membershipId: string, assignmentId: string) =>
      json<void>('POST', `/staff/${membershipId}/roles/${assignmentId}/revoke`),
    resetPin: (membershipId: string, temporaryPin: string) =>
      json<void>('POST', `/staff/${membershipId}/pin/reset`, { temporaryPin }),
    unlockPin: (membershipId: string, deviceId: string) =>
      json<void>('POST', `/staff/${membershipId}/pin/unlock`, { deviceId }),
    acceptInvitation: (input: { tenantId: string; token: string; password?: string }) =>
      json<unknown>('POST', '/invitations/accept', input),

    // PLT-13.
    audit: (filters: AuditFilters) =>
      json<{ entries: AuditEntry[] }>('GET', `/audit-log${auditQuery(filters)}`),
    auditCsv: async (filters: AuditFilters) =>
      (await call('GET', `/audit-log${auditQuery(filters, 'csv')}`)).text(),

    // DEV-01, DEV-S4.
    devices: () => json<Device[]>('GET', '/devices'),
    createRegistrationCode: (stationId: string, name: string) =>
      json<RegistrationCode>('POST', '/devices/registration-codes', { stationId, name }),
    revokeDevice: (id: string) => json<void>('POST', `/devices/${id}/revoke`),

    // DEV-09.
    syncAttention: () => json<AttentionItem[]>('GET', '/sync/attention'),
    approveHeld: (id: string, reason: string) =>
      json<void>('POST', `/sync/attention/${id}/approve`, reason ? { reason } : {}),
    refuseHeld: (id: string, reason: string) =>
      json<void>('POST', `/sync/attention/${id}/refuse`, { reason }),
  };
}

export type Api = ReturnType<typeof createApi>;
