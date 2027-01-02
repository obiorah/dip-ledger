import {
  APP_UPDATE_REQUIRED,
  APP_VERSION_HEADER,
  DEVICE_REVOKED,
  documentUpload,
  receiptForReturn,
  recentGoodsReceipts,
  shiftDay,
  shiftSales,
  transferTargets,
  type Announcement,
  type DeviceStatus,
  type StoredAnswer,
  type DocumentInput,
  type DocumentUpload,
  type ReceiptForReturnAnswer,
  type RecentGoodsReceipts,
  type RegisteredDevice,
  type ShiftDay,
  type ShiftSales,
  type SyncDecisions,
  type SyncToken,
  type SyncUploadEntry,
  type SyncUploadResponse,
  type TransferTargets,
} from '@dip-ledger/contracts';
import { APP_VERSION } from './app-version';
import { t } from './i18n';

// The station app's calls to the API (DEV-01, PLT-05, PLT-06). Every URL comes from configuration.

/**
 * BR-SUB-03: what this build acts on, sent with every token request. The server refuses a shift or till opened after
 * it told a device that says 'read_only' here, so it stays true only while the app stops them itself.
 */
const UNDERSTANDS = ['read_only'];

/** A staff session on this device, as POST /device/sign-in returns it. */
export interface StaffSession {
  /** DEV-07: empty while signed in offline, until the server has confirmed the sign-in. */
  token: string;
  expiresAt: string;
  /** DEV-07: the server's time at the sign-in. Missing from an older server, and offline. */
  serverTime?: string;
  /** DEV-03: named as the creator of what this person records on the device. */
  userId: string;
  staffNumber: string;
  name: string;
  /** PLT-06: the PIN must be changed before anything else. */
  mustChangePin: boolean;
  /** PLT-05: this PIN is too easy to guess, so another is asked for now. Missing from an older server, and offline. */
  pinTooSimple?: boolean;
  /** PLT-07: lock after this many idle minutes. */
  idleMinutes: number;
  /** What they may do at this station; the server checks again. Missing from an older server. */
  permissions?: readonly string[];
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

/** No answer at all: offline, the server is down, or no full answer within the time limit. */
export class NetworkError extends Error {
  constructor() {
    super(t('error.network'));
    this.name = 'NetworkError';
  }
}

/** DEV-07: someone cannot sign in or go on without the server. The message is for that person. */
export class OfflineSignInError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OfflineSignInError';
  }
}

/** Decision (CTO, 19 Dec 2026; DEV-07): every call to the API gets 20 seconds, answer included. */
export const API_TIMEOUT_MS = 20_000;

/**
 * DEV-07: the server was not reached: no answer, or only a gateway's word that the API behind it is
 * down. Anything else is the server's own decision and is never overridden on the device.
 */
export function serverUnreachable(error: unknown): boolean {
  return (
    error instanceof NetworkError ||
    (error instanceof ApiError && error.status >= 502 && error.status <= 504)
  );
}

export interface StationApi {
  registerDevice(code: string): Promise<RegisteredDevice>;
  /** DEV-07: `failedOffline` is the wrong PINs typed for this person while offline, not yet reported. */
  signIn(
    credential: string,
    staffNumber: string,
    pin: string,
    failedOffline?: number,
  ): Promise<StaffSession>;
  /** PLT-04: a person invited by code joins on this device, choosing their PIN, and is signed in. */
  redeemInvite(credential: string, code: string, pin: string): Promise<StaffSession>;
  changePin(token: string, currentPin: string, newPin: string): Promise<void>;
  signOut(token: string): Promise<void>;
  /** DEV-02: a PowerSync token for the signed-in staff member, with the plan's features. */
  /**
   * DEV-04: `deviceTime` is the device clock when it asked, for the server to record its offset.
   * DEV-10: `status` is shown to the manager on the web. BR-SUB-03: `stored` is what this device kept of the last answer.
   */
  syncToken(
    token: string,
    deviceTime?: string,
    status?: DeviceStatus,
    stored?: StoredAnswer,
  ): Promise<SyncToken>;
  /** ADM-08: what Dip Ledger tells this business now, newest first. */
  announcements(token: string): Promise<Announcement[]>;
  /**
   * DEV-03 / DEV-05: uploads queued changes as the signed-in staff member, or, with only the device
   * credential, a removed device's last upload (DEV-02).
   */
  syncUpload(
    auth: { token: string } | { credential: string },
    entries: SyncUploadEntry[],
    status?: DeviceStatus,
  ): Promise<SyncUploadResponse>;
  /** DEV-09: what managers decided about changes of this device that the server held. */
  syncDecisions(token: string, opIds: string[]): Promise<SyncDecisions>;
  /** NOT-01: sends the signed-in person's push messages to this device, until they sign out. */
  pushOn(token: string, address: string): Promise<void>;
  /**
   * SHF-13, SHF-15 (ADR 0011): a trading day's closed shifts at a station, read live from the server for a
   * day the phone no longer holds. Nothing of it is written to the phone's database.
   */
  shiftDay(token: string, stationId: string, tradingDay: string): Promise<ShiftDay>;
  /**
   * SHF-15 (ADR 0011): a page of a closed shift's sales, read live with the person's own sign-in. Nothing
   * of it is written to the phone's database.
   */
  shiftSales(token: string, shiftId: string, offset: number): Promise<ShiftSales>;
  /**
   * WET-13: the business's other stations' tanks a transfer from this station can go to, read live with
   * the person's own sign-in. Nothing of it is written to the phone's database (DEV-08).
   */
  transferTargets(token: string, stationId: string): Promise<TransferTargets>;
  /** POS-09: an older receipt of this station for a return, read live; null when there is none. */
  martReceipt(
    token: string,
    stationId: string,
    receiptNo: string,
  ): Promise<ReceiptForReturnAnswer | null>;
  /**
   * INV-03 (CTO, 1 Jan 2027): the station's latest goods receipts, read live with the person's own sign-in
   * (ADR 0011). No costs. Nothing of it is written to the phone's database.
   */
  martRecentReceipts?(token: string, stationId: string): Promise<RecentGoodsReceipts>;
  /**
   * NFR-22, SHF-01, SHF-13: asks to keep a photo of a record already on the server. The answer is a
   * short-lived link to send the bytes to, or that the photo is kept already.
   */
  documentUpload?(token: string, input: DocumentInput): Promise<DocumentUpload>;
  /** NFR-22: sends a photo's bytes to the link `documentUpload` gave, within the time limit. */
  documentPut?(url: string, headers: Record<string, string>, bytes: Uint8Array): Promise<void>;
  /** NFR-22: the photo's bytes are sent; the server checks them and keeps the photo. */
  documentStored?(token: string, input: DocumentInput): Promise<void>;
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** The body of a call that reads rather than posts. */
const GET = Symbol('GET');

export function createStationApi(baseUrl: string, fetchImpl: Fetch = fetch): StationApi {
  /**
   * Posts and reads the whole answer (null when it has no body) inside the time limit. With `GET` as the
   * body, reads instead.
   */
  const call = async <T>(
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> => {
    const read = body === GET;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        // Rejected here as well as aborted: the limit holds even if the abort is ignored.
        reject(new NetworkError());
        abort.abort();
      }, API_TIMEOUT_MS);
    });
    const exchange = async () => {
      const response = await fetchImpl(new URL(path, baseUrl).toString(), {
        method: read ? 'GET' : 'POST',
        headers: {
          ...(read ? {} : { 'content-type': 'application/json' }),
          [APP_VERSION_HEADER]: APP_VERSION,
          ...headers,
        },
        ...(read ? {} : { body: JSON.stringify(body) }),
        signal: abort.signal,
      });
      return { ok: response.ok, status: response.status, text: await response.text() };
    };
    let answer: { ok: boolean; status: number; text: string };
    try {
      answer = await Promise.race([exchange(), timeout]);
    } catch {
      throw new NetworkError();
    } finally {
      clearTimeout(timer);
    }
    let payload: unknown = null;
    try {
      payload = answer.text ? JSON.parse(answer.text) : null;
    } catch {
      // Not JSON: not an answer from the API, but a network's own sign-in page, or the proxy's "404 page not found"
      // while the API starts again. Taken for the API's, that would be "no such receipt". A proxy may say 413 (DEV-05).
      if (answer.status !== 413) throw new NetworkError();
    }
    if (answer.ok) return payload as T;
    const { code, message, minimumAppVersion } = (payload ?? {}) as {
      code?: unknown;
      message?: unknown;
      minimumAppVersion?: unknown;
    };
    throw new ApiError(
      answer.status,
      typeof code === 'string' ? code : null,
      typeof message === 'string' ? message : t('error.request', { status: answer.status }),
      typeof minimumAppVersion === 'string' ? minimumAppVersion : null,
    );
  };

  return {
    registerDevice: (code) => call<RegisteredDevice>('/device/register', { code }),
    signIn: (credential, staffNumber, pin, failedOffline = 0) =>
      call<StaffSession>(
        '/device/sign-in',
        { staffNumber, pin, ...(failedOffline > 0 ? { failedOffline } : {}) },
        { 'x-device-credential': credential },
      ),
    redeemInvite: (credential, code, pin) =>
      call<StaffSession>(
        '/invitations/redeem-code',
        { code, pin },
        { 'x-device-credential': credential },
      ),
    async changePin(token, currentPin, newPin) {
      await call(
        '/device/change-pin',
        { currentPin, newPin },
        { authorization: `Bearer ${token}` },
      );
    },
    syncToken: (token, deviceTime, status, stored) =>
      call<SyncToken>(
        '/sync/token',
        { deviceTime, status, understands: UNDERSTANDS, stored },
        { authorization: `Bearer ${token}` },
      ),
    announcements: (token) =>
      call<Announcement[]>('/announcements', GET, { authorization: `Bearer ${token}` }),
    async syncUpload(auth, entries, status) {
      const headers: Record<string, string> =
        'token' in auth
          ? { authorization: `Bearer ${auth.token}` }
          : { 'x-device-credential': auth.credential };
      return call<SyncUploadResponse>('/sync/upload', { entries, status }, headers);
    },
    syncDecisions: (token, opIds) =>
      call<SyncDecisions>('/sync/decisions', { opIds }, { authorization: `Bearer ${token}` }),
    async pushOn(token, address) {
      await call(
        '/notifications/push',
        { kind: 'app', token: address },
        { authorization: `Bearer ${token}` },
      );
    },
    async shiftDay(token, stationId, tradingDay) {
      const query = new URLSearchParams({ stationId, tradingDay });
      const answer = shiftDay.safeParse(
        await call(`/shifts/reports?${query.toString()}`, GET, {
          authorization: `Bearer ${token}`,
        }),
      );
      // Not the answer this app knows how to read, such as from a server of another version.
      if (!answer.success) throw new ApiError(200, 'UNREADABLE_ANSWER', t('error.unknown'));
      return answer.data;
    },
    async shiftSales(token, shiftId, offset) {
      const answer = shiftSales.safeParse(
        await call(`/shifts/${encodeURIComponent(shiftId)}/sales?offset=${offset}`, GET, {
          authorization: `Bearer ${token}`,
        }),
      );
      if (!answer.success) throw new ApiError(200, 'UNREADABLE_ANSWER', t('error.unknown'));
      return answer.data;
    },
    async transferTargets(token, stationId) {
      const query = new URLSearchParams({ stationId });
      const answer = transferTargets.safeParse(
        await call(`/transfers/targets?${query.toString()}`, GET, {
          authorization: `Bearer ${token}`,
        }),
      );
      if (!answer.success) throw new ApiError(200, 'UNREADABLE_ANSWER', t('error.unknown'));
      return answer.data;
    },
    async martReceipt(token, stationId, receiptNo) {
      const query = new URLSearchParams({ stationId, receiptNo });
      let body: unknown;
      try {
        body = await call(`/mart/receipts?${query.toString()}`, GET, {
          authorization: `Bearer ${token}`,
        });
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
      const answer = receiptForReturn.safeParse(body);
      if (!answer.success) throw new ApiError(200, 'UNREADABLE_ANSWER', t('error.unknown'));
      return answer.data;
    },
    async martRecentReceipts(token, stationId) {
      const query = new URLSearchParams({ stationId });
      const answer = recentGoodsReceipts.safeParse(
        await call(`/mart/goods-receipts/recent?${query.toString()}`, GET, {
          authorization: `Bearer ${token}`,
        }),
      );
      if (!answer.success) throw new ApiError(200, 'UNREADABLE_ANSWER', t('error.unknown'));
      return answer.data;
    },
    async documentUpload(token, input) {
      const answer = documentUpload.safeParse(
        await call('/documents/uploads', input, { authorization: `Bearer ${token}` }),
      );
      if (!answer.success) throw new ApiError(200, 'UNREADABLE_ANSWER', t('error.unknown'));
      return answer.data;
    },
    async documentPut(url, headers, bytes) {
      // To the file store, not the API: no app version, no session, and no answer to read.
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), API_TIMEOUT_MS);
      let response: Response;
      try {
        // React Native's fetch sends a byte array as it is; the DOM types don't list it.
        const body = bytes as unknown as BodyInit;
        response = await fetchImpl(url, { method: 'PUT', headers, body, signal: abort.signal });
      } catch {
        throw new NetworkError();
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) throw new ApiError(response.status, 'UPLOAD_FAILED', t('error.unknown'));
    },
    async documentStored(token, input) {
      await call('/documents/stored', input, { authorization: `Bearer ${token}` });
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

/**
 * DEV-07: calls `onReached` after every call the API accepted, before its answer is passed on. Offline
 * sign-in is allowed for 72 hours from then. Refusals do not count: a deactivated person's tries must
 * not keep the device going. `signOut` hides its failures, so it does not count either. Nor does an
 * upload made while nobody is signed in (DEV-06, ADR 0010): it brings no new staff list, so someone
 * deactivated meanwhile could keep signing in offline.
 */
export function watchServerContact(api: StationApi, onReached: () => Promise<void>): StationApi {
  const watched = {} as Record<string, unknown>;
  for (const [name, method] of Object.entries(api) as [
    string,
    (...args: unknown[]) => Promise<unknown>,
  ][]) {
    watched[name] = async (...args: unknown[]) => {
      const answer = await method(...args);
      const signedOutUpload =
        name === 'syncUpload' &&
        typeof args[0] === 'object' &&
        args[0] !== null &&
        'credential' in args[0];
      if (name !== 'signOut' && !signedOutUpload) {
        await onReached().catch((error: unknown) =>
          console.warn('Server contact not recorded', error),
        );
      }
      return answer;
    };
  }
  return watched as unknown as StationApi;
}

/** A 401 to a sync call, and the session token it was made with (null: only the device credential). */
export type SyncRefusal = { error: ApiError; token: string | null };

export interface SyncRefusals {
  report(refusal: SyncRefusal): void;
  /** Returns the unsubscribe. */
  listen(listener: (refusal: SyncRefusal) => void): () => void;
}

/** Carries refusals from the sync code, which is made outside the app's screens, to the app. */
export function createSyncRefusals(): SyncRefusals {
  const listeners = new Set<(refusal: SyncRefusal) => void>();
  return {
    report: (refusal) => listeners.forEach((listener) => listener(refusal)),
    listen(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/**
 * PLT-10 / DEV-07: calls `onRefused` when a sync call is answered 401, then rethrows. Sync runs outside the screens, so
 * this is how the app learns that a session or the device itself was ended on the server.
 */
export function watchSyncRefusals(
  api: StationApi,
  onRefused: (refusal: SyncRefusal) => void,
): StationApi {
  const watched = async <T>(token: string | null, work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onRefused({ error, token });
      throw error;
    }
  };
  return {
    ...api,
    // Every argument is passed on: a later one (DEV-10 status) must not be lost here.
    syncToken: (...args) => watched(args[0], api.syncToken(...args)),
    syncUpload: (...args) =>
      watched('token' in args[0] ? args[0].token : null, api.syncUpload(...args)),
    syncDecisions: (...args) => watched(args[0], api.syncDecisions(...args)),
  };
}

/** What to tell the person for a failed call. */
export function messageFor(error: unknown): string {
  if (error instanceof NetworkError || error instanceof OfflineSignInError) return error.message;
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'WRONG_PIN':
        return t('error.wrongPin');
      case 'PIN_LOCKED':
        return t('error.pinLocked');
      case 'NOT_AT_STATION':
        return t('error.notAtStation');
      case 'REGISTRATION_CODE_INVALID':
        return t('error.codeInvalid');
      case DEVICE_REVOKED:
        return t('error.removed');
      case 'PLAN_LIMIT_REACHED':
        return error.message;
      default:
        if (serverUnreachable(error)) return new NetworkError().message;
        if (error.status === 401) return t('error.notRegistered');
        return error.message;
    }
  }
  return t('error.unknown');
}
