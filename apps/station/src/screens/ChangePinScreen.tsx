import { useState } from 'react';
import { Text } from 'react-native';
import { t } from '../i18n';
import { isValidPin } from '@dip-ledger/domain';
import { PinEntry } from '../pin-pad';
import { ApiError, messageFor, type StaffSession, type StationApi } from '../api';
import { BackButton, Button, ErrorText, Screen, styles } from '../ui';

/** PLT-06: after a manager resets a PIN, the staff member chooses a new one before anything else. */
export function ChangePinScreen({
  api,
  session,
  onChanged,
  onCancel,
}: {
  api: StationApi;
  session: StaffSession;
  onChanged: () => void;
  onCancel: () => void;
}) {
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mismatch = confirm !== '' && confirm !== newPin;
  const ready = isValidPin(currentPin) && isValidPin(newPin) && confirm === newPin;

  const submit = async () => {
    if (newPin === currentPin) {
      setError('Choose a PIN different from the temporary one.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.changePin(session.token, currentPin, newPin);
      onChanged();
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.code === 'WRONG_PIN'
          ? 'The temporary PIN is wrong.'
          : messageFor(failure),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen
      scroll
      title={t('pin.chooseNew')}
      subtitle={t('pin.wasReset', { name: session.name })}
      footer={
        <Button title={t('pin.save')} busy={busy} disabled={!ready} onPress={() => void submit()} />
      }
    >
      <PinEntry
        slots={[
          { label: t('pin.temporary'), value: currentPin, onChange: setCurrentPin },
          { label: t('pin.new'), value: newPin, onChange: setNewPin },
          { label: t('pin.newAgain'), value: confirm, onChange: setConfirm },
        ]}
      />
      {mismatch ? <Text style={styles.error}>{t('pin.newMismatch')}</Text> : null}
      <ErrorText>{error}</ErrorText>
      <BackButton title={t('common.cancel')} onPress={onCancel} disabled={busy} />
    </Screen>
  );
}
