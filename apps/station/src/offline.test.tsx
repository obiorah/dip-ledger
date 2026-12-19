import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import {
  ApiError,
  createSyncRefusals,
  NetworkError,
  type StaffSession,
  type StationApi,
} from './api';
import { memoryDeviceStore } from './device-store';
import { memoryStaffVault } from './staff-vault';
import { RESUME_AFTER_MS, StationApp } from './StationApp';
import { memoryLocalSync } from './sync/local-sync';
import { enterPin } from './testing/pin';

const DEVICE: RegisteredDevice = {
  tenantId: '0193f5d2-0000-4000-8000-000000000001',
  tenantName: 'Ade Petroleum',
  deviceId: '0193f5d2-0000-4000-8000-000000000002',
  deviceName: 'Pump tablet',
  stationId: '0193f5d2-0000-4000-8000-000000000003',
  stationName: 'Ikeja',
  credential: 'tenant.device.secret',
};

const NOW = Date.UTC(2026, 11, 19, 8);

/** A registered device where Bisi (0003, PIN 1357) has an account, and a switch for the network. */
async function setUp() {
  const server = { reachable: true, refusal: '', signIns: 0 };
  const api = {
    signIn: jest.fn(async (): Promise<StaffSession> => {
      if (!server.reachable) throw new NetworkError();
      if (server.refusal) throw new ApiError(401, server.refusal, 'refused');
      server.signIns += 1;
      return {
        token: `token-${server.signIns}`,
        userId: 'user-1',
        expiresAt: new Date(NOW + 12 * 3_600_000).toISOString(),
        staffNumber: '0003',
        name: 'Bisi Ade',
        mustChangePin: false,
        idleMinutes: 5,
      };
    }),
    signOut: jest.fn(async () => undefined),
  } as unknown as StationApi;
  const local = memoryLocalSync();
  const refusals = createSyncRefusals();
  const vault = memoryStaffVault();
  const store = memoryDeviceStore(DEVICE);
  await render(
    <StationApp
      api={api}
      store={store}
      vault={vault}
      Scanner={() => null}
      local={local}
      syncRefusals={refusals}
    />,
  );
  return { server, api, local, refusals, vault, store };
}

async function signIn() {
  await fireEvent.changeText(await screen.findByLabelText('Staff number'), '0003');
  await enterPin('PIN', '1357');
  await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
}

async function unlock() {
  await enterPin('PIN', '1357');
  await fireEvent.press(screen.getByRole('button', { name: 'Unlock' }));
}

const wait = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

describe('DEV-07 working a shift without a connection', () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => jest.useRealTimers());

  it('DEV-07 unlocks, hands over and signs in offline, saves records, then syncs when back', async () => {
    const { server, local, api } = await setUp();
    await signIn();
    expect(local.connectedAs).toBe('user-1');

    server.reachable = false;
    await wait(5 * 60_000);
    expect(screen.getByText('Locked')).toBeTruthy();
    await unlock();
    expect(await screen.findByText('Hello, Bisi Ade')).toBeTruthy();

    await press('Switch user');
    await signIn();
    expect(await screen.findByText('Hello, Bisi Ade')).toBeTruthy();
    expect(local.connectedAs).toBeNull();
    await act(async () => void (await local.save('notes', {}, 'user-1')));
    expect(local.saved).toHaveLength(1);

    // Still offline after a try: still signed in, still trying.
    await wait(RESUME_AFTER_MS);
    expect(screen.getByText('Hello, Bisi Ade')).toBeTruthy();
    server.reachable = true;
    await wait(RESUME_AFTER_MS);
    expect(local.connectedAs).toBe('user-1');
    expect(screen.getByText('Hello, Bisi Ade')).toBeTruthy();
    // An offline sign-in has no server session to end.
    expect(api.signOut).not.toHaveBeenCalledWith('');
  });

  it('DEV-07 the sign-in is confirmed while the screen is locked, and it stays locked', async () => {
    const { server, local } = await setUp();
    await signIn();
    server.reachable = false;
    await press('Lock now');
    await unlock();
    await screen.findByText('Hello, Bisi Ade');
    await press('Lock now');
    server.reachable = true;
    await wait(RESUME_AFTER_MS);
    expect(local.connectedAs).toBe('user-1');
    expect(screen.getByText('Locked')).toBeTruthy();
  });

  it('PLT-10 signs out someone the server refuses when the connection returns, and says why', async () => {
    const { server, local } = await setUp();
    await signIn();
    server.reachable = false;
    await press('Lock now');
    await unlock();
    await screen.findByText('Hello, Bisi Ade');
    server.reachable = true;
    server.refusal = 'WRONG_PIN';
    await wait(RESUME_AFTER_MS);
    expect(
      screen.getByText(
        'You were signed out when the connection came back. Wrong staff number or PIN.',
      ),
    ).toBeTruthy();
    expect(local.connectedAs).toBeNull();

    server.reachable = false;
    await signIn();
    expect(await screen.findByText(/^Could not reach the server/)).toBeTruthy();
  });

  it('PLT-10 a session ended on the server signs the person out at the next sync, offline PIN included', async () => {
    const { server, refusals } = await setUp();
    await signIn();
    await screen.findByText('Hello, Bisi Ade');
    const ended = new ApiError(401, null, 'Not signed in');
    // A late answer to an earlier session's call changes nothing.
    await act(async () => refusals.report({ error: ended, token: 'token-0' }));
    expect(screen.getByText('Hello, Bisi Ade')).toBeTruthy();

    await act(async () => refusals.report({ error: ended, token: 'token-1' }));
    expect(screen.getByText('Your session was ended. Sign in again.')).toBeTruthy();
    server.reachable = false;
    await signIn();
    expect(await screen.findByText(/^Could not reach the server/)).toBeTruthy();
  });

  it('DEV-07 a session that ran out only locks, and the PIN still works offline', async () => {
    const { server, refusals } = await setUp();
    await signIn();
    await screen.findByText('Hello, Bisi Ade');
    server.reachable = false;
    jest.setSystemTime(NOW + 12 * 3_600_000);
    await act(async () =>
      refusals.report({ error: new ApiError(401, null, 'Not signed in'), token: 'token-1' }),
    );
    expect(screen.getByText('Locked')).toBeTruthy();
    await unlock();
    expect(await screen.findByText('Hello, Bisi Ade')).toBeTruthy();
  });

  it('DEV-02 a device found removed during sync is wiped at once, kept PINs included', async () => {
    const { refusals, local, vault, store } = await setUp();
    await signIn();
    await screen.findByText('Hello, Bisi Ade');
    const revoked = { error: new ApiError(401, 'DEVICE_REVOKED', 'removed'), token: 'token-1' };
    await act(async () => {
      refusals.report(revoked);
      refusals.report(revoked);
    });
    expect(screen.getByText(/A manager removed this device from Ade Petroleum/)).toBeTruthy();
    expect(local.wiped).toBe(1);
    expect(vault.records.size).toBe(0);
    expect(await store.load()).toBeNull();
  });
});
