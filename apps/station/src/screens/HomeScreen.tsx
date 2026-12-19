import { Text } from 'react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession } from '../api';
import type { SyncSnapshot } from '../sync/local-sync';
import type { SyncResult } from '../sync/sync-now';
import { FuelPriceBoard } from '../FuelPriceBoard';
import { SyncIndicator } from '../SyncIndicator';
import { Button, Screen, styles } from '../ui';

/** The shell's home. Shifts, sales and stock screens hang off it from P1.3 on. */
export function HomeScreen({
  device,
  session,
  sync,
  onLock,
  onSwitchUser,
  onNeedsAttention,
  onSyncNow,
  onPumps,
  now,
}: {
  device: RegisteredDevice;
  session: StaffSession;
  sync: SyncSnapshot | null;
  onLock: () => void;
  onSwitchUser: () => void;
  onNeedsAttention: () => void;
  onSyncNow: () => Promise<SyncResult>;
  onPumps: () => void;
  now?: () => number;
}) {
  return (
    <Screen
      scroll
      title={`Hello, ${session.name}`}
      subtitle={`${sync?.stationName ?? device.stationName} · ${device.deviceName}`}
    >
      {sync ? (
        <FuelPriceBoard
          fuel={sync.fuel}
          stationId={device.stationId}
          clockOffsetMs={sync.clockOffsetMs}
          now={now}
        />
      ) : null}
      <Text style={styles.note}>Your staff number is {session.staffNumber}.</Text>
      <Text style={styles.note}>
        Shifts, sales and stock come to this screen in the next releases.
      </Text>
      <Text style={styles.note}>
        This device locks after {session.idleMinutes} minute{session.idleMinutes === 1 ? '' : 's'}{' '}
        without a touch.
      </Text>
      {sync ? (
        <SyncIndicator sync={sync} onSyncNow={onSyncNow} onNeedsAttention={onNeedsAttention} />
      ) : null}
      {session.permissions?.includes('pump.service.set') ? (
        <Button title="Pumps" variant="secondary" onPress={onPumps} />
      ) : null}
      <Button title="Lock now" variant="secondary" onPress={onLock} />
      <Button title="Switch user" variant="secondary" onPress={onSwitchUser} />
    </Screen>
  );
}
