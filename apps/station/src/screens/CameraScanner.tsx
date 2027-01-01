import { CameraView, useCameraPermissions } from 'expo-camera';
import { StyleSheet, Text, View } from 'react-native';
import { useCameraPermission } from '../camera-permission';
import { t } from '../i18n';
import { BackButton, Button, colors, ErrorText, Screen, styles as ui } from '../ui';
import type { QrScanner } from './RegisterScreen';

/** DEV-01: reads the registration QR code with the back camera. */
export const CameraScanner: QrScanner = ({ onScanned, onCancel }) => {
  const { permission, ask, refusedText } = useCameraPermission(useCameraPermissions);

  if (!permission)
    return (
      <Screen title={t('scan.title')} subtitle={t('scan.starting')}>
        {null}
      </Screen>
    );

  if (!permission.granted) {
    return (
      <Screen title={t('scan.title')} subtitle={t('scan.needsCamera')}>
        <Button title={t('scan.allow')} onPress={() => void ask()} />
        <ErrorText>{refusedText ? t(refusedText) : null}</ErrorText>
        <Button title={t('scan.typeInstead')} variant="secondary" onPress={onCancel} />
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
        <Text style={[ui.note, styles.hint]}>{t('scan.point')}</Text>
        <BackButton title={t('common.cancel')} onPress={onCancel} />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  fill: { flex: 1 },
  footer: { padding: 24, gap: 12, backgroundColor: colors.white },
  hint: { textAlign: 'center' },
});
