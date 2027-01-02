import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import {
  ApiError,
  createSyncRefusals,
  NetworkError,
  watchServerContact,
  type StaffSession,
  type StationApi,
} from './api';
import { memoryDeviceStore } from './device-store';
import { recordContact } from './offline-sign-in';
import { memoryStaffVault } from './staff-vault';
import { RESUME_AFTER_MS, StationApp } from './StationApp';
import { memoryLocalSync } from './sync/local-sync';
import { enterPin } from './testing/pin';
import { expectTouchTargets } from './testing/touch';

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
      api={watchServerContact(api, recordContact(vault))}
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
/** NFR-16: before each press, every control on the screen is 48 dp or more. */
const press = (name: string) => {
  expectTouchTargets();
  return fireEvent.press(screen.getByRole('button', { name }));
};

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
    expect(await screen.findByText('Hello, Bisi')).toBeTruthy();

    await press('Switch user');
    await screen.findByText('Who is signing in?');
    await press('Someone else');
    await signIn();
    expect(await screen.findByText('Hello, Bisi')).toBeTruthy();
    expect(local.connectedAs).toBeNull();
    await act(async () => void (await local.save('pump_service_events', {}, 'user-1')));
    expect(local.saved).toHaveLength(1);

    // Still offline after a try: still signed in, still trying.
    await wait(RESUME_AFTER_MS);
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();
    server.reachable = true;
    await wait(RESUME_AFTER_MS);
    expect(local.connectedAs).toBe('user-1');
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();
    // An offline sign-in has no server session to end.
    expect(api.signOut).not.toHaveBeenCalledWith('');
  });

  it('DEV-06 "Sync now" while signed in offline signs in with the server at once, then syncs', async () => {
    const { server, local, api } = await setUp();
    await signIn();
    server.reachable = false;
    await press('Lock now');
    await unlock();
    await screen.findByText('Hello, Bisi');
    local.nextSync = jest.fn(async () => 'synced' as const);

    await press('Sync now');
    expect(await screen.findByText(/^Could not sync/)).toBeTruthy();
    expect(local.nextSync).not.toHaveBeenCalled();
    expect(local.connectedAs).toBeNull();

    server.reachable = true;
    const before = (api.signIn as jest.Mock).mock.calls.length;
    await press('Sync now');
    await wait(0);
    expect(local.connectedAs).toBe('user-1');
    expect(local.nextSync).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/^Could not sync/)).toBeNull();
    // The automatic tries end with it: one server session, not two.
    await wait(2 * RESUME_AFTER_MS);
    expect((api.signIn as jest.Mock).mock.calls).toHaveLength(before + 1);
  });

  it('PLT-10 "Sync now" signs out someone the server refuses', async () => {
    const { server } = await setUp();
    await signIn();
    server.reachable = false;
    await press('Lock now');
    await unlock();
    await screen.findByText('Hello, Bisi');
    server.reachable = true;
    server.refusal = 'NOT_AT_STATION';
    await press('Sync now');
    expect(
      await screen.findByText(/^You were signed out when the connection came back/),
    ).toBeTruthy();
  });

  it('PLT-10 a locked screen stays locked for someone on the synced list of deactivated staff', async () => {
    const { server, local } = await setUp();
    await signIn();
    server.reachable = false;
    await press('Lock now');
    local.deactivated.add('user-1');
    await unlock();
    expect(await screen.findByText(/^Your account was deactivated\./)).toBeTruthy();
    expect(screen.getByText('Locked')).toBeTruthy();
  });

  it('DEV-07 a screen locked for more than 72 hours offline needs a connection to unlock', async () => {
    const { server, local } = await setUp();
    await signIn();
    server.reachable = false;
    await press('Lock now');
    jest.setSystemTime(NOW + 73 * 3_600_000);
    await unlock();
    expect(await screen.findByText(/more than 72 hours\. Connect it to the network/)).toBeTruthy();
    expect(screen.getByText('Locked')).toBeTruthy();
    expect(local.wiped).toBe(0);
    server.reachable = true;
    await unlock();
    expect(await screen.findByText('Hello, Bisi')).toBeTruthy();
  });

  it('DEV-07 the sign-in is confirmed while the screen is locked, and it stays locked', async () => {
    const { server, local } = await setUp();
    await signIn();
    server.reachable = false;
    await press('Lock now');
    await unlock();
    await screen.findByText('Hello, Bisi');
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
    await screen.findByText('Hello, Bisi');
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
    await screen.findByText('Hello, Bisi');
    const ended = new ApiError(401, null, 'Not signed in');
    // A late answer to an earlier session's call changes nothing.
    await act(async () => refusals.report({ error: ended, token: 'token-0' }));
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();

    await act(async () => refusals.report({ error: ended, token: 'token-1' }));
    expect(screen.getByText('Your session was ended. Sign in again.')).toBeTruthy();
    server.reachable = false;
    await signIn();
    expect(await screen.findByText(/^Could not reach the server/)).toBeTruthy();
  });

  it('DEV-07 a session that ran out only locks, and the PIN still works offline', async () => {
    const { server, refusals } = await setUp();
    await signIn();
    await screen.findByText('Hello, Bisi');
    server.reachable = false;
    jest.setSystemTime(NOW + 12 * 3_600_000);
    await act(async () =>
      refusals.report({ error: new ApiError(401, null, 'Not signed in'), token: 'token-1' }),
    );
    expect(screen.getByText('Locked')).toBeTruthy();
    await unlock();
    expect(await screen.findByText('Hello, Bisi')).toBeTruthy();
  });

  it('DEV-02 a device found removed during sync is wiped at once, kept PINs included', async () => {
    const { refusals, local, vault, store } = await setUp();
    await signIn();
    await screen.findByText('Hello, Bisi');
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

describe('DEV-06 uploads while nobody is signed in (ADR 0010)', () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => jest.useRealTimers());

  it('DEV-06 the sign-in screen uploads with the device credential, and stops when someone signs in', async () => {
    const { local } = await setUp();
    await screen.findByLabelText('Staff number');
    expect(local.uploadingSignedOut).toBe(DEVICE.credential);

    await signIn();
    await screen.findByText('Hello, Bisi');
    expect(local.uploadingSignedOut).toBeNull();
    expect(local.connectedAs).toBe('user-1');

    await press('Switch user');
    await screen.findByText('Who is signing in?');
    expect(local.uploadingSignedOut).toBe(DEVICE.credential);
  });

  it('DEV-06 DEV-02 a device found removed by a signed-out upload is wiped', async () => {
    const { local, vault, store } = await setUp();
    await screen.findByLabelText('Staff number');
    await act(async () => local.onRemovedSignedOut?.());
    expect(screen.getByText(/A manager removed this device from Ade Petroleum/)).toBeTruthy();
    expect(local.wiped).toBe(1);
    expect(vault.records.size).toBe(0);
    expect(await store.load()).toBeNull();
  });
});
