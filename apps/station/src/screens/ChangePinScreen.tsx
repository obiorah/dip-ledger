import { useState } from 'react';
import { Text } from 'react-native';
import { t } from '../i18n';
import { isSimplePin, isValidPin, SIMPLE_PIN_TEXT } from '@dip-ledger/domain';
import { PinEntry } from '../pin-pad';
import { ApiError, messageFor, type StaffSession, type StationApi } from '../api';
import { BackButton, Button, ErrorText, Screen, styles } from '../ui';

/**
 * PLT-06: after a manager resets a PIN, the staff member chooses a new one before anything else. PLT-05: so does
 * somebody whose PIN is too easy to guess, when they sign in with a connection.
 */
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
  const simple = isSimplePin(newPin);
  const reset = session.mustChangePin || !session.pinTooSimple;
  const ready = !simple && isValidPin(currentPin) && isValidPin(newPin) && confirm === newPin;

  const submit = async () => {
    if (newPin === currentPin) {
      setError(t(reset ? 'pin.sameAsTemporary' : 'pin.sameAsNow'));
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
          ? t(reset ? 'pin.temporaryWrong' : 'pin.nowWrong')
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
      subtitle={t(reset ? 'pin.wasReset' : 'pin.tooSimple', { name: session.name })}
      footer={
        <Button title={t('pin.save')} busy={busy} disabled={!ready} onPress={() => void submit()} />
      }
    >
      <PinEntry
        slots={[
          {
            label: t(reset ? 'pin.temporary' : 'pin.now'),
            value: currentPin,
            onChange: setCurrentPin,
          },
          { label: t('pin.new'), value: newPin, onChange: setNewPin },
          { label: t('pin.newAgain'), value: confirm, onChange: setConfirm },
        ]}
      />
      {simple ? <ErrorText>{SIMPLE_PIN_TEXT}</ErrorText> : null}
      {mismatch ? <Text style={styles.error}>{t('pin.newMismatch')}</Text> : null}
      <ErrorText>{error}</ErrorText>
      <BackButton title={t('common.cancel')} onPress={onCancel} disabled={busy} />
    </Screen>
  );
}
