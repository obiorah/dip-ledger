import { useState } from 'react';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { isValidPin } from '@dip-ledger/domain';
import { messageFor, type StaffSession, type StationApi } from '../api';
import { Button, ErrorText, Field, Screen } from '../ui';

/**
 * PLT-07: the device locked after the idle timeout. The same person unlocks with their PIN, checked
 * by the server like a sign-in (wrong PINs count towards the lockout), or someone else takes over.
 */
export function LockScreen({
  api,
  device,
  session,
  onUnlocked,
  onSwitchUser,
}: {
  api: StationApi;
  device: RegisteredDevice;
  session: StaffSession;
  onUnlocked: (session: StaffSession) => void;
  onSwitchUser: () => void;
}) {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unlock = async () => {
    setBusy(true);
    setError(null);
    try {
      const fresh = await api.signIn(device.credential, session.staffNumber, pin);
      setPin('');
      onUnlocked(fresh);
    } catch (failure) {
      setPin('');
      setError(messageFor(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title="Locked" subtitle={`${session.name} (${session.staffNumber})`}>
      <Field
        label="PIN"
        value={pin}
        onChangeText={setPin}
        keyboardType="number-pad"
        secureTextEntry
        maxLength={6}
        autoFocus
      />
      <ErrorText>{error}</ErrorText>
      <Button
        title="Unlock"
        busy={busy}
        disabled={!isValidPin(pin)}
        onPress={() => void unlock()}
      />
      <Button title="Switch user" variant="secondary" onPress={onSwitchUser} disabled={busy} />
    </Screen>
  );
}
