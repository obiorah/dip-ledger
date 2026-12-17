import { useState } from 'react';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { isValidPin } from '@dip-ledger/domain';
import { messageFor, type StaffSession, type StationApi } from '../api';
import { Button, ErrorText, Field, Screen } from '../ui';

/** PLT-05: staff number and PIN on this registered device. Also the switch-user screen. */
export function SignInScreen({
  api,
  device,
  onSignedIn,
  onJoin,
}: {
  api: StationApi;
  device: RegisteredDevice;
  onSignedIn: (session: StaffSession) => void;
  /** PLT-04: open the invite-code screen. */
  onJoin: () => void;
}) {
  const [staffNumber, setStaffNumber] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const session = await api.signIn(device.credential, staffNumber.trim(), pin);
      setPin('');
      onSignedIn(session);
    } catch (failure) {
      setPin('');
      setError(messageFor(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title="Sign in" subtitle={`${device.stationName} · ${device.tenantName}`}>
      <Field
        label="Staff number"
        value={staffNumber}
        onChangeText={setStaffNumber}
        keyboardType="number-pad"
        maxLength={20}
      />
      <Field
        label="PIN"
        value={pin}
        onChangeText={setPin}
        keyboardType="number-pad"
        secureTextEntry
        maxLength={6}
      />
      <ErrorText>{error}</ErrorText>
      <Button
        title="Sign in"
        busy={busy}
        disabled={staffNumber.trim() === '' || !isValidPin(pin)}
        onPress={() => void submit()}
      />
      <Button
        title="New here? Use your invite code"
        variant="secondary"
        disabled={busy}
        onPress={onJoin}
      />
    </Screen>
  );
}
