import { Text } from 'react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession } from '../api';
import { Button, Screen, styles } from '../ui';

/** The shell's home. Shifts, sales and stock screens hang off it from P1.3 on. */
export function HomeScreen({
  device,
  session,
  onLock,
  onSwitchUser,
}: {
  device: RegisteredDevice;
  session: StaffSession;
  onLock: () => void;
  onSwitchUser: () => void;
}) {
  return (
    <Screen
      title={`Hello, ${session.name}`}
      subtitle={`${device.stationName} · ${device.deviceName}`}
    >
      <Text style={styles.note}>Your staff number is {session.staffNumber}.</Text>
      <Text style={styles.note}>
        Shifts, sales and stock come to this screen in the next releases.
      </Text>
      <Text style={styles.note}>
        This device locks after {session.idleMinutes} minute{session.idleMinutes === 1 ? '' : 's'}{' '}
        without a touch.
      </Text>
      <Button title="Lock now" variant="secondary" onPress={onLock} />
      <Button title="Switch user" variant="secondary" onPress={onSwitchUser} />
    </Screen>
  );
}
