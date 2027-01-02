import { useEffect, useState } from 'react';
import { BrandLockup } from '../brand';
import { t } from '../i18n';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { isValidPin } from '@dip-ledger/domain';
import { PinEntry } from '../pin-pad';
import type { KnownPerson } from '../offline-sign-in';
import { messageFor, type StaffSession, type StationApi } from '../api';
import { Text } from 'react-native';
import { Button, ErrorText, Notice, PrivateField, Screen, noteStyle } from '../ui';

/**
 * Walk P1.4: red is only for a shortage or a failure. A shift closed with no difference is a done note,
 * one over is the amber note, as the difference itself is coloured.
 */
export type SignInNoticeTone = 'alarm' | 'over' | 'ok';

/**
 * PLT-05: staff number and PIN on this registered device. Also the switch-user screen (PLT-07): whoever has signed
 * in here before taps their name, and the last digit of their PIN signs them in, so switching takes "Switch user",
 * the name and the PIN. Someone new types their staff number.
 */
export function SignInScreen({
  api,
  device,
  notice = null,
  noticeTone = 'alarm',
  people,
  onSignedIn,
  onJoin,
}: {
  api: StationApi;
  device: RegisteredDevice;
  /** Why the last person was signed out, when it was not their doing. */
  notice?: string | null;
  noticeTone?: SignInNoticeTone;
  /** PLT-07: who has signed in on this device before; without it, everyone types their number. */
  people?: () => Promise<KnownPerson[]>;
  onSignedIn: (session: StaffSession) => void;
  /** PLT-04: open the invite-code screen. */
  onJoin: () => void;
}) {
  const [staffNumber, setStaffNumber] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(noticeTone === 'alarm' ? notice : null);
  const [note, setNote] = useState<string | null>(noticeTone === 'alarm' ? null : notice);

  /** Null while it is read, which takes a moment. */
  const [known, setKnown] = useState<KnownPerson[] | null>(people ? null : []);
  const [picked, setPicked] = useState<KnownPerson | null>(null);
  const [typing, setTyping] = useState(false);
  /** After one wrong PIN the button signs in: their PIN may have another length now. */
  const [byItself, setByItself] = useState(true);
  useEffect(() => {
    if (!people) return;
    let live = true;
    people()
      .catch(() => [])
      .then((found) => live && setKnown(found))
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // Once, when the screen opens.
  }, []);

  const submit = async (typed = pin) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const session = await api.signIn(
        device.credential,
        picked ? picked.staffNumber : staffNumber.trim(),
        typed,
      );
      setPin('');
      onSignedIn(session);
    } catch (failure) {
      setByItself(false);
      setPin('');
      setError(messageFor(failure));
    } finally {
      setBusy(false);
    }
  };

  const onPin = (next: string) => {
    if (busy) return;
    setPin(next);
    if (byItself && picked?.pinLength === next.length) void submit(next);
  };
  const leave = (person: KnownPerson | null, number: boolean) => {
    setPicked(person);
    setTyping(number);
    setPin('');
    setError(null);
    setByItself(true);
  };
  const where = `${device.stationName} · ${device.tenantName}`;
  const said = (
    <>
      {note ? (
        <Notice tone={noticeTone === 'ok' ? 'ok' : 'warn'}>
          <Text style={noteStyle}>{note}</Text>
        </Notice>
      ) : null}
      <ErrorText>{error}</ErrorText>
    </>
  );

  if (!known) return <Screen header={<BrandLockup />} title={t('signIn.title')} subtitle={where} />;
  if (known.length > 0 && !picked && !typing)
    return (
      <Screen
        scroll
        header={<BrandLockup />}
        title={t('signIn.who')}
        subtitle={where}
        footer={note || error ? said : undefined}
      >
        {known.map((person) => (
          <Button
            key={person.staffNumber}
            title={person.name}
            label={t('signIn.person', { name: person.name, number: person.staffNumber })}
            onPress={() => leave(person, false)}
          />
        ))}
        <Button
          title={t('signIn.someoneElse')}
          variant="secondary"
          onPress={() => leave(null, true)}
        />
        <Button title={t('signIn.join')} variant="text" onPress={onJoin} />
      </Screen>
    );

  return (
    <Screen
      scroll
      onBack={known.length > 0 ? () => leave(null, false) : undefined}
      backDisabled={busy}
      header={<BrandLockup />}
      title={picked ? picked.name : t('signIn.title')}
      subtitle={picked ? t('signIn.number', { number: picked.staffNumber }) : where}
      footer={
        // A wrong PIN's error stays in view above the button, whatever is scrolled.
        <>
          {said}
          <Button
            title={t('signIn.submit')}
            busy={busy}
            disabled={(!picked && staffNumber.trim() === '') || !isValidPin(pin)}
            onPress={() => void submit()}
          />
        </>
      }
    >
      {picked ? null : (
        <PrivateField
          label={t('signIn.staffNumber')}
          value={staffNumber}
          onChangeText={setStaffNumber}
          keyboardType="number-pad"
          maxLength={20}
        />
      )}
      <PinEntry slots={[{ label: t('pin.pin'), value: pin, onChange: onPin }]} />
      {picked ? null : (
        <Button title={t('signIn.join')} variant="secondary" disabled={busy} onPress={onJoin} />
      )}
    </Screen>
  );
}
