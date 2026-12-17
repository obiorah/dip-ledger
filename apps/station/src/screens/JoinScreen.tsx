import { useState } from 'react';
import { Text } from 'react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { isInviteCode, isValidPin } from '@dip-ledger/domain';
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
      title="Join with an invite code"
      subtitle={`${device.stationName} · ${device.tenantName}`}
    >
      <Field
        label="Invite code"
        value={code}
        onChangeText={setCode}
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={20}
      />
      <Field
        label="Choose a PIN (4 to 6 digits)"
        value={pin}
        onChangeText={setPin}
        keyboardType="number-pad"
        secureTextEntry
        maxLength={6}
      />
      <Field
        label="PIN again"
        value={confirm}
        onChangeText={setConfirm}
        keyboardType="number-pad"
        secureTextEntry
        maxLength={6}
      />
      {mismatch ? <Text style={styles.error}>The PINs don't match.</Text> : null}
      <ErrorText>{error}</ErrorText>
      <Button title="Join" busy={busy} disabled={!ready} onPress={() => void submit()} />
      <Button title="Back to sign in" variant="secondary" onPress={onCancel} disabled={busy} />
    </Screen>
  );
}
