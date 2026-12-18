import { Text, View } from 'react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession } from '../api';
import { clockWarning } from '../sync/clock';
import type { SyncSnapshot } from '../sync/local-sync';
import { Button, Screen, styles } from '../ui';
import { formatLagos } from './NeedsAttentionScreen';

/** The shell's home. Shifts, sales and stock screens hang off it from P1.3 on. */
export function HomeScreen({
  device,
  session,
  sync,
  onLock,
  onSwitchUser,
  onNeedsAttention,
}: {
  device: RegisteredDevice;
  session: StaffSession;
  sync: SyncSnapshot | null;
  onLock: () => void;
  onSwitchUser: () => void;
  onNeedsAttention: () => void;
}) {
  return (
    <Screen
      title={`Hello, ${session.name}`}
      subtitle={`${sync?.stationName ?? device.stationName} · ${device.deviceName}`}
    >
      <Text style={styles.note}>Your staff number is {session.staffNumber}.</Text>
      <Text style={styles.note}>
        Shifts, sales and stock come to this screen in the next releases.
      </Text>
      <Text style={styles.note}>
        This device locks after {session.idleMinutes} minute{session.idleMinutes === 1 ? '' : 's'}{' '}
        without a touch.
      </Text>
      {sync ? <SyncStatus sync={sync} onNeedsAttention={onNeedsAttention} /> : null}
      <Button title="Lock now" variant="secondary" onPress={onLock} />
      <Button title="Switch user" variant="secondary" onPress={onSwitchUser} />
    </Screen>
  );
}

/** DEV-03 / NFR-01: work is saved on the device either way; this only says whether it has gone up. */
function SyncStatus({
  sync,
  onNeedsAttention,
}: {
  sync: SyncSnapshot;
  onNeedsAttention: () => void;
}) {
  const state = sync.connected ? 'Online' : 'Offline: work is saved on this device';
  const clock = clockWarning(sync.clockOffsetMs);
  const last = sync.lastSyncedAt
    ? `Last synced ${formatLagos(sync.lastSyncedAt)}`
    : 'Not synced yet';
  return (
    <View accessibilityLabel="Sync status" style={{ gap: 4 }}>
      {clock ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {clock}
        </Text>
      ) : null}
      <Text style={styles.label}>{state}</Text>
      <Text style={styles.note}>{last}</Text>
      <Text style={styles.note}>
        {sync.pending === 0
          ? 'Everything is uploaded.'
          : `${sync.pending} change${sync.pending === 1 ? '' : 's'} waiting to upload.`}
      </Text>
      {sync.attention.length > 0 ? (
        <Button title={`Needs attention (${sync.attention.length})`} onPress={onNeedsAttention} />
      ) : null}
    </View>
  );
}
