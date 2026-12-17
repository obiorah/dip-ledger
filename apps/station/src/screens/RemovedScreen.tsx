import { Text } from 'react-native';
import { Button, Screen, styles } from '../ui';

/** DEV-02: shown once a manager has removed this device and the app has wiped its business data. */
export function RemovedScreen({
  tenantName,
  onRegisterAgain,
}: {
  tenantName: string;
  onRegisterAgain: () => void;
}) {
  return (
    <Screen title="This device was removed" subtitle={tenantName}>
      <Text style={styles.note}>
        A manager removed this device from {tenantName}. Its registration and the business data on
        it have been cleared.
      </Text>
      <Text style={styles.note}>
        To use it again, ask a manager for a new device code and register it.
      </Text>
      <Button title="Register this device again" onPress={onRegisterAgain} />
    </Screen>
  );
}
