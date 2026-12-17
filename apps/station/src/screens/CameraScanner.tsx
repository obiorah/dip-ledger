import { CameraView, useCameraPermissions } from 'expo-camera';
import { StyleSheet, Text, View } from 'react-native';
import { Button, Screen, styles as ui } from '../ui';
import type { QrScanner } from './RegisterScreen';

/** DEV-01: reads the registration QR code with the back camera. */
export const CameraScanner: QrScanner = ({ onScanned, onCancel }) => {
  const [permission, requestPermission] = useCameraPermissions();

  if (!permission)
    return (
      <Screen title="Scan QR code" subtitle="Starting the camera…">
        {null}
      </Screen>
    );

  if (!permission.granted) {
    return (
      <Screen title="Scan QR code" subtitle="Dip Ledger needs the camera to read the code.">
        <Button title="Allow camera" onPress={() => void requestPermission()} />
        <Button title="Type the code instead" variant="secondary" onPress={onCancel} />
      </Screen>
    );
  }

  return (
    <View style={styles.fill}>
      <CameraView
        style={styles.fill}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={({ data }) => onScanned(data)}
      />
      <View style={styles.footer}>
        <Text style={[ui.note, styles.hint]}>
          Point the camera at the code on the manager's screen.
        </Text>
        <Button title="Cancel" variant="secondary" onPress={onCancel} />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  fill: { flex: 1 },
  footer: { padding: 24, gap: 12, backgroundColor: '#FFFFFF' },
  hint: { textAlign: 'center' },
});
