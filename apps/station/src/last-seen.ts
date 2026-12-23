import { useEffect } from 'react';
import { AppState } from 'react-native';
import { advanceSeen } from './offline-sign-in';
import type { StaffVault } from './staff-vault';

// DEV-07 (ADR 0009): while the app runs, the latest time the clock has shown is kept up to date, so a
// clock set back during that time is noticed even if nobody typed a PIN. What stays open, while the app
// is closed or the phone is off, is in offline-sign-in.ts.

/** How often the running app records the time. */
export const LAST_SEEN_EVERY_MS = 5 * 60_000;

/** Records the time now, when the app comes to the foreground or goes to the background, and every 5 minutes. */
export function useLastSeen(vault: StaffVault, now: () => number = Date.now): void {
  useEffect(() => {
    const record = () => {
      void advanceSeen(vault, now).catch((error: unknown) =>
        console.warn('Last seen time not recorded', error),
      );
    };
    record();
    const timer = setInterval(record, LAST_SEEN_EVERY_MS);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' || state === 'background') record();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [vault, now]);
}
