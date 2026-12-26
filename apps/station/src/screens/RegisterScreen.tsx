import { useRef, useState, type ComponentType } from 'react';
import { Text } from 'react-native';
import { registrationCodeFrom, type RegisteredDevice } from '@dip-ledger/contracts';
import { isInviteCode } from '@dip-ledger/domain';
import { messageFor, type StationApi } from '../api';
import { t } from '../i18n';
import { Button, ErrorText, Field, Screen, styles } from '../ui';

/** Shows the camera and reports the text of the first QR code it reads. */
export type QrScanner = ComponentType<{ onScanned: (text: string) => void; onCancel: () => void }>;

/**
 * DEV-01: a manager shows a QR code on the web (or reads out its 8-character code); the app redeems
 * it once and keeps the device credential.
 */
export function RegisterScreen({
  api,
  Scanner,
  onRegistered,
}: {
  api: StationApi;
  Scanner: QrScanner;
  onRegistered: (device: RegisteredDevice) => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The camera reports the same code many times a second; redeem it once.
  const redeeming = useRef(false);

  const redeem = async (text: string) => {
    if (redeeming.current) return;
    redeeming.current = true;
    setBusy(true);
    setError(null);
    try {
      const device = await api.registerDevice(text);
      await onRegistered(device);
    } catch (failure) {
      setError(messageFor(failure));
      setScanning(false);
    } finally {
      redeeming.current = false;
      setBusy(false);
    }
  };

  if (scanning) {
    return (
      <Scanner
        onScanned={(text) => {
          if (!isInviteCode(registrationCodeFrom(text))) {
            setScanning(false);
            setError('That QR code is not a Dip Ledger device code.');
            return;
          }
          void redeem(text);
        }}
        onCancel={() => setScanning(false)}
      />
    );
  }

  return (
    <Screen scroll title={t('register.title')} subtitle={t('register.how')}>
      <Button title={t('scan.title')} onPress={() => setScanning(true)} disabled={busy} />
      <Text style={styles.note}>{t('register.orType')}</Text>
      <Field
        label={t('register.code')}
        value={code}
        onChangeText={setCode}
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={12}
        placeholder="ABCD2345"
      />
      <ErrorText>{error}</ErrorText>
      <Button
        title={t('register.register')}
        busy={busy}
        disabled={!isInviteCode(code)}
        onPress={() => void redeem(code)}
        variant="secondary"
      />
    </Screen>
  );
}
