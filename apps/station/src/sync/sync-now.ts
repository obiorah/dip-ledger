// DEV-06: how a manual "Sync now" ends, worked out from the sync status alone so it can be tested
// without PowerSync.

export type SyncResult = 'synced' | 'failed';

/** How long "Sync now" waits before saying it could not finish. Automatic sync carries on. */
export const SYNC_NOW_TIMEOUT_MS = 20_000;

/** The parts of PowerSync's status this reads. */
export interface SyncProgressStatus {
  connected: boolean;
  connecting: boolean;
  uploading: boolean;
  lastSyncedAt?: Date | undefined;
  downloadError?: Error | undefined;
  uploadError?: Error | undefined;
}

/**
 * Call the returned function with each status after the sync starts; it answers once the sync has
 * ended. An error counts only after this attempt was seen to start: the status keeps the last error
 * until the next success, so an old one must not fail a new attempt.
 */
export function watchSyncAttempt(
  startedAt: number,
): (status: SyncProgressStatus) => SyncResult | null {
  // lastSyncedAt is kept in whole seconds.
  const since = Math.floor(startedAt / 1000) * 1000;
  let triedConnection = false;
  let triedUpload = false;
  return (status) => {
    if (status.connecting) triedConnection = true;
    if (status.uploading) triedUpload = true;
    if (triedUpload && !status.uploading && status.uploadError) return 'failed';
    if (triedConnection && !status.connecting && !status.connected && status.downloadError) {
      return 'failed';
    }
    const synced = status.connected && (status.lastSyncedAt?.getTime() ?? 0) >= since;
    return synced && !status.uploading ? 'synced' : null;
  };
}
