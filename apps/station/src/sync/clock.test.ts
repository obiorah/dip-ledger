import type { SyncToken } from '@dip-ledger/contracts';
import type { StationApi } from '../api';
import { clockWarning, fetchTokenAndClock } from './clock';
import { newMetadata } from './outbox';

const TOKEN: SyncToken = {
  token: 'sync-token',
  endpoint: 'http://localhost:8080',
  expiresAt: '2026-12-18T10:12:00.000Z',
  features: {},
  serverTime: '2026-12-18T10:07:00.200Z',
  minimumAppVersion: null,
};

const STATUS = { appVersion: '0.1.0', batteryPercent: 80, pendingUploads: 3 };

describe('DEV-04 device clock', () => {
  it('DEV-04 sends the device clock with every token request and works out the offset', async () => {
    const syncToken = jest.fn(async () => TOKEN);
    const api = { syncToken } as unknown as StationApi;
    // The device asks at 10:00:00.000 by its own clock and has the answer 400 ms later.
    const ticks = [Date.parse('2026-12-18T10:00:00.000Z'), Date.parse('2026-12-18T10:00:00.400Z')];
    const result = await fetchTokenAndClock(api, 'session-1', STATUS, undefined, () =>
      ticks.shift()!,
    );
    expect(syncToken).toHaveBeenCalledWith(
      'session-1',
      '2026-12-18T10:00:00.000Z',
      STATUS,
      undefined,
    );
    expect(result.token).toBe(TOKEN);
    expect(result.clockOffsetMs).toBe(7 * 60_000);
  });

  it('DEV-04 warns when the clock is more than five minutes out, either way', () => {
    expect(clockWarning(null)).toBeNull();
    expect(clockWarning(5 * 60_000)).toBeNull();
    expect(clockWarning(7 * 60_000)).toMatch(/7 minutes behind the server/);
    expect(clockWarning(-12 * 60_000)).toMatch(/12 minutes ahead of the server/);
  });

  it('DEV-04 stamps a change with server-corrected time', () => {
    const deviceNow = new Date('2026-12-18T09:53:00.000Z');
    expect(newMetadata('u', deviceNow, 'op-1', 7 * 60_000).createdAt).toBe(
      '2026-12-18T10:00:00.000Z',
    );
    // No sync yet: the device clock as it is.
    expect(newMetadata('u', deviceNow, 'op-2').createdAt).toBe('2026-12-18T09:53:00.000Z');
  });
});
