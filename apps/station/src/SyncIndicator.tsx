import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { APP_VERSION } from './app-version';
import { formatLagos } from './screens/NeedsAttentionScreen';
import { clockWarning } from './sync/clock';
import type { SyncSnapshot } from './sync/local-sync';
import type { SyncResult } from './sync/sync-now';
import { Button, ErrorText, styles } from './ui';

/**
 * DEV-06 / NFR-01: whether the device is online, how many changes wait to upload and when it last
 * synced, with "Sync now". Syncing is automatic; the button only saves waiting for the next retry.
 * Work is saved on the device either way.
 */
export function SyncIndicator({
  sync,
  onSyncNow,
  onNeedsAttention,
}: {
  sync: SyncSnapshot;
  onSyncNow: () => Promise<SyncResult>;
  onNeedsAttention: () => void;
}) {
  const [busy, setBusy] = useState(false);
  /** The last sync time when "Sync now" failed: a later sync, also an automatic one, clears it. */
  const [failedSince, setFailedSince] = useState<{ lastSyncedAt: string | null } | null>(null);
  const lastSyncedAt = useRef(sync.lastSyncedAt);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    lastSyncedAt.current = sync.lastSyncedAt;
  }, [sync.lastSyncedAt]);

  const syncNow = async () => {
    setBusy(true);
    setFailedSince(null);
    const result = await onSyncNow().catch((): SyncResult => 'failed');
    if (!live.current) return;
    setBusy(false);
    if (result === 'failed') setFailedSince({ lastSyncedAt: lastSyncedAt.current });
  };

  const clock = clockWarning(sync.clockOffsetMs);
  const state =
    busy || sync.syncing
      ? 'Syncing…'
      : sync.connected
        ? 'Online'
        : 'Offline: work is saved on this device';
  return (
    <View accessibilityLabel="Sync status" style={{ gap: 4 }}>
      <ErrorText>{clock}</ErrorText>
      <ErrorText>
        {sync.updateRequired
          ? `Update Dip Ledger: this is version ${APP_VERSION}, and uploads need ${sync.updateRequired} ` +
            'or later. Ask a manager for the new app and install it over this one. Your work stays ' +
            'saved on this device and uploads after the update.'
          : null}
      </ErrorText>
      <Text accessibilityLiveRegion="polite" style={styles.label}>
        {state}
      </Text>
      <Text style={styles.note}>
        {sync.lastSyncedAt ? `Last synced ${formatLagos(sync.lastSyncedAt)}` : 'Not synced yet'}
      </Text>
      <Text style={styles.note}>
        {sync.pending === 0
          ? 'Everything is uploaded.'
          : `${sync.pending} change${sync.pending === 1 ? '' : 's'} waiting to upload.`}
      </Text>
      <ErrorText>
        {failedSince?.lastSyncedAt === sync.lastSyncedAt && !busy && !sync.updateRequired
          ? 'Could not sync. Your work is saved on this device and uploads by itself when there is a connection.'
          : null}
      </ErrorText>
      <Button title="Sync now" variant="secondary" busy={busy} onPress={() => void syncNow()} />
      {sync.attention.length > 0 ? (
        <Button title={`Needs attention (${sync.attention.length})`} onPress={onNeedsAttention} />
      ) : null}
    </View>
  );
}
