import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { APP_VERSION } from './app-version';
import { formatLagos } from './screens/NeedsAttentionScreen';
import { t } from './i18n';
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
      ? t('sync.syncing')
      : sync.connected
        ? t('sync.online')
        : t('sync.offline');
  return (
    <View accessibilityLabel={t('sync.label')} style={{ gap: 4 }}>
      <ErrorText>{clock}</ErrorText>
      <ErrorText>
        {sync.updateRequired
          ? t('sync.update', { version: APP_VERSION, needed: sync.updateRequired })
          : null}
      </ErrorText>
      <Text accessibilityLiveRegion="polite" style={styles.label}>
        {state}
      </Text>
      <Text style={styles.note}>
        {sync.lastSyncedAt
          ? t('sync.last', { at: formatLagos(sync.lastSyncedAt) })
          : t('sync.never')}
      </Text>
      <Text style={styles.note}>
        {sync.pending === 0
          ? t('sync.uploaded')
          : t(sync.pending === 1 ? 'sync.waitingOne' : 'sync.waitingMany', { count: sync.pending })}
      </Text>
      <ErrorText>
        {failedSince?.lastSyncedAt === sync.lastSyncedAt && !busy && !sync.updateRequired
          ? t('sync.failed')
          : null}
      </ErrorText>
      <Button
        title={t('sync.now')}
        variant="secondary"
        busy={busy}
        onPress={() => void syncNow()}
      />
      {sync.attention.length > 0 ? (
        <Button
          title={t('home.needsAttention', { count: sync.attention.length })}
          variant="secondary"
          onPress={onNeedsAttention}
        />
      ) : null}
    </View>
  );
}
