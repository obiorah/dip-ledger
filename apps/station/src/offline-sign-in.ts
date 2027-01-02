import { t } from './i18n';
import type { DevicePerson } from '@dip-ledger/contracts';
import {
  DEVICE_SESSION_MS,
  deviceSessionOver,
  MAX_FAILED_PINS,
  offlineSignInState,
  type ServerContact,
} from '@dip-ledger/domain';
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  ApiError,
  NetworkError,
  OfflineSignInError,
  serverUnreachable,
  type StaffSession,
  type StationApi,
} from './api';
import type { StaffRecord, StaffVault } from './staff-vault';
import { randomBytes } from './sync/ids';

// DEV-07 (ADR 0006): staff sign in and unlock with their PIN while the device is offline. The server
// decides whenever it can be reached. When it cannot, the PIN is checked against what the device kept
// from that person's last online sign-in on it, with the same five-wrong-PINs lock (PLT-05). When the
// connection returns the sign-in is repeated with the server, which may refuse it (PLT-06, PLT-10).
//
// CTO decision, 19 Dec 2026: a person's first sign-in on a device needs a connection, and so does every
// sign-in more than 72 hours after the device last reached the server (recorded by `recordContact`).
// CTO decision, 19 Dec 2026 (PLT-10): nobody on the synced list of deactivated staff signs in offline.

/** Slows down guessing; the keystore is the real protection (ADR 0006). */
const PIN_ITERATIONS = 1_000;

const SIGN_IN_REFUSALS = ['WRONG_PIN', 'PIN_LOCKED', 'NOT_AT_STATION'];

/** The server answered the sign-in itself, and said no. */
export function signInRefused(error: unknown): boolean {
  return error instanceof ApiError && SIGN_IN_REFUSALS.includes(error.code ?? '');
}

/**
 * PLT-05: the 12 hours since the PIN was typed offline are over, so the connection coming back must not
 * start a server session with it. The app locks; what was recorded stays queued for the next sign-in.
 */
export class SessionOverError extends Error {
  constructor() {
    super(t('offline.sessionOver'));
    this.name = 'SessionOverError';
  }
}

/** Signed in on the device alone: there is no server session, so nothing syncs yet. */
export function isOfflineSession(session: StaffSession): boolean {
  return session.token === '';
}

async function hashPin(pin: string, salt: string, iterations: number): Promise<string> {
  return bytesToHex(
    await pbkdf2Async(sha256, utf8ToBytes(pin), hexToBytes(salt), { c: iterations, dkLen: 32 }),
  );
}

const matches = async (record: StaffRecord, pin: string) =>
  (await hashPin(pin, record.salt, record.iterations)) === record.hash;

/** ROLE-05: the same rights, in whatever order the server wrote them. */
export function sameRights(a: readonly string[] | undefined, b: readonly string[]): boolean {
  return a !== undefined && a.length === b.length && b.every((each) => a.includes(each));
}

const deviceIdOf = (credential: string) => credential.split('.')[1] ?? '';

// DEV-07 (ADR 0009): `seenAt` is the latest time the device clock has shown. A clock set back more than
// a few minutes behind it needs a connection to sign in, so setting the clock back cannot stretch the
// 72 hours. It moves only forward: at a PIN check, on every server answer, when the app comes to the
// foreground or goes to the background, and every 5 minutes while it runs (`useLastSeen`). Only an
// online sign-in resets it, to the server's time, so a clock that was ahead and has been put right
// works offline again.
//
// The gap that remains: nothing runs while the app is closed or the phone is off. A clock set back
// during that time, by no more than how long it lasted, is not noticed, and the 72 hours stretch by
// up to that much. Android's time since boot (elapsedRealtime) is not used: it restarts when the
// phone does, so it would not close that gap.

/**
 * All changes to the contact, one after another, so a late tick cannot undo a reset. Each is worked
 * out from the time it was asked for at, not when its turn comes.
 */
const contactTurns = new WeakMap<StaffVault, Promise<unknown>>();

function updateContact(
  vault: StaffVault,
  at: number,
  change: (contact: ServerContact | null, at: number) => ServerContact | null,
): Promise<void> {
  const work = async () => {
    const before = await vault.contact();
    const after = change(before, at);
    if (after && (after.reachedAt !== before?.reachedAt || after.seenAt !== before?.seenAt)) {
      await vault.setContact(after);
    }
  };
  const next = (contactTurns.get(vault) ?? Promise.resolve()).then(work, work);
  contactTurns.set(
    vault,
    next.catch(() => undefined),
  );
  return next;
}

/** The latest time the clock has shown, never moving back. Nothing before the first contact. */
export function advanceSeen(vault: StaffVault, now: () => number = Date.now): Promise<void> {
  return updateContact(vault, now(), (contact, at) =>
    contact && at > contact.seenAt ? { ...contact, seenAt: at } : contact,
  );
}

/** For `watchServerContact`: the server answered now, so the 72 hours start again. */
export function recordContact(vault: StaffVault, now: () => number = Date.now) {
  return () =>
    updateContact(vault, now(), (contact, at) => ({
      reachedAt: at,
      seenAt: Math.max(at, contact?.seenAt ?? at),
    }));
}

/**
 * The server accepted a sign-in: start again from its time. Never later than the device clock, so a
 * clock that is slow is not taken for one set back. Without the server's time (an older server), the
 * device's own.
 */
export function resetSeen(
  vault: StaffVault,
  serverTime: string | undefined,
  now: () => number = Date.now,
): Promise<void> {
  return updateContact(vault, now(), (_contact, deviceNow) => {
    const server = serverTime ? Date.parse(serverTime) : Number.NaN;
    const at = Number.isFinite(server) ? Math.min(deviceNow, server) : deviceNow;
    return { reachedAt: at, seenAt: at };
  });
}

/** PLT-07: someone who has signed in on this device before. */
export interface KnownPerson {
  staffNumber: string;
  name: string;
  /** How many digits their PIN had the last time it was right here. */
  pinLength: number | null;
}

export interface StaffSignIn {
  /** The API with `signIn` working offline too, and PINs kept for that as people sign in. */
  api: StationApi;
  /**
   * Repeats an offline sign-in with the server. Null when nobody is signed in offline. Throws what
   * the server or the network answered.
   */
  resume(): Promise<StaffSession | null>;
  /**
   * SHF-06: checks another person's PIN, such as a manager's, while someone stays signed in. The same
   * checks and lock as a sign-in, and the server decides when it can be reached.
   */
  check(credential: string, staffNumber: string, pin: string): Promise<StaffSession>;
  /** PLT-07: who has signed in on this device and still may, by name, to pick from instead of typing a number. */
  people(credential: string): Promise<KnownPerson[]>;
  /**
   * ROLE-05, PLT-06, PLT-10: the server's list of everybody who has signed in on this device, as it stood at
   * `askedAt`. Their offline copies get the name and rights of now; somebody missing, who may not sign in here, or
   * whose PIN is another one by now has none any more. Resolves once all of that is kept.
   */
  update(credential: string, people: readonly DevicePerson[], askedAt: number): Promise<void>;
  /** Nobody is signed in any more: forget the PIN held for `resume`. */
  signedOut(): void;
  /** PLT-10: the server ended this person's session, so they may not sign in offline either. */
  forget(staffNumber: string): Promise<void>;
  /** DEV-02: forget everyone. */
  clear(): Promise<void>;
}

export function createStaffSignIn(
  server: StationApi,
  vault: StaffVault,
  /** PLT-10: whether the list last downloaded to this device says the person is deactivated. */
  isDeactivated: (userId: string) => Promise<boolean>,
  iterations = PIN_ITERATIONS,
  now: () => number = Date.now,
): StaffSignIn {
  /**
   * The PIN of whoever is signed in offline, in memory only, to sign in with the server later, and when it
   * was typed: PLT-05 counts the 12 hours from then.
   */
  let held: { credential: string; staffNumber: string; pin: string; at: number } | null = null;
  /** When each copy was last made from a sign-in: a list asked for before that is older than the copy. */
  const madeAt = new Map<string, number>();
  /** PLT-05, PLT-06: signed in with a PIN that must be changed; the new one is kept for offline use instead. */
  let changing: { credential: string; session: StaffSession } | null = null;

  // One vault operation at a time, so two attempts are always two failures.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work, work);
    last = next.catch(() => undefined);
    return next;
  };
  /** Keeping a record must never stop someone the server has let in. */
  const inBackground = (work: () => Promise<void>) => {
    void inTurn(work).catch((error: unknown) => console.warn('Offline sign-in not updated', error));
  };

  const recordFor = async (credential: string, staffNumber: string) => {
    const record = await vault.get(staffNumber);
    return record?.deviceId === deviceIdOf(credential) ? record : null;
  };

  const keep = (credential: string, session: StaffSession, pin: string) =>
    inBackground(async () => {
      // Removed first: if the new one cannot be made, an old PIN must not go on working.
      await vault.remove(session.staffNumber);
      madeAt.set(session.staffNumber, now());
      const salt = bytesToHex(randomBytes(16));
      await vault.put({
        deviceId: deviceIdOf(credential),
        userId: session.userId,
        staffNumber: session.staffNumber,
        name: session.name,
        idleMinutes: session.idleMinutes,
        permissions: session.permissions,
        salt,
        iterations,
        hash: await hashPin(pin, salt, iterations),
        pinLength: pin.length,
        failures: 0,
        unreported: 0,
        locked: false,
      });
    });

  const refused = (credential: string, staffNumber: string, pin: string, code: string | null) =>
    inBackground(async () => {
      const record = await recordFor(credential, staffNumber);
      if (!record) return;
      if (code === 'PIN_LOCKED') {
        await vault.put({ ...record, locked: true, unreported: 0 });
      } else if (code === 'NOT_AT_STATION' || (await matches(record, pin))) {
        // The PIN that was right is refused now: it was reset, or the person was deactivated or
        // has no role here (PLT-06, PLT-10).
        await vault.remove(staffNumber);
      } else {
        await vault.put({ ...record, failures: record.failures + 1, unreported: 0 });
      }
    });

  const online = async (credential: string, staffNumber: string, pin: string) => {
    const unreported = await inTurn(
      async () => (await recordFor(credential, staffNumber))?.unreported ?? 0,
    ).catch(() => 0);
    try {
      const session = await (unreported > 0
        ? server.signIn(credential, staffNumber, pin, unreported)
        : server.signIn(credential, staffNumber, pin));
      const answeredAt = now();
      inBackground(() => resetSeen(vault, session.serverTime, () => answeredAt));
      if (session.mustChangePin) {
        changing = { credential, session };
        inBackground(() => vault.remove(session.staffNumber));
      } else {
        // PLT-05: a PIN that is too simple goes on working here until another is set.
        if (session.pinTooSimple) changing = { credential, session };
        keep(credential, session, pin);
      }
      return session;
    } catch (error) {
      if (error instanceof ApiError && signInRefused(error)) {
        refused(credential, staffNumber, pin, error.code);
      }
      throw error;
    }
  };

  const offline = (credential: string, staffNumber: string, pin: string) =>
    inTurn(async (): Promise<StaffSession> => {
      const record = await recordFor(credential, staffNumber);
      if (!record) {
        throw new OfflineSignInError(
          t('offline.firstTime', { network: new NetworkError().message }),
        );
      }
      if (await isDeactivated(record.userId)) {
        throw new OfflineSignInError(t('offline.deactivated'));
      }
      const contact = await vault.contact();
      const deviceNow = now();
      const state = offlineSignInState(contact, deviceNow);
      if (!contact || state !== 'allowed') {
        throw new OfflineSignInError(
          state === 'clock-set-back' ? t('offline.clockSetBack') : t('offline.tooLong'),
        );
      }
      await advanceSeen(vault, () => deviceNow);
      const locked = () => new OfflineSignInError(t('offline.locked'));
      if (record.locked || record.failures >= MAX_FAILED_PINS) throw locked();
      // Counted before the PIN is checked, so closing the app does not give another try.
      const counted = {
        ...record,
        failures: record.failures + 1,
        unreported: record.unreported + 1,
      };
      await vault.put(counted);
      if (!(await matches(record, pin))) {
        if (counted.failures >= MAX_FAILED_PINS) throw locked();
        throw new ApiError(401, 'WRONG_PIN', t('offline.wrongPin'));
      }
      await vault.put({ ...record, pinLength: pin.length, failures: 0, unreported: 0 });
      return {
        token: '',
        expiresAt: new Date(deviceNow + DEVICE_SESSION_MS).toISOString(),
        userId: record.userId,
        staffNumber: record.staffNumber,
        name: record.name,
        mustChangePin: false,
        idleMinutes: record.idleMinutes,
        permissions: record.permissions,
      };
    });

  return {
    api: {
      ...server,
      async signIn(credential, typedNumber, pin) {
        const staffNumber = typedNumber.trim();
        try {
          const session = await online(credential, staffNumber, pin);
          held = null;
          return session;
        } catch (error) {
          if (!serverUnreachable(error)) throw error;
          const session = await offline(credential, staffNumber, pin);
          held = { credential, staffNumber, pin, at: now() };
          return session;
        }
      },
      async redeemInvite(credential, code, pin) {
        const session = await server.redeemInvite(credential, code, pin);
        const answeredAt = now();
        inBackground(() => resetSeen(vault, session.serverTime, () => answeredAt));
        keep(credential, session, pin);
        return session;
      },
      async changePin(token, currentPin, newPin) {
        await server.changePin(token, currentPin, newPin);
        if (changing?.session.token === token) {
          keep(changing.credential, changing.session, newPin);
          changing = null;
        }
      },
    },
    async resume() {
      const using = held;
      if (!using) return null;
      if (deviceSessionOver(using.at, now())) {
        held = null;
        throw new SessionOverError();
      }
      try {
        const session = await online(using.credential, using.staffNumber, using.pin);
        if (held === using) held = null;
        // PLT-05: still 12 hours from the PIN typed offline, not from the connection coming back. (Counted on
        // the device clock, as the offline sign-in was.)
        const ends = using.at + DEVICE_SESSION_MS;
        return Date.parse(session.expiresAt) > ends
          ? { ...session, expiresAt: new Date(ends).toISOString() }
          : session;
      } catch (error) {
        if (signInRefused(error) && held === using) held = null;
        throw error;
      }
    },
    async check(credential, typedNumber, pin) {
      const staffNumber = typedNumber.trim();
      const before = changing;
      try {
        const session = await online(credential, staffNumber, pin);
        void server.signOut(session.token);
        return session;
      } catch (error) {
        if (!serverUnreachable(error)) throw error;
        return await offline(credential, staffNumber, pin);
      } finally {
        changing = before;
      }
    },
    async people(credential) {
      // After what the last sign-in is still writing.
      const records = await inTurn(() => vault.all());
      const here = records.filter((record) => record.deviceId === deviceIdOf(credential));
      const gone = await Promise.all(here.map((record) => isDeactivated(record.userId)));
      return here
        .filter((_, index) => !gone[index])
        .map(({ staffNumber, name, pinLength }) => ({
          staffNumber,
          name,
          pinLength: pinLength ?? null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    update: (credential, people, askedAt) =>
      inTurn(async () => {
        const now = new Map(people.map((person) => [person.userId, person]));
        for (const record of await vault.all()) {
          if (record.deviceId !== deviceIdOf(credential)) continue;
          if ((madeAt.get(record.staffNumber) ?? -Infinity) >= askedAt) continue;
          const person = now.get(record.userId);
          const pinSetAt = person?.pinSetAt ?? undefined;
          if (
            !person?.maySignIn ||
            person.mustChangePin ||
            person.staffNumber !== record.staffNumber ||
            (record.pinSetAt !== undefined && record.pinSetAt !== pinSetAt)
          ) {
            await vault.remove(record.staffNumber);
            continue;
          }
          const { name, permissions } = person;
          if (
            record.name !== name ||
            record.pinSetAt !== pinSetAt ||
            !sameRights(record.permissions, permissions)
          )
            await vault.put({ ...record, name, permissions, ...(pinSetAt ? { pinSetAt } : {}) });
        }
      }),
    signedOut() {
      held = null;
      changing = null;
    },
    forget: (staffNumber) => inTurn(() => vault.remove(staffNumber)),
    clear() {
      held = null;
      changing = null;
      return inTurn(() => vault.clear());
    },
  };
}
