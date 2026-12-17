import { useState } from 'react';
import { Text } from 'react-native';
import { isValidPin } from '@dip-ledger/domain';
import { ApiError, messageFor, type StaffSession, type StationApi } from '../api';
import { Button, ErrorText, Field, Screen, styles } from '../ui';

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
    <Screen title="Choose a new PIN" subtitle={`${session.name}, your PIN was reset by a manager.`}>
      <Field
        label="Temporary PIN"
        value={currentPin}
        onChangeText={setCurrentPin}
        keyboardType="number-pad"
        secureTextEntry
        maxLength={6}
      />
      <Field
        label="New PIN (4 to 6 digits)"
        value={newPin}
        onChangeText={setNewPin}
        keyboardType="number-pad"
        secureTextEntry
        maxLength={6}
      />
      <Field
        label="New PIN again"
        value={confirm}
        onChangeText={setConfirm}
        keyboardType="number-pad"
        secureTextEntry
        maxLength={6}
      />
      {mismatch ? <Text style={styles.error}>The new PINs don't match.</Text> : null}
      <ErrorText>{error}</ErrorText>
      <Button title="Save PIN" busy={busy} disabled={!ready} onPress={() => void submit()} />
      <Button title="Cancel" variant="secondary" onPress={onCancel} disabled={busy} />
    </Screen>
  );
}
