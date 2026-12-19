import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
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
  const [failed, setFailed] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const syncNow = async () => {
    setBusy(true);
    setFailed(false);
    const result = await onSyncNow().catch((): SyncResult => 'failed');
    if (!live.current) return;
    setBusy(false);
    setFailed(result === 'failed');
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
        {failed && !busy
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
