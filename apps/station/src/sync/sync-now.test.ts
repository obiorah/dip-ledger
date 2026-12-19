import { watchSyncAttempt, type SyncProgressStatus } from './sync-now';

const START = Date.UTC(2026, 11, 19, 9, 0, 0, 700);
const status = (next: Partial<SyncProgressStatus>): SyncProgressStatus => ({
  connected: false,
  connecting: false,
  uploading: false,
  ...next,
});

describe('DEV-06 sync now', () => {
  it('DEV-06 ends when a full sync completes after it started', () => {
    const check = watchSyncAttempt(START);
    expect(check(status({ connecting: true }))).toBeNull();
    const before = new Date(START - 60_000);
    expect(check(status({ connected: true, lastSyncedAt: before }))).toBeNull();
    // Completed in the same second: the database keeps whole seconds.
    const after = new Date(Date.UTC(2026, 11, 19, 9, 0, 0));
    expect(check(status({ connected: true, uploading: true, lastSyncedAt: after }))).toBeNull();
    expect(check(status({ connected: true, lastSyncedAt: after }))).toBe('synced');
  });

  it('DEV-06 ignores an error left from before, and fails on a new one', () => {
    const check = watchSyncAttempt(START);
    const downloadError = new Error('offline');
    expect(check(status({ downloadError }))).toBeNull();
    expect(check(status({ connecting: true, downloadError }))).toBeNull();
    expect(check(status({ downloadError }))).toBe('failed');
  });

  it('DEV-06 fails when the upload fails', () => {
    const check = watchSyncAttempt(START);
    const uploadError = new Error('server down');
    expect(check(status({ connected: true, uploadError }))).toBeNull();
    expect(check(status({ connected: true, uploading: true, uploadError }))).toBeNull();
    expect(check(status({ connected: true, uploadError }))).toBe('failed');
  });
});
