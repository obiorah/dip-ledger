import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { APP_VERSION } from './app-version';
import { formatLagos } from './screens/NeedsAttentionScreen';
import { t } from './i18n';
import { clockWarning } from './sync/clock';
import type { SyncSnapshot } from './sync/local-sync';
import type { SyncResult } from './sync/sync-now';
import { Button, ErrorText, colors, styles } from './ui';

/**
 * DEV-06 / NFR-01: whether the device is online, how many changes wait to upload and when it last
 * synced, with "Sync now". Syncing is automatic; the button only saves waiting for the next retry.
 * Work is saved on the device either way. NFR-16: the state has an icon as well as its words; work the
 * server refused is on the home's "Do now".
 */
export function SyncIndicator({
  sync,
  onSyncNow,
}: {
  sync: SyncSnapshot;
  onSyncNow: () => Promise<SyncResult>;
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
  const syncing = busy || sync.syncing;
  const state = syncing ? t('sync.syncing') : sync.connected ? t('sync.online') : t('sync.offline');
  const icon = syncing
    ? 'cloud-sync-outline'
    : sync.connected
      ? 'cloud-check-outline'
      : 'cloud-off-outline';
  return (
    <View accessibilityLabel={t('sync.label')} style={{ gap: 4 }}>
      <ErrorText>{clock}</ErrorText>
      <ErrorText>
        {sync.updateRequired
          ? t('sync.update', { version: APP_VERSION, needed: sync.updateRequired })
          : null}
      </ErrorText>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <MaterialCommunityIcons
          name={icon}
          size={24}
          color={sync.connected || syncing ? colors.balanced : colors.slate}
        />
        <Text accessibilityLiveRegion="polite" style={styles.label}>
          {state}
        </Text>
      </View>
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
      <Button title={t('sync.now')} variant="text" busy={busy} onPress={() => void syncNow()} />
    </View>
  );
}
