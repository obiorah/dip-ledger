import { fireEvent, render, screen } from '@testing-library/react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession, StationApi } from '../api';
import { ChangePinScreen } from './ChangePinScreen';
import { JoinScreen } from './JoinScreen';
import { LockScreen } from './LockScreen';
import { SignInScreen } from './SignInScreen';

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

describe('PLT-05 no autofill or password saving on a shared device', () => {
  it('PLT-05 turns off autofill on the sign-in staff number and PIN', async () => {
    await render(<SignInScreen api={api} device={DEVICE} onSignedIn={noop} onJoin={noop} />);
    expectPrivate('Staff number');
    expectPrivate('PIN');
  });

  it('PLT-05 turns off autofill on the lock screen PIN', async () => {
    await render(
      <LockScreen
        api={api}
        device={DEVICE}
        session={SESSION}
        onUnlocked={noop}
        onSwitchUser={noop}
      />,
    );
    expectPrivate('PIN');
  });

  it('PLT-05 turns off autofill on the PINs chosen when joining', async () => {
    await render(<JoinScreen api={api} device={DEVICE} onJoined={noop} onCancel={noop} />);
    expectPrivate('Choose a PIN (4 to 6 digits)');
    expectPrivate('PIN again');
  });

  it('PLT-05 turns off autofill on every PIN when changing it', async () => {
    await render(<ChangePinScreen api={api} session={SESSION} onChanged={noop} onCancel={noop} />);
    expectPrivate('Temporary PIN');
    expectPrivate('New PIN (4 to 6 digits)');
    expectPrivate('New PIN again');
  });

  it('PLT-05 a PIN is never a password field, so Android has no password to offer to save', async () => {
    const onChangeText = jest.fn();
    await render(<SignInScreen api={api} device={DEVICE} onSignedIn={noop} onJoin={noop} />);
    for (const label of ['Staff number', 'PIN']) {
      expect(screen.getByLabelText(label).props.secureTextEntry).toBeFalsy();
    }
    await render(
      <ChangePinScreen api={api} session={SESSION} onChanged={onChangeText} onCancel={noop} />,
    );
    for (const label of ['Temporary PIN', 'New PIN (4 to 6 digits)', 'New PIN again']) {
      expect(screen.getByLabelText(label).props.secureTextEntry).toBeFalsy();
    }
  });

  it('PLT-05 shows dots, not digits, and keeps only digits', async () => {
    await render(<SignInScreen api={api} device={DEVICE} onSignedIn={noop} onJoin={noop} />);
    await fireEvent.changeText(screen.getByLabelText('PIN'), '12a34');

    expect(screen.getByLabelText('PIN').props.value).toBe('1234');
    expect(screen.getByTestId('PIN dots', { includeHiddenElements: true })).toHaveTextContent(
      '\u2022\u2022\u2022\u2022',
    );
    expect(screen.queryByText('1234')).toBeNull();
  });
});
