import { useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { t } from '../i18n';
import { BackButton, Button, colors, Screen, styles as ui } from '../ui';
import type { BarcodeCamera } from './TillApp';

/** POS-02: the product barcodes a till reads (EAN, UPC, Code 128 and Code 39). */
export const TILL_BARCODE_TYPES = ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39'] as const;

/**
 * POS-02: reads one barcode with the back camera. expo-camera is loaded only when the cashier taps Scan,
 * so the till still opens on a build without it.
 */
export const BarcodeScanner: BarcodeCamera = ({ onScanned, onCancel, receipt = false }) => {
  const camera = useRef(loadCamera());
  const done = useRef(false);
  const module = camera.current;
  if (!module)
    return (
      <Screen title={t('till.scan')} subtitle={t('till.camera.newApp')}>
        <Button title={t('common.back')} variant="secondary" onPress={onCancel} />
      </Screen>
    );
  return (
    <Reader
      module={module}
      onScanned={onScanned}
      onCancel={onCancel}
      done={done}
      receipt={receipt}
    />
  );
};

type CameraModule = typeof import('expo-camera');

function loadCamera(): CameraModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-camera') as CameraModule;
  } catch {
    return null;
  }
}

function Reader({
  module,
  onScanned,
  onCancel,
  done,
  receipt,
}: {
  module: CameraModule;
  onScanned: (code: string) => void;
  onCancel: () => void;
  done: { current: boolean };
  receipt: boolean;
}) {
  const { CameraView, useCameraPermissions } = module;
  const [permission, requestPermission] = useCameraPermissions();
  if (!permission)
    return (
      <Screen title={t('till.scan')} subtitle={t('scan.starting')}>
        {null}
      </Screen>
    );
  if (!permission.granted)
    return (
      <Screen title={t('till.scan')} subtitle={t('scan.needsCamera')}>
        <Button title={t('scan.allow')} onPress={() => void requestPermission()} />
        <Button title={t('common.cancel')} variant="secondary" onPress={onCancel} />
      </Screen>
    );
  return (
    <View style={styles.fill}>
      <CameraView
        style={styles.fill}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: receipt ? ['qr'] : [...TILL_BARCODE_TYPES] }}
        onBarcodeScanned={({ data }) => {
          // The camera reports the same code many times a second: the first one counts.
          if (done.current) return;
          done.current = true;
          onScanned(data);
        }}
      />
      <View style={styles.footer}>
        <Text style={[ui.note, styles.hint]}>
          {t(receipt ? 'till.camera.receipt' : 'till.camera.point')}
        </Text>
        <BackButton title={t('common.cancel')} onPress={onCancel} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  footer: { padding: 24, gap: 12, backgroundColor: colors.white },
  hint: { textAlign: 'center' },
});
