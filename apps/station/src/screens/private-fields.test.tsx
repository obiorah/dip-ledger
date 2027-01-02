import { fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession, StationApi } from '../api';
import { ChangePinScreen } from './ChangePinScreen';
import { JoinScreen } from './JoinScreen';
import { LockScreen } from './LockScreen';
import { SignInScreen } from './SignInScreen';
import { enterPin } from '../testing/pin';

const DEVICE: RegisteredDevice = {
  tenantId: '0193f5d2-0000-4000-8000-000000000001',
  tenantName: 'Ade Petroleum',
  deviceId: '0193f5d2-0000-4000-8000-000000000002',
  deviceName: 'Pump tablet',
  stationId: '0193f5d2-0000-4000-8000-000000000003',
  stationName: 'Ikeja',
  credential: 'tenant.device.secret',
};

const SESSION: StaffSession = {
  token: 'token-1',
  userId: '0193f5d2-0000-4000-8000-000000000004',
  expiresAt: '2026-12-17T10:00:00.000Z',
  staffNumber: '0003',
  name: 'Bisi Ade',
  mustChangePin: false,
  idleMinutes: 5,
};

const api = {} as StationApi;
const noop = () => undefined;

function expectPrivate(label: string) {
  const input = screen.getByLabelText(label);
  expect(input.props.importantForAutofill).toBe('no');
  expect(input.props.autoComplete).toBe('off');
  expect(input.props.textContentType).toBe('none');
}

/** Every text input on screen (display-value queries match only text inputs), by its label. */
function textInputs(): string[] {
  return screen
    .queryAllByDisplayValue(/.*/, { includeHiddenElements: true })
    .map((input) => input.props.accessibilityLabel as string);
}

function signIn() {
  return render(<SignInScreen api={api} device={DEVICE} onSignedIn={noop} onJoin={noop} />);
}

describe('PLT-05 no autofill or password saving on a shared device', () => {
  it('PLT-05 keeps autofill off on the sign-in staff number', async () => {
    await signIn();
    expectPrivate('Staff number');
    expect(screen.getByLabelText('Staff number').props.secureTextEntry).toBeFalsy();
  });

  it('PLT-05 types PINs on an on-screen pad: no PIN screen has a text input for a PIN', async () => {
    await signIn();
    expect(textInputs()).toEqual(['Staff number']);

    await render(
      <LockScreen
        api={api}
        device={DEVICE}
        session={SESSION}
        onUnlocked={noop}
        onSwitchUser={noop}
      />,
    );
    expect(textInputs()).toEqual([]);

    await render(
      <JoinScreen Scanner={() => null} api={api} device={DEVICE} onJoined={noop} onCancel={noop} />,
    );
    expect(textInputs()).toEqual(['Invite code']);

    await render(<ChangePinScreen api={api} session={SESSION} onChanged={noop} onCancel={noop} />);
    expect(textInputs()).toEqual([]);
    for (const label of ['Temporary PIN', 'New PIN (4 to 6 digits)', 'New PIN again']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }
  });

  it('PLT-05 shows dots, never digits, and stops at 6 digits', async () => {
    await signIn();
    await enterPin('PIN', '12345678');

    expect(screen.getByTestId('PIN dots', { includeHiddenElements: true })).toHaveTextContent(
      '•'.repeat(6),
    );
    expect(screen.queryByText('123456')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Delete digit' }));
    expect(screen.getByTestId('PIN dots', { includeHiddenElements: true })).toHaveTextContent(
      '•'.repeat(5),
    );
  });

  it('PLT-05 a screen reader hears "Digit entered, N entered" and never the digit', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    announce.mockClear();
    await signIn();
    await enterPin('PIN', '9071');
    await fireEvent.press(screen.getByRole('button', { name: 'Delete digit' }));

    expect(announce.mock.calls.map(([text]) => text)).toEqual([
      'Digit entered, 1 entered',
      'Digit entered, 2 entered',
      'Digit entered, 3 entered',
      'Digit entered, 4 entered',
      'Digit deleted, 3 entered',
    ]);
    // The PIN display gives only its count; the dots are hidden from the screen reader.
    expect(screen.getByRole('button', { name: 'PIN' }).props.accessibilityValue).toEqual({
      text: '3 entered',
    });
    expect(screen.getByTestId('PIN dots', { includeHiddenElements: true }).props).toMatchObject({
      importantForAccessibility: 'no-hide-descendants',
    });
    announce.mockRestore();
  });

  it('PLT-05 announces a 6-digit PIN the same way, with no total', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    announce.mockClear();
    await signIn();
    await enterPin('PIN', '135790');
    expect(announce).toHaveBeenLastCalledWith('Digit entered, 6 entered');
    announce.mockRestore();
  });

  it('PLT-05 the pad fills in the PIN that was tapped, on a screen with several', async () => {
    await render(
      <JoinScreen Scanner={() => null} api={api} device={DEVICE} onJoined={noop} onCancel={noop} />,
    );
    await enterPin('Choose a PIN (4 to 6 digits)', '2468');
    await enterPin('PIN again', '24');

    expect(
      screen.getByRole('button', { name: 'Choose a PIN (4 to 6 digits)' }).props.accessibilityValue,
    ).toEqual({ text: '4 entered' });
    expect(screen.getByRole('button', { name: 'PIN again' }).props.accessibilityValue).toEqual({
      text: '2 entered',
    });
    expect(screen.getByRole('button', { name: 'PIN again' }).props.accessibilityState).toEqual(
      expect.objectContaining({ selected: true }),
    );
  });
});

describe('PLT-07 BR-SHF-07 the note after a shift is closed (P1.4 walk)', () => {
  const closed = (notice: string, noticeTone: 'alarm' | 'over' | 'ok') =>
    render(
      <SignInScreen
        api={api}
        device={DEVICE}
        notice={notice}
        noticeTone={noticeTone}
        onSignedIn={noop}
        onJoin={noop}
      />,
    );

  it('PLT-07 says a shift closed with no difference as a plain note, never in red', async () => {
    await closed('Your shift is closed. No difference.', 'ok');
    expect(screen.getByText('Your shift is closed. No difference.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('PLT-07 says a shift over as a note, not an alarm', async () => {
    await closed('Your shift is closed. Over by ₦500.00.', 'over');
    expect(screen.getByText('Your shift is closed. Over by ₦500.00.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('PLT-07 keeps a shortage, and a failure, in red', async () => {
    await closed('Your shift is closed. Short by ₦500.00.', 'alarm');
    expect(screen.getByRole('alert')).toBeTruthy();
    await render(
      <SignInScreen
        api={api}
        device={DEVICE}
        notice="Your session was ended. Sign in again."
        onSignedIn={noop}
        onJoin={noop}
      />,
    );
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});
