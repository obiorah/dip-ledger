import { useState } from 'react';
import { Text } from 'react-native';
import { t } from '../i18n';
import { LegalLinks } from '../legal-links';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { isInviteCode, isValidPin } from '@dip-ledger/domain';
import { PinEntry } from '../pin-pad';
import { ApiError, messageFor, type StaffSession, type StationApi } from '../api';
import { Button, ErrorText, Field, Screen, styles } from '../ui';

/** PLT-04: someone invited without email types their invite code here and chooses a PIN. */
export function JoinScreen({
  api,
  device,
  onJoined,
  onCancel,
}: {
  api: StationApi;
  device: RegisteredDevice;
  onJoined: (session: StaffSession) => void;
  onCancel: () => void;
}) {
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mismatch = confirm !== '' && confirm !== pin;
  const ready = isInviteCode(code) && isValidPin(pin) && confirm === pin;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      onJoined(await api.redeemInvite(device.credential, code.trim(), pin));
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.status === 404
          ? 'This invite code is wrong, used or expired. Ask a manager for a new one.'
          : messageFor(failure),
      );
    } finally {
      setBusy(false);
    }
  };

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
      {mismatch ? <Text style={styles.error}>{t('pin.mismatch')}</Text> : null}
      <ErrorText>{error}</ErrorText>
      <Button title={t('join.back')} variant="secondary" onPress={onCancel} disabled={busy} />
      <LegalLinks />
    </Screen>
  );
}
