// DEV-07 / PLT-10: how long staff may sign in on a device that cannot reach the server.

/** Decision (CTO, 19 Dec 2026): offline sign-in works for 72 hours after the last contact. */
export const OFFLINE_SIGN_IN_LIMIT_MS = 72 * 60 * 60 * 1000;

/**
 * PLT-05 (CTO, 16 Dec 2026, confirmed 22 Dec 2026): a staff session on a device ends 12 hours after the PIN
 * sign-in. Using it does not extend it. An offline sign-in counts from when the PIN was typed.
 */
export const DEVICE_SESSION_MS = 12 * 60 * 60 * 1000;

/** Whether a PIN typed at `signedInAt` may still start or continue a session at `now`. */
export function deviceSessionOver(signedInAt: number, now: number): boolean {
  return now - signedInAt >= DEVICE_SESSION_MS;
}

/** How far back the device clock may step (Android correcting itself) before it counts as set back. */
export const CLOCK_SET_BACK_MS = 5 * 60 * 1000;

/** Both by the device's own clock, so a wrong clock gives the right length of time. */
export interface ServerContact {
  /** When the server last answered this device. */
  reachedAt: number;
  /** The latest time the device clock has shown since. Never before `reachedAt`. */
  seenAt: number;
}

/**
 * Whether the device may still check PINs itself: `connection-needed` more than 72 hours after the last
 * contact, or with none known. A clock set back would stretch the limit, so it needs a connection too.
 */
export function offlineSignInState(
  contact: ServerContact | null,
  deviceNow: number,
): 'allowed' | 'connection-needed' | 'clock-set-back' {
  if (!contact) return 'connection-needed';
  if (deviceNow < contact.seenAt - CLOCK_SET_BACK_MS) return 'clock-set-back';
  return deviceNow - contact.reachedAt <= OFFLINE_SIGN_IN_LIMIT_MS
    ? 'allowed'
    : 'connection-needed';
}
