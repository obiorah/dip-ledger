import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { BackHandler, Pressable, Text } from 'react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { SIMPLE_PIN_TEXT } from '@dip-ledger/domain';
import { ApiError, type StaffSession, type StationApi } from './api';
import { memoryDeviceStore } from './device-store';
import { idleFor } from './idle';
import type { QrScanner } from './screens/RegisterScreen';
import { StationApp } from './StationApp';
import { enterPin } from './testing/pin';
import { memoryLocalSync } from './sync/local-sync';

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
  // PLT-05: the app locks when this passes, and these tests run on the real clock.
  expiresAt: new Date(Date.now() + 12 * 3_600_000).toISOString(),
  staffNumber: '0003',
  name: 'Bisi Ade',
  mustChangePin: false,
  idleMinutes: 5,
};

function fakeApi(overrides: Partial<StationApi> = {}): jest.Mocked<StationApi> {
  return {
    registerDevice: jest.fn(async () => DEVICE),
    signIn: jest.fn(async () => SESSION),
    redeemInvite: jest.fn(async () => ({ ...SESSION, staffNumber: '0007', name: 'Chidi Okafor' })),
    changePin: jest.fn(async () => undefined),
    signOut: jest.fn(async () => undefined),
    syncToken: jest.fn(async () => ({
      token: 'sync-token',
      endpoint: 'http://localhost:8080',
      expiresAt: '2026-12-17T10:05:00.000Z',
      features: {},
      serverTime: '2026-12-17T10:00:00.000Z',
      minimumAppVersion: null,
    })),
    syncUpload: jest.fn(async () => ({ results: [], deviceRevoked: false })),
    syncDecisions: jest.fn(async () => ({ decisions: [] })),
    ...overrides,
  } as jest.Mocked<StationApi>;
}

/** Stands in for the camera: one button that "scans" the given text. */
function scannerReading(text: string): QrScanner {
  return function FakeScanner({ onScanned }) {
    return (
      <Pressable accessibilityRole="button" onPress={() => onScanned(text)}>
        <Text>Fake camera</Text>
      </Pressable>
    );
  };
}

async function signInAs(staffNumber: string, pin: string) {
  await fireEvent.changeText(screen.getByLabelText('Staff number'), staffNumber);
  await enterPin('PIN', pin);
  await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
}

describe('DEV-01 registering the device', () => {
  it('DEV-01 registers with a typed 8-character code and keeps the device', async () => {
    const api = fakeApi();
    const store = memoryDeviceStore();
    await render(<StationApp api={api} store={store} Scanner={scannerReading('')} />);

    expect(await screen.findByText('Register this device')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Device code'), 'abcd-2345');
    await fireEvent.press(screen.getByRole('button', { name: 'Register' }));

    expect(api.registerDevice).toHaveBeenCalledWith('abcd-2345');
    expect(await store.load()).toEqual(DEVICE);
    expect(await screen.findByText('Ikeja · Ade Petroleum')).toBeTruthy();
  });

  it('DEV-01 registers by scanning the QR code from the web', async () => {
    const api = fakeApi();
    const store = memoryDeviceStore();
    await render(
      <StationApp api={api} store={store} Scanner={scannerReading('dipledger:device:ABCD2345')} />,
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Scan QR code' }));
    await fireEvent.press(screen.getByText('Fake camera'));

    expect(api.registerDevice).toHaveBeenCalledWith('dipledger:device:ABCD2345');
    expect(await store.load()).toEqual(DEVICE);
  });

  it('DEV-01 ignores a QR code that is not a Dip Ledger device code', async () => {
    const api = fakeApi();
    await render(
      <StationApp
        api={api}
        store={memoryDeviceStore()}
        Scanner={scannerReading('https://example.com')}
      />,
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Scan QR code' }));
    await fireEvent.press(screen.getByText('Fake camera'));
    expect(api.registerDevice).not.toHaveBeenCalled();
    expect(screen.getByText('That QR code is not a Dip Ledger device code.')).toBeTruthy();
  });

  it('DEV-01 says so when the code is wrong, used or expired', async () => {
    const api = fakeApi({
      registerDevice: jest.fn(async () => {
        throw new ApiError(400, 'REGISTRATION_CODE_INVALID', 'invalid');
      }),
    });
    const store = memoryDeviceStore();
    await render(<StationApp api={api} store={store} Scanner={scannerReading('')} />);
    await fireEvent.changeText(await screen.findByLabelText('Device code'), 'ABCD2345');
    await fireEvent.press(screen.getByRole('button', { name: 'Register' }));
    expect(
      screen.getByText('This code is wrong, used or expired. Ask a manager for a new one.'),
    ).toBeTruthy();
    expect(await store.load()).toBeNull();
  });
});

describe('PLT-05 staff sign-in on the device', () => {
  it('PLT-05 signs in with staff number and PIN and shows the home screen', async () => {
    const api = fakeApi();
    await render(
      <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={scannerReading('')} />,
    );
    await screen.findByText('Ikeja · Ade Petroleum');
    await signInAs('0003', '1357');
    expect(api.signIn).toHaveBeenCalledWith(DEVICE.credential, '0003', '1357');
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();
  });

  it('PLT-05 shows the reason for a refused sign-in', async () => {
    const api = fakeApi({
      signIn: jest.fn(async () => {
        throw new ApiError(423, 'PIN_LOCKED', 'locked');
      }),
    });
    await render(
      <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={scannerReading('')} />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '9999');
    expect(
      screen.getByText('Too many wrong PINs on this device. Ask a manager to unlock you.'),
    ).toBeTruthy();
  });

  it('PLT-06 asks for a new PIN after a reset before anything else', async () => {
    const api = fakeApi({ signIn: jest.fn(async () => ({ ...SESSION, mustChangePin: true })) });
    await render(
      <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={scannerReading('')} />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    expect(screen.getByText('Choose a new PIN')).toBeTruthy();

    await enterPin('Temporary PIN', '1357');
    await enterPin('New PIN (4 to 6 digits)', '2468');
    await enterPin('New PIN again', '2468');
    await fireEvent.press(screen.getByRole('button', { name: 'Save PIN' }));
    expect(api.changePin).toHaveBeenCalledWith('token-1', '1357', '2468');
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();
  });
});

describe('PLT-05 a PIN that is easy to guess', () => {
  const app = (api: ReturnType<typeof fakeApi>) =>
    render(<StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={scannerReading('')} />);

  it('PLT-05 somebody who still has one chooses another at the sign-in, and no simple one', async () => {
    const api = fakeApi({ signIn: jest.fn(async () => ({ ...SESSION, pinTooSimple: true })) });
    await app(api);
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1234');
    expect(
      screen.getByText('Bisi Ade, your PIN is too easy to guess. Choose another one.'),
    ).toBeTruthy();
    await enterPin('Your PIN now', '1234');
    await enterPin('New PIN (4 to 6 digits)', '1212');
    await enterPin('New PIN again', '1212');
    expect(screen.getByText(SIMPLE_PIN_TEXT)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save PIN' })).toBeDisabled();
    for (const slot of ['New PIN (4 to 6 digits)', 'New PIN again']) {
      await fireEvent.press(screen.getByRole('button', { name: slot }));
      for (let i = 0; i < 4; i++)
        await fireEvent.press(screen.getByRole('button', { name: 'Delete digit' }));
    }
    await enterPin('New PIN (4 to 6 digits)', '4826');
    await enterPin('New PIN again', '4826');
    await fireEvent.press(screen.getByRole('button', { name: 'Save PIN' }));
    expect(api.changePin).toHaveBeenCalledWith('token-1', '1234', '4826');
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();
  });

  it('PLT-05 somebody who joins cannot choose one', async () => {
    await app(fakeApi());
    await fireEvent.press(await screen.findByText('New here? Use your invite code'));
    await fireEvent.changeText(screen.getByLabelText('Invite code'), 'ABCD-2345');
    await enterPin('Choose a PIN (4 to 6 digits)', '1987');
    await enterPin('PIN again', '1987');
    expect(screen.getByText(SIMPLE_PIN_TEXT)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Join' })).toBeDisabled();
  });
});

describe('ROLE-05 rights that change while somebody is signed in', () => {
  const BISI = {
    userId: SESSION.userId,
    staffNumber: '0003',
    name: 'Bisi Ade',
    maySignIn: true,
    permissions: ['pump.service.set'],
    mustChangePin: false,
    pinSetAt: '2026-12-20T09:00:00.000Z',
  };
  const start = async (permissions: string[]) => {
    const api = fakeApi({ signIn: jest.fn(async () => ({ ...SESSION, permissions })) });
    const local = memoryLocalSync({ connected: true });
    await render(
      <StationApp
        api={api}
        store={memoryDeviceStore(DEVICE)}
        Scanner={scannerReading('')}
        local={local}
      />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    return { api, local };
  };

  it('ROLE-05 what the next sync says counts at once, without signing out', async () => {
    const { local, api } = await start([]);
    expect(screen.queryByText('Pumps')).toBeNull();
    await act(async () => local.people!([BISI], Date.now() + 1000));
    expect(screen.getByText('Pumps')).toBeTruthy();
    await act(async () => local.people!([{ ...BISI, permissions: [] }], Date.now() + 2000));
    expect(screen.queryByText('Pumps')).toBeNull();
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();
    expect(api.signOut).not.toHaveBeenCalled();
  });

  it('ROLE-05 PLT-10 somebody with no role here any more is signed out, and told why', async () => {
    const { local } = await start(['pump.service.set']);
    await act(async () =>
      local.people!([{ ...BISI, maySignIn: false, permissions: [] }], Date.now() + 1000),
    );
    expect(screen.getByText(/You have no role at this station any more/)).toBeTruthy();
  });
});

describe('NFR-16, PLT-07 the Android Back key', () => {
  type Listener = Parameters<typeof BackHandler.addEventListener>[1];

  /** Presses the Back key as Android would: true means the app took it and stays open. */
  function backKey(listeners: Listener[]) {
    return listeners.map((listener) => listener({} as Parameters<Listener>[0])).some(Boolean);
  }

  it('NFR-16 PLT-07 Back goes back a screen and never closes the app or ends the session', async () => {
    const listeners: Listener[] = [];
    const spy = jest
      .spyOn(BackHandler, 'addEventListener')
      .mockImplementation((_event, listener) => {
        listeners.push(listener);
        return { remove: () => listeners.splice(listeners.indexOf(listener), 1) };
      });
    const api = fakeApi();
    await render(
      <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={scannerReading('')} />,
    );
    await screen.findByText('Ikeja · Ade Petroleum');
    expect(await act(async () => backKey(listeners))).toBe(true);
    await signInAs('0003', '1357');
    await fireEvent.press(screen.getByLabelText('Settings'));
    expect(screen.queryByText('Hello, Bisi')).toBeNull();
    expect(await act(async () => backKey(listeners))).toBe(true);
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();
    // On home there is nowhere further back: the app stays open and the person stays signed in.
    expect(await act(async () => backKey(listeners))).toBe(true);
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();
    expect(api.signOut).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('PLT-04 joining with an invite code', () => {
  async function join(code: string, pin: string, again = pin) {
    await fireEvent.press(
      await screen.findByRole('button', { name: 'New here? Use your invite code' }),
    );
    await fireEvent.changeText(screen.getByLabelText('Invite code'), code);
    await enterPin('Choose a PIN (4 to 6 digits)', pin);
    await enterPin('PIN again', again);
    await fireEvent.press(screen.getByRole('button', { name: 'Join' }));
  }

  it('PLT-04 redeems the code with a chosen PIN, signs in and shows the staff number', async () => {
    const api = fakeApi();
    await render(
      <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={scannerReading('')} />,
    );
    await join('abcd 2345', '2468');
    expect(api.redeemInvite).toHaveBeenCalledWith(DEVICE.credential, 'abcd 2345', '2468');
    expect(screen.getByText('Hello, Chidi')).toBeTruthy();
    // NFR-16 (S005): the staff number moved from the foot of Home to Settings.
    expect(screen.queryByText('Your staff number is 0007.')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByText('Your staff number')).toBeTruthy();
    expect(screen.getByText('0007')).toBeTruthy();
  });

  const scan = async (text: string, api = fakeApi()) => {
    await render(
      <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={scannerReading(text)} />,
    );
    await fireEvent.press(
      await screen.findByRole('button', { name: 'New here? Use your invite code' }),
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Scan QR code' }));
    await fireEvent.press(screen.getByText('Fake camera'));
    return api;
  };

  it('PLT-04 joins by scanning the QR code of the invitation', async () => {
    const api = await scan('ABCD2345');
    expect(screen.getByLabelText('Invite code').props.value).toBe('ABCD2345');
    await enterPin('Choose a PIN (4 to 6 digits)', '2468');
    await enterPin('PIN again', '2468');
    await fireEvent.press(screen.getByRole('button', { name: 'Join' }));
    expect(api.redeemInvite).toHaveBeenCalledTimes(1);
    expect(api.redeemInvite).toHaveBeenCalledWith(DEVICE.credential, 'ABCD2345', '2468');
    expect(screen.getByText('Hello, Chidi')).toBeTruthy();
  });

  it('PLT-04 another QR code is refused on the phone, and never sent', async () => {
    const api = await scan('https://example.com/receipt/12');
    expect(screen.getByText(/This is not the code of an invitation/)).toBeTruthy();
    expect(screen.getByLabelText('Invite code').props.value).toBe('');
    expect(api.redeemInvite).not.toHaveBeenCalled();
  });

  it('PLT-04 will not join until both PINs match', async () => {
    const api = fakeApi();
    await render(
      <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={scannerReading('')} />,
    );
    await join('ABCD2345', '2468', '2469');
    expect(screen.getByText("The PINs don't match.")).toBeTruthy();
    expect(api.redeemInvite).not.toHaveBeenCalled();
  });

  it('PLT-04 says so when the invite code is wrong, used or expired', async () => {
    const api = fakeApi({
      redeemInvite: jest.fn(async () => {
        throw new ApiError(404, null, 'No such invitation');
      }),
    });
    await render(
      <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={scannerReading('')} />,
    );
    await join('ABCD2345', '2468');
    expect(
      screen.getByText('This invite code is wrong, used or expired. Ask a manager for a new one.'),
    ).toBeTruthy();
  });
});

describe('PLT-07 idle lock and switching user', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('PLT-07 locks after the tenant idle minutes, and the same person unlocks with their PIN', async () => {
    const api = fakeApi({
      signIn: jest
        .fn()
        .mockResolvedValueOnce(SESSION)
        .mockResolvedValueOnce({ ...SESSION, token: 'token-2' }),
    });
    await render(
      <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={scannerReading('')} />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');

    await act(async () => {
      jest.advanceTimersByTime(4 * 60_000 + 59_000);
    });
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    expect(screen.getByText('Locked')).toBeTruthy();

    await enterPin('PIN', '1357');
    await fireEvent.press(screen.getByRole('button', { name: 'Unlock' }));
    expect(api.signIn).toHaveBeenLastCalledWith(DEVICE.credential, '0003', '1357');
    expect(api.signOut).toHaveBeenCalledWith('token-1');
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();
  });

  it('PLT-07 NFR-16 a wrong PIN on Locked shows its error in the fixed footer, above Unlock', async () => {
    const api = fakeApi({
      signIn: jest
        .fn()
        .mockResolvedValueOnce(SESSION)
        .mockRejectedValueOnce(new ApiError(401, 'WRONG_PIN', 'Wrong staff number or PIN')),
    });
    await render(
      <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={scannerReading('')} />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    await act(async () => {
      jest.advanceTimersByTime(5 * 60_000);
    });
    await enterPin('PIN', '9999');
    await fireEvent.press(screen.getByRole('button', { name: 'Unlock' }));
    const footer = screen.getByTestId('screen-footer');
    expect(within(footer).getByText('Wrong staff number or PIN.')).toBeTruthy();
    expect(within(footer).getByRole('button', { name: 'Unlock' })).toBeTruthy();
  });

  it('PLT-07 switch user ends the session and returns to sign-in', async () => {
    const api = fakeApi();
    await render(
      <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={scannerReading('')} />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    await fireEvent.press(screen.getByRole('button', { name: 'Lock now' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Switch user' }));
    expect(api.signOut).toHaveBeenCalledWith('token-1');
    // Whoever signed in here before is there to tap; someone new types their number.
    expect(await screen.findByText('Who is signing in?')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Someone else' }));
    expect(screen.getByLabelText('Staff number')).toBeTruthy();
  });

  it('PLT-07 switches user in two taps and the PIN, and a wrong PIN waits for the button', async () => {
    const people: Record<string, { pin: string; name: string }> = {
      '0003': { pin: '1357', name: 'Bisi' },
      '0004': { pin: '24680', name: 'Chidi' },
    };
    const signIn = jest.fn(async (_credential: string, staffNumber: string, pin: string) => {
      const person = people[staffNumber]!;
      if (person.pin !== pin) throw new ApiError(401, 'WRONG_PIN', 'Wrong staff number or PIN');
      return { ...SESSION, userId: `user-${staffNumber}`, staffNumber, name: person.name };
    });
    await render(
      <StationApp
        api={fakeApi({ signIn })}
        store={memoryDeviceStore(DEVICE)}
        Scanner={scannerReading('')}
      />,
    );
    const tap = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    await screen.findByText('Hello, Bisi');
    await tap('Switch user');
    await screen.findByText('Who is signing in?');
    await tap('Someone else');
    await signInAs('0004', '24680');
    await screen.findByText('Hello, Chidi');

    // Two taps, then only digits: four for Bisi, and five for Chidi, whose fourth does not sign in.
    await tap('Switch user');
    await fireEvent.press(await screen.findByRole('button', { name: 'Bisi · staff number 0003' }));
    await enterPin('PIN', '1357');
    await screen.findByText('Hello, Bisi');
    await tap('Switch user');
    await fireEvent.press(await screen.findByRole('button', { name: 'Chidi · staff number 0004' }));
    const before = signIn.mock.calls.length;
    await enterPin('PIN', '2468');
    expect(signIn).toHaveBeenCalledTimes(before);
    await tap('1');
    expect(await screen.findByRole('alert')).toBeTruthy();
    // Their PIN may have another length by now, so no further try starts by itself.
    await enterPin('PIN', '13579');
    expect(signIn).toHaveBeenCalledTimes(before + 1);
    for (let digit = 0; digit < 5; digit += 1) await tap('Delete digit');
    await enterPin('PIN', '24680');
    await tap('Sign in');
    expect(await screen.findByText('Hello, Chidi')).toBeTruthy();
  });

  it('PLT-07 counts idle time across the app being in the background', () => {
    expect(idleFor(0, 5 * 60_000 - 1, 5)).toBe(false);
    expect(idleFor(0, 5 * 60_000, 5)).toBe(true);
  });
});

describe('DEV-02 a removed device', () => {
  it('DEV-02 wipes its registration when the API says it was removed, and can be registered again', async () => {
    const api = fakeApi({
      signIn: jest.fn(async () => {
        throw new ApiError(401, 'DEVICE_REVOKED', 'This device has been removed');
      }),
    });
    const store = memoryDeviceStore(DEVICE);
    await render(<StationApp api={api} store={store} Scanner={scannerReading('')} />);
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');

    expect(await screen.findByText('This device was removed')).toBeTruthy();
    expect(screen.getByText(/A manager removed this device from Ade Petroleum/)).toBeTruthy();
    expect(await store.load()).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Register this device again' }));
    expect(screen.getByText('Register this device')).toBeTruthy();
  });

  it('DEV-02 keeps the registration on any other refusal', async () => {
    const api = fakeApi({
      signIn: jest.fn(async () => {
        throw new ApiError(401, 'WRONG_PIN', 'Wrong staff number or PIN');
      }),
    });
    const store = memoryDeviceStore(DEVICE);
    await render(<StationApp api={api} store={store} Scanner={scannerReading('')} />);
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '9999');
    expect(await screen.findByText('Wrong staff number or PIN.')).toBeTruthy();
    // NFR-16: the error is in the fixed footer above Sign in, in view on a 360 dp phone.
    expect(
      within(screen.getByTestId('screen-footer')).getByText('Wrong staff number or PIN.'),
    ).toBeTruthy();
    expect(await store.load()).toEqual(DEVICE);
  });
});

describe('DEV-03 the on-device database', () => {
  it('DEV-03 syncs as the signed-in person and stops when they sign out', async () => {
    const local = memoryLocalSync();
    await render(
      <StationApp
        api={fakeApi()}
        store={memoryDeviceStore(DEVICE)}
        Scanner={scannerReading('')}
        local={local}
      />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    await screen.findByText('Hello, Bisi');
    expect(local.connectedAs).toBe(SESSION.userId);

    await fireEvent.press(screen.getByRole('button', { name: 'Lock now' }));
    expect(local.connectedAs).toBe(SESSION.userId);

    await fireEvent.press(screen.getByRole('button', { name: 'Switch user' }));
    expect(local.connectedAs).toBeNull();
  });

  it('DEV-03 says offline work is saved on the device and how much waits to upload', async () => {
    const local = memoryLocalSync({ connected: false, pending: 2, stationName: 'Ikeja Main' });
    await render(
      <StationApp
        api={fakeApi()}
        store={memoryDeviceStore(DEVICE)}
        Scanner={scannerReading('')}
        local={local}
      />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');

    expect(
      await screen.findByText('Cannot reach the server. Your work is saved on this phone.'),
    ).toBeTruthy();
    expect(screen.getByText('2 changes waiting to upload.')).toBeTruthy();
    expect(screen.getByText('Ikeja Main · Pump tablet')).toBeTruthy();

    await act(async () => local.set({ connected: true, pending: 0 }));
    expect(screen.getByText('Online')).toBeTruthy();
    expect(screen.getByText('Everything is uploaded.')).toBeTruthy();
  });

  it('DEV-06 syncs on demand and shows pending uploads and the last sync time', async () => {
    const local = memoryLocalSync({ pending: 1 });
    let finish: () => void = () => undefined;
    local.nextSync = () =>
      new Promise((resolve) => {
        finish = () => {
          local.set({ connected: true, pending: 0, lastSyncedAt: '2026-12-19T09:00:00.000Z' });
          resolve('synced');
        };
      });
    await render(
      <StationApp
        api={fakeApi()}
        store={memoryDeviceStore(DEVICE)}
        Scanner={scannerReading('')}
        local={local}
      />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    expect(await screen.findByText('Not synced yet')).toBeTruthy();
    expect(screen.getByText('1 change waiting to upload.')).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Sync now' }));
    expect(screen.getByText('Syncing…')).toBeTruthy();

    await act(async () => finish());
    expect(screen.getByText('Online')).toBeTruthy();
    expect(screen.getByText('Everything is uploaded.')).toBeTruthy();
    expect(screen.getByText(/Last synced 19 Dec, 10:00/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('DEV-06 says when a manual sync could not finish, and that work is safe', async () => {
    const local = memoryLocalSync({ pending: 1 });
    local.nextSync = async () => 'failed';
    await render(
      <StationApp
        api={fakeApi()}
        store={memoryDeviceStore(DEVICE)}
        Scanner={scannerReading('')}
        local={local}
      />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    await fireEvent.press(await screen.findByRole('button', { name: 'Sync now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Could not sync.*saved on this device/,
    );
    expect(screen.getByText('1 change waiting to upload.')).toBeTruthy();

    // Automatic sync gets through later: the message goes by itself.
    await act(async () =>
      local.set({ connected: true, pending: 0, lastSyncedAt: '2026-12-19T09:00:00.000Z' }),
    );
    expect(screen.getByText('Online')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('DEV-12 asks for the update when this build is too old to upload, and keeps the work', async () => {
    const local = memoryLocalSync({ connected: true, pending: 3, updateRequired: '0.9.0' });
    local.nextSync = async () => 'failed';
    await render(
      <StationApp
        api={fakeApi()}
        store={memoryDeviceStore(DEVICE)}
        Scanner={scannerReading('')}
        local={local}
      />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    const notice = /sync needs 0\.9\.0 or later/;
    expect(await screen.findByText('Update Dip Ledger')).toBeTruthy();
    expect(screen.getByText(notice)).toBeTruthy();
    expect(screen.getByText(/close your shift or till.*stays saved on this device/)).toBeTruthy();
    expect(screen.getByText('3 changes waiting to upload.')).toBeTruthy();
    // "Sync now" can't upload either: the update notice says why, not "could not sync".
    await fireEvent.press(screen.getByRole('button', { name: 'Sync now' }));
    expect(screen.queryByText(/Could not sync/)).toBeNull();

    // Updated, or the minimum lowered: the notice goes.
    await act(async () => local.set({ updateRequired: null }));
    expect(screen.queryByText(notice)).toBeNull();
  });

  it('DEV-04 warns on the home screen when the device clock is more than five minutes out', async () => {
    const local = memoryLocalSync({ connected: true, clockOffsetMs: 3 * 60_000 });
    await render(
      <StationApp
        api={fakeApi()}
        store={memoryDeviceStore(DEVICE)}
        Scanner={scannerReading('')}
        local={local}
      />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    await screen.findByText('Online');
    expect(screen.queryByRole('alert')).toBeNull();

    await act(async () => local.set({ clockOffsetMs: 7 * 60_000 }));
    expect(screen.getByRole('alert')).toHaveTextContent(/clock is 7 minutes behind the server/);
  });

  it('DEV-02 clears the local database when the device was removed', async () => {
    const local = memoryLocalSync({ pending: 1 });
    const api = fakeApi({
      signIn: jest.fn(async () => {
        throw new ApiError(401, 'DEVICE_REVOKED', 'This device has been removed');
      }),
    });
    await render(
      <StationApp
        api={api}
        store={memoryDeviceStore(DEVICE)}
        Scanner={scannerReading('')}
        local={local}
      />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    expect(await screen.findByText('This device was removed')).toBeTruthy();
    expect(local.wiped).toBe(1);
  });
});

describe('DEV-09 refused changes', () => {
  it('DEV-09 lists refused changes with the reason, and drops none', async () => {
    const local = memoryLocalSync({
      connected: true,
      attention: [
        {
          opId: 'op-1',
          table: 'shifts',
          recordId: 'r-1',
          code: 'PERMISSION_DENIED',
          reason: 'You do not have permission to open a shift',
          createdAt: '2026-12-18T09:30:00.000Z',
          createdBy: SESSION.userId,
          data: '{}',
        },
        {
          opId: 'op-2',
          table: 'fuel_sales',
          recordId: 'r-2',
          code: 'CREATOR_CHANGED',
          reason: 'The person who made this has since lost the role.',
          createdAt: '2026-12-18T09:40:00.000Z',
          createdBy: SESSION.userId,
          data: '{}',
        },
      ],
    });
    await render(
      <StationApp
        api={fakeApi()}
        store={memoryDeviceStore(DEVICE)}
        Scanner={scannerReading('')}
        local={local}
      />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    await fireEvent.press(await screen.findByRole('button', { name: 'Needs attention (2)' }));

    expect(screen.getByText('Needs attention')).toBeTruthy();
    expect(screen.getByText('You do not have permission to open a shift')).toBeTruthy();
    expect(screen.getByText('Code: PERMISSION_DENIED')).toBeTruthy();
    expect(screen.getByText(/Shifts · 18 Dec/)).toBeTruthy();
    expect(screen.getByText('Refused')).toBeTruthy();
    expect(screen.getByText(/Fuel sales · 18 Dec/)).toBeTruthy();
    expect(screen.getByText('Waiting for a manager')).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('button', { name: 'Needs attention (2)' })).toBeTruthy();
  });
});

describe('DEV-09 whose refused changes a person sees', () => {
  const ATTENDANT = '0193f5d2-0000-4000-8000-0000000000a1';
  const STOREKEEPER = '0193f5d2-0000-4000-8000-0000000000a2';
  const refused = (opId: string, createdBy: string, reason: string) => ({
    opId,
    table: 'fuel_sales',
    recordId: `r-${opId}`,
    code: 'PERMISSION_DENIED',
    reason,
    createdAt: '2026-12-18T09:30:00.000Z',
    createdBy,
    data: '{}',
  });
  const attention = [
    refused('op-a', ATTENDANT, 'The attendant’s sale was refused'),
    refused('op-s', STOREKEEPER, 'The storekeeper’s change was refused'),
  ];

  async function openAs(session: Partial<StaffSession>) {
    // Nothing is deleted: every test hands the phone both changes, and the filter only hides.
    const local = memoryLocalSync({ connected: true, attention });
    await render(
      <StationApp
        api={fakeApi({ signIn: jest.fn(async () => ({ ...SESSION, ...session })) })}
        store={memoryDeviceStore(DEVICE)}
        Scanner={scannerReading('')}
        local={local}
      />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
  }

  it('DEV-09 a storekeeper does not see an attendant’s refused change, in the list or the count', async () => {
    await openAs({ userId: STOREKEEPER, permissions: [] });
    await fireEvent.press(await screen.findByRole('button', { name: 'Needs attention (1)' }));
    expect(screen.getByText('The storekeeper’s change was refused')).toBeTruthy();
    expect(screen.queryByText('The attendant’s sale was refused')).toBeNull();
  });

  it('DEV-09 an attendant sees their own refused change', async () => {
    await openAs({ userId: ATTENDANT, permissions: [] });
    await fireEvent.press(await screen.findByRole('button', { name: 'Needs attention (1)' }));
    expect(screen.getByText('The attendant’s sale was refused')).toBeTruthy();
    expect(screen.queryByText('The storekeeper’s change was refused')).toBeNull();
  });

  it('DEV-09 a manager with sync.attention.view sees every change of the phone', async () => {
    await openAs({ permissions: ['sync.attention.view'] });
    await fireEvent.press(await screen.findByRole('button', { name: 'Needs attention (2)' }));
    expect(screen.getByText('The attendant’s sale was refused')).toBeTruthy();
    expect(screen.getByText('The storekeeper’s change was refused')).toBeTruthy();
  });
});

describe('SET-S4 pumps in the app', () => {
  const pumps = [{ id: 'p-1', name: 'Pump 1', nozzles: ['A'], outOfService: false, reason: null }];
  const start = async (permissions?: string[]) => {
    const local = memoryLocalSync({ pumps });
    const api = fakeApi();
    const signIn = api.signIn.getMockImplementation()!;
    api.signIn.mockImplementation(async (...args) => ({ ...(await signIn(...args)), permissions }));
    await render(
      <StationApp
        api={api}
        store={memoryDeviceStore(DEVICE)}
        Scanner={scannerReading('')}
        local={local}
      />,
    );
    await screen.findByLabelText('Staff number');
    await signInAs('0003', '1357');
    await screen.findByRole('button', { name: 'Lock now' });
    return local;
  };

  it('SET-S4 DEV-03 a manager’s change is saved on the device in their name', async () => {
    const local = await start(['pump.service.set']);
    await fireEvent.press(screen.getByRole('button', { name: 'Pumps' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Take Pump 1 out of service' }));
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Leaking hose');
    await fireEvent.press(screen.getByRole('button', { name: 'Take out of service' }));
    expect(local.saved).toMatchObject([
      {
        table: 'pump_service_events',
        values: { pump_id: 'p-1', out_of_service: 1, reason: 'Leaking hose' },
        createdBy: local.connectedAs,
      },
    ]);
  });

  it('SET-S4 someone without the permission is not offered Pumps', async () => {
    await start();
    expect(screen.queryByRole('button', { name: 'Pumps' })).toBeNull();
  });
});
