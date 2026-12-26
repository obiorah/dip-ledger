import { useState } from 'react';
import { BrandLockup } from '../brand';
import { t } from '../i18n';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { isValidPin } from '@dip-ledger/domain';
import { PinEntry } from '../pin-pad';
import { messageFor, type StaffSession, type StationApi } from '../api';
import { Button, ErrorText, PrivateField, Screen } from '../ui';

/** PLT-05: staff number and PIN on this registered device. Also the switch-user screen. */
export function SignInScreen({
  api,
  device,
  notice = null,
  onSignedIn,
  onJoin,
}: {
  api: StationApi;
  device: RegisteredDevice;
  /** Why the last person was signed out, when it was not their doing. */
  notice?: string | null;
  onSignedIn: (session: StaffSession) => void;
  /** PLT-04: open the invite-code screen. */
  onJoin: () => void;
}) {
  const [staffNumber, setStaffNumber] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(notice);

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
    <Screen
      scroll
      header={<BrandLockup />}
      title={t('signIn.title')}
      subtitle={`${device.stationName} · ${device.tenantName}`}
      footer={
        // A wrong PIN's error stays in view above the button, whatever is scrolled.
        <>
          <ErrorText>{error}</ErrorText>
          <Button
            title={t('signIn.submit')}
            busy={busy}
            disabled={staffNumber.trim() === '' || !isValidPin(pin)}
            onPress={() => void submit()}
          />
        </>
      }
    >
      <PrivateField
        label={t('signIn.staffNumber')}
        value={staffNumber}
        onChangeText={setStaffNumber}
        keyboardType="number-pad"
        maxLength={20}
      />
      <PinEntry slots={[{ label: t('pin.pin'), value: pin, onChange: setPin }]} />
      <Button title={t('signIn.join')} variant="secondary" disabled={busy} onPress={onJoin} />
    </Screen>
  );
}
