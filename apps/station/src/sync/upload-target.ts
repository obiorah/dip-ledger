// DEV-03 / PLT-10: downloads on a device that several people sign in to.
//
// After an upload, PowerSync holds downloads back until the server has confirmed that upload, so a
// just-sent change does not flicker away. The number it waits for is counted per user on the server.
// On a shared device that number belongs to whoever uploaded last: the next person's own count can be
// lower, and their downloads would wait until they upload something themselves.

/** PowerSync's marker for "uploaded, but no confirmation number asked for yet" (its MAX_OP_ID). */
export const TARGET_NEEDED = '9223372036854775807';

/** The one query this needs from a PowerSync write transaction. */
export interface TargetTransaction {
  getOptional<T>(sql: string, params?: unknown[]): Promise<T | null>;
}

/**
 * Makes PowerSync ask for a new confirmation number, as the person now signed in. It never lets
 * downloads through early: they still wait for the new number, and for anything left to upload.
 */
export async function renewUploadTarget(tx: TargetTransaction): Promise<void> {
  // Nothing was ever saved on this device: nothing to wait for, and PowerSync would never replace
  // the marker.
  const saved = await tx.getOptional("SELECT seq FROM sqlite_sequence WHERE name = 'ps_crud'");
  if (!saved) return;
  const target = await tx.getOptional<{ id: string | null }>(
    "SELECT CAST(powersync_control('target_checkpoint_request_id', NULL) AS TEXT) AS id",
  );
  if (!target?.id || target.id === TARGET_NEEDED) return;
  await tx.getOptional("SELECT powersync_control('target_checkpoint_request_id', ?) AS id", [
    TARGET_NEEDED,
  ]);
}
