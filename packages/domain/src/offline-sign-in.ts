// DEV-07 / PLT-10: how long staff may sign in on a device that cannot reach the server.

/** Decision (CTO, 19 Dec 2026): offline sign-in works for 72 hours after the last contact. */
export const OFFLINE_SIGN_IN_LIMIT_MS = 72 * 60 * 60 * 1000;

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
