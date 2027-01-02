import { useState } from 'react';
import { Text } from 'react-native';
import { t } from '../i18n';
import { LegalLinks } from '../legal-links';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { isInviteCode, isSimplePin, isValidPin, SIMPLE_PIN_TEXT } from '@dip-ledger/domain';
import { PinEntry } from '../pin-pad';
import { ApiError, messageFor, type StaffSession, type StationApi } from '../api';
import { Button, ErrorText, Field, Screen, styles } from '../ui';
import type { QrScanner } from './RegisterScreen';

/**
 * PLT-04: someone invited without email scans the QR code of their invitation, or types its code, and chooses a PIN.
 * The code works once: the server ends the invitation when it is used.
 */
export function JoinScreen({
  api,
  device,
  Scanner,
  onJoined,
  onCancel,
}: {
  api: StationApi;
  device: RegisteredDevice;
  Scanner: QrScanner;
  onJoined: (session: StaffSession) => void;
  onCancel: () => void;
}) {
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mismatch = confirm !== '' && confirm !== pin;
  const simple = isSimplePin(pin);
  const ready = !simple && isInviteCode(code) && isValidPin(pin) && confirm === pin;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      onJoined(await api.redeemInvite(device.credential, code.trim(), pin));
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.status === 404
          ? t('join.wrongCode')
          : messageFor(failure),
      );
    } finally {
      setBusy(false);
    }
  };

  if (scanning)
    return (
      <Scanner
        onScanned={(text) => {
          setScanning(false);
          // A device's registration, a receipt or a stranger's code: nothing of it goes to the server.
          if (!isInviteCode(text)) return setError(t('join.notAnInvite'));
          setError(null);
          setCode(text.trim());
        }}
        onCancel={() => setScanning(false)}
      />
    );

  return (
    <Screen
      scroll
      title={t('join.title')}
      subtitle={`${device.stationName} · ${device.tenantName}`}
      footer={
        <Button
          title={t('join.join')}
          busy={busy}
          disabled={!ready}
          onPress={() => void submit()}
        />
      }
    >
      <Button
        title={t('scan.title')}
        variant="secondary"
        onPress={() => setScanning(true)}
        disabled={busy}
      />
      <Text style={styles.note}>{t('join.orType')}</Text>
      <Field
        label={t('join.code')}
        value={code}
        onChangeText={setCode}
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={20}
      />
      <PinEntry
        slots={[
          { label: t('pin.choose'), value: pin, onChange: setPin },
          { label: t('pin.again'), value: confirm, onChange: setConfirm },
        ]}
      />
      {simple ? <ErrorText>{SIMPLE_PIN_TEXT}</ErrorText> : null}
      {mismatch ? <Text style={styles.error}>{t('pin.mismatch')}</Text> : null}
      <ErrorText>{error}</ErrorText>
      <Button title={t('join.back')} variant="secondary" onPress={onCancel} disabled={busy} />
      <LegalLinks />
    </Screen>
  );
}
