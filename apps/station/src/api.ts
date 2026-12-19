import {
  APP_UPDATE_REQUIRED,
  APP_VERSION_HEADER,
  DEVICE_REVOKED,
  type RegisteredDevice,
  type SyncToken,
  type SyncUploadEntry,
  type SyncUploadResponse,
} from '@dip-ledger/contracts';
import { APP_VERSION } from './app-version';

// The station app's calls to the API (DEV-01, PLT-05, PLT-06). Every URL comes from configuration.

/** A staff session on this device, as POST /device/sign-in returns it. */
export interface StaffSession {
  token: string;
  expiresAt: string;
  /** DEV-03: named as the creator of what this person records on the device. */
  userId: string;
  staffNumber: string;
  name: string;
  /** PLT-06: the PIN must be changed before anything else. */
  mustChangePin: boolean;
  /** PLT-07: lock after this many idle minutes. */
  idleMinutes: number;
}

/** A refusal from the API, with its machine-readable code when it sent one. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
    /** DEV-12: with APP_UPDATE_REQUIRED, the oldest version that may upload. */
    readonly minimumAppVersion: string | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** No answer at all: offline, or the server is down. */
export class NetworkError extends Error {
  constructor() {
    super('No connection to Dip Ledger. Check the network and try again.');
    this.name = 'NetworkError';
  }
}

export interface StationApi {
  registerDevice(code: string): Promise<RegisteredDevice>;
  signIn(credential: string, staffNumber: string, pin: string): Promise<StaffSession>;
  /** PLT-04: a person invited by code joins on this device, choosing their PIN, and is signed in. */
  redeemInvite(credential: string, code: string, pin: string): Promise<StaffSession>;
  changePin(token: string, currentPin: string, newPin: string): Promise<void>;
  signOut(token: string): Promise<void>;
  /** DEV-02: a PowerSync token for the signed-in staff member, with the plan's features. */
  /** DEV-04: `deviceTime` is the device clock when it asked, for the server to record its offset. */
  syncToken(token: string, deviceTime?: string): Promise<SyncToken>;
  /**
   * DEV-03 / DEV-05: uploads queued changes as the signed-in staff member, or, with only the device
   * credential, a removed device's last upload (DEV-02).
   */
  syncUpload(
    auth: { token: string } | { credential: string },
    entries: SyncUploadEntry[],
  ): Promise<SyncUploadResponse>;
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export function createStationApi(baseUrl: string, fetchImpl: Fetch = fetch): StationApi {
  const call = async (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<Response> => {
    let response: Response;
    try {
      response = await fetchImpl(new URL(path, baseUrl).toString(), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [APP_VERSION_HEADER]: APP_VERSION,
          ...headers,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new NetworkError();
    }
    if (response.ok) return response;
    let code: string | null = null;
    let minimum: string | null = null;
    let message = `Request failed (${response.status})`;
    try {
      const payload = (await response.json()) as {
        code?: unknown;
        message?: unknown;
        minimumAppVersion?: unknown;
      };
      if (typeof payload.code === 'string') code = payload.code;
      if (typeof payload.message === 'string') message = payload.message;
      if (typeof payload.minimumAppVersion === 'string') minimum = payload.minimumAppVersion;
    } catch {
      // Not JSON: keep the generic message.
    }
    throw new ApiError(response.status, code, message, minimum);
  };

  return {
    async registerDevice(code) {
      return (await (await call('/device/register', { code })).json()) as RegisteredDevice;
    },
    async signIn(credential, staffNumber, pin) {
      const response = await call(
        '/device/sign-in',
        { staffNumber, pin },
        { 'x-device-credential': credential },
      );
      return (await response.json()) as StaffSession;
    },
    async redeemInvite(credential, code, pin) {
      const response = await call(
        '/invitations/redeem-code',
        { code, pin },
        { 'x-device-credential': credential },
      );
      return (await response.json()) as StaffSession;
    },
    async changePin(token, currentPin, newPin) {
      await call(
        '/device/change-pin',
        { currentPin, newPin },
        { authorization: `Bearer ${token}` },
      );
    },
    async syncToken(token, deviceTime) {
      const response = await call('/sync/token', deviceTime ? { deviceTime } : {}, {
        authorization: `Bearer ${token}`,
      });
      return (await response.json()) as SyncToken;
    },
    async syncUpload(auth, entries) {
      const headers: Record<string, string> =
        'token' in auth
          ? { authorization: `Bearer ${auth.token}` }
          : { 'x-device-credential': auth.credential };
      const response = await call('/sync/upload', { entries }, headers);
      return (await response.json()) as SyncUploadResponse;
    },
    async signOut(token) {
      // Best effort: the session also ends on the server after 12 hours.
      try {
        await call('/auth/sign-out', {}, { authorization: `Bearer ${token}` });
      } catch {
        // Offline or already ended; the app forgets the token either way.
      }
    },
  };
}

/**
 * DEV-02: calls `onRevoked` (once per refusal) when the API says this device was removed, then
 * rethrows, so the screen that made the call stops as for any other refusal.
 */
export function watchForRevocation(api: StationApi, onRevoked: () => void): StationApi {
  const watched = {} as Record<string, unknown>;
  for (const [name, method] of Object.entries(api) as [
    string,
    (...args: unknown[]) => Promise<unknown>,
  ][]) {
    watched[name] = async (...args: unknown[]) => {
      try {
        return await method(...args);
      } catch (error) {
        if (error instanceof ApiError && error.code === DEVICE_REVOKED) onRevoked();
        throw error;
      }
    };
  }
  return watched as unknown as StationApi;
}

/** DEV-12: the oldest version that may upload, when this error says this build is older; else null. */
export function updateRequiredBy(error: unknown): string | null {
  return error instanceof ApiError && error.code === APP_UPDATE_REQUIRED
    ? error.minimumAppVersion
    : null;
}

/** What to tell the person for a failed call. */
export function messageFor(error: unknown): string {
  if (error instanceof NetworkError) return error.message;
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'WRONG_PIN':
        return 'Wrong staff number or PIN.';
      case 'PIN_LOCKED':
        return 'Too many wrong PINs on this device. Ask a manager to unlock you.';
      case 'NOT_AT_STATION':
        return 'You have no role at this station.';
      case 'REGISTRATION_CODE_INVALID':
        return 'This code is wrong, used or expired. Ask a manager for a new one.';
      case DEVICE_REVOKED:
        return 'A manager removed this device.';
      case 'PLAN_LIMIT_REACHED':
        return error.message;
      default:
        if (error.status === 401) return 'This device is not registered. Ask a manager.';
        return error.message;
    }
  }
  return 'Something went wrong. Try again.';
}
