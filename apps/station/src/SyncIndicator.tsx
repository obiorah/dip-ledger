import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { APP_VERSION } from './app-version';
import { formatLagos } from './screens/NeedsAttentionScreen';
import { t } from './i18n';
import { clockWarning } from './sync/clock';
import type { SyncSnapshot } from './sync/local-sync';
import type { SyncResult } from './sync/sync-now';
import { body } from './type';
import { Button, Card, ErrorText, colors, styles } from './ui';

/**
 * DEV-06 / NFR-01: whether the device is online, how many changes wait to upload and when it last
 * synced, with "Sync now". Syncing is automatic; the button only saves waiting for the next retry.
 * Work is saved on the device either way. NFR-16: the state has an icon as well as its words; work the
 * server refused is under Needs you on Home.
 */
export function SyncIndicator({
  sync,
  onSyncNow,
  photosWaiting = 0,
}: {
  sync: SyncSnapshot;
  onSyncNow: () => Promise<SyncResult>;
  /** NFR-22: photos still to be sent; the records may all be up while these wait (walk finding 8). */
  photosWaiting?: number;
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
  const lit = sync.connected || syncing;
  return (
    <View accessibilityLabel={t('sync.label')} style={{ gap: 8 }}>
      <ErrorText>{clock}</ErrorText>
      {sync.updateRequired ? <UpdateNotice needed={sync.updateRequired} /> : null}
      <View style={[bar.row, { backgroundColor: lit ? colors.balancedTint : colors.lineSoft }]}>
        <MaterialCommunityIcons
          name={icon}
          size={24}
          color={lit ? colors.balanced : colors.slate}
        />
        <View style={{ flex: 1 }}>
          <Text accessibilityLiveRegion="polite" style={bar.state}>
            {state}
          </Text>
          <Text style={bar.note}>
            {sync.pending === 0
              ? photosWaiting === 0
                ? t('sync.uploaded')
                : t(photosWaiting === 1 ? 'sync.photosWaitingOne' : 'sync.photosWaitingMany', {
                    count: photosWaiting,
                  })
              : t(sync.pending === 1 ? 'sync.waitingOne' : 'sync.waitingMany', {
                  count: sync.pending,
                })}
          </Text>
          {/* NFR-22: with records still waiting, the photos waiting are said here too, and only here. */}
          {sync.pending > 0 && photosWaiting > 0 ? (
            <Text style={bar.note}>
              {photosWaiting === 1
                ? t('photo.waitingOne')
                : t('photo.waitingMany', { count: photosWaiting })}
            </Text>
          ) : null}
          <Text style={bar.note}>
            {sync.lastSyncedAt
              ? t('sync.last', { at: formatLagos(sync.lastSyncedAt) })
              : t('sync.never')}
          </Text>
        </View>
        <Button
          title={t('sync.now')}
          variant="text"
          slim
          busy={busy}
          onPress={() => void syncNow()}
        />
      </View>
      <ErrorText>
        {failedSince?.lastSyncedAt === sync.lastSyncedAt && !busy && !sync.updateRequired
          ? t('sync.failed')
          : null}
      </ErrorText>
    </View>
  );
}

/** DEV-12: this build is too old to sync: what to do, what still works, and that nothing is lost. */
// TODO(PRD-GAP): DEV-12: may an app that is too old still open new shifts and tills? Meanwhile it may, so that a
// station never stops selling for an update; all of it uploads after the update.
function UpdateNotice({ needed }: { needed: string }) {
  return (
    <Card tone="needs">
      <View accessibilityRole="alert" style={{ gap: 6 }}>
        <Text accessibilityRole="header" style={styles.sectionHeading}>
          {t('sync.update.title')}
        </Text>
        <Text style={styles.note}>{t('sync.update', { version: APP_VERSION, needed })}</Text>
        <Text style={styles.note}>{t('sync.update.goesOn')}</Text>
      </View>
    </Card>
  );
}

/** NFR-16: the sync bar on Home: green tint online, grey offline, with Sync now at its end. */
const bar = {
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 48,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 12,
  },
  state: { ...body(600), fontSize: 15, color: colors.ink },
  note: { ...body(), fontSize: 14, color: colors.slate },
} as const;
