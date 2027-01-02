import { t } from '../i18n';
import type { DeviceStatus, StoredAnswer, SyncToken } from '@dip-ledger/contracts';
import { clockOffsetExceeds, clockOffsetMs } from '@dip-ledger/domain';
import type { StationApi } from '../api';

// DEV-04: the device clock checked against server time at every sync.

/**
 * Fetches a sync token, sending the device clock, and works out the device's clock offset from the
 * server time in the answer (round-trip midpoint).
 */
export async function fetchTokenAndClock(
  api: StationApi,
  sessionToken: string,
  status?: DeviceStatus,
  stored?: StoredAnswer,
  now: () => number = Date.now,
): Promise<{ token: SyncToken; clockOffsetMs: number }> {
  const sentAt = now();
  const token = await api.syncToken(sessionToken, new Date(sentAt).toISOString(), status, stored);
  const receivedAt = now();
  return {
    token,
    clockOffsetMs: clockOffsetMs(sentAt, receivedAt, Date.parse(token.serverTime)),
  };
}

/** DEV-04: the warning to show, or null when the clock is within five minutes of server time. */
export function clockWarning(offsetMs: number | null): string | null {
  if (offsetMs == null || !clockOffsetExceeds(offsetMs)) return null;
  const minutes = Math.round(Math.abs(offsetMs) / 60_000);
  return t(offsetMs > 0 ? 'clock.behind' : 'clock.ahead', { minutes });
}
