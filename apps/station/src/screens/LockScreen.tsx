import { useState } from 'react';
import { BrandLockup } from '../brand';
import { t } from '../i18n';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { isValidPin } from '@dip-ledger/domain';
import { PinEntry } from '../pin-pad';
import { messageFor, type StaffSession, type StationApi } from '../api';
import { Button, ErrorText, Screen } from '../ui';

/**
 * PLT-07: the device locked after the idle timeout. The same person unlocks with their PIN, checked
 * like a sign-in (wrong PINs count towards the lockout), or someone else takes over.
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
    <Screen
      scroll
      header={<BrandLockup />}
      title={t('lock.title')}
      subtitle={t('lock.who', { name: session.name, number: session.staffNumber })}
      footer={
        // 07-lock: Unlock is the fixed footer; a PIN has 4 to 6 digits, so nothing is sent by itself.
        // A wrong PIN's error stays in view above the button.
        <>
          <ErrorText>{error}</ErrorText>
          <Button
            title={t('lock.unlock')}
            busy={busy}
            disabled={!isValidPin(pin)}
            onPress={() => void unlock()}
          />
        </>
      }
    >
      <PinEntry slots={[{ label: t('pin.pin'), value: pin, onChange: setPin }]} />
      <Button
        title={t('home.switchUser')}
        variant="secondary"
        onPress={onSwitchUser}
        disabled={busy}
      />
    </Screen>
  );
}
