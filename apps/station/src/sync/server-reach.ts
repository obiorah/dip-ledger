// DEV-06, NFR-01 (CTO, 1 Jan 2027): the one place that says whether the server can be reached. The sync
// bar, Home and sign-out read it through SyncSnapshot.connected, so the app never says "Online" while
// uploads or downloads are failing.

/** The parts of PowerSync's status this reads. */
export interface ServerContactStatus {
  connected: boolean;
  downloadError?: Error | undefined;
  uploadError?: Error | undefined;
}

/**
 * Connected to the sync service, with no failed download and no failed upload since the last success.
 * PowerSync keeps the last error until the next success. An upload held back because this build is too
 * old (DEV-12) is not a failure to reach the server: the update message says why it waits.
 */
export function reachesServer(status: ServerContactStatus, updateRequired: boolean): boolean {
  if (!status.connected || status.downloadError) return false;
  return !status.uploadError || updateRequired;
}
