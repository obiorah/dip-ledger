import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { ROLE_KEYS, rolePermissions, type RoleKey } from '@dip-ledger/domain';
import type { StaffSession, StationApi } from '../api';
import { memoryDeviceStore } from '../device-store';
import { tillEn } from '../till/strings';
import { StationApp } from '../StationApp';
import { memoryLocalSync } from '../sync/local-sync';
import type { ShiftState } from '../sync/shifts';
import { enterPin } from '../testing/pin';
import { expectTouchTargets } from '../testing/touch';
import { EMPTY_TILL, memoryTillStore } from '../till/till-store';
import { walkthroughCards } from './cards';
import { memoryWalkthroughSeen, secureWalkthroughSeen, type WalkthroughSeen } from './seen';

const mockKept = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockKept.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void mockKept.set(key, value),
  deleteItemAsync: async (key: string) => void mockKept.delete(key),
}));

const DEVICE: RegisteredDevice = {
  tenantId: '0193f5d2-0000-4000-8000-000000000001',
  tenantName: 'Ade Petroleum',
  deviceId: '0193f5d2-0000-4000-8000-000000000002',
  deviceName: 'Pump tablet',
  stationId: '0193f5d2-0000-4000-8000-000000000003',
  stationName: 'Ikeja',
  credential: 'tenant.device.secret',
};
const USER = '0193f5d2-0000-4000-8000-000000000004';
const OTHER = '0193f5d2-0000-4000-8000-000000000005';

const keysOf = (...roles: RoleKey[]) =>
  walkthroughCards(roles.flatMap(rolePermissions), 'per_transaction').map(({ key }) => key);

function shift(attendantId: string): ShiftState {
  return {
    id: 'shift-1',
    status: 'open',
    attendantId,
    attendantName: 'Bisi Ade',
    attendantRole: 'attendant',
    mode: 'per_transaction',
    openedAt: new Date(),
    nozzleIds: [],
    openingMeters: {},
    counts: [],
    sales: [],
    readings: [],
    tests: [],
    resets: [],
  };
}

async function signIn({
  role = 'pump_attendant',
  seen = memoryWalkthroughSeen(),
  local = memoryLocalSync(),
  userId = USER,
}: {
  role?: RoleKey;
  seen?: WalkthroughSeen;
  local?: ReturnType<typeof memoryLocalSync>;
  userId?: string;
} = {}) {
  const session: StaffSession = {
    token: 'token-1',
    userId,
    expiresAt: new Date(Date.now() + 12 * 3_600_000).toISOString(),
    staffNumber: '0003',
    name: 'Bisi Ade',
    mustChangePin: false,
    idleMinutes: 5,
    permissions: rolePermissions(role),
  };
  const api = {
    signIn: async () => session,
    signOut: async () => undefined,
  } as unknown as StationApi;
  const view = await render(
    <StationApp
      api={api}
      store={memoryDeviceStore(DEVICE)}
      Scanner={() => null}
      local={local}
      walkthrough={seen}
    />,
  );
  await fireEvent.changeText(await screen.findByLabelText('Staff number'), '0003');
  await enterPin('PIN', '482913');
  await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
  await act(async () => undefined);
  return { view, seen, local };
}

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const home = () => screen.queryByText('Hello, Bisi');

beforeEach(() => mockKept.clear());

describe('ONB-07 what each role is shown', () => {
  it('ONB-07 each role sees four screens of its own main tasks', () => {
    expect(keysOf('pump_attendant')).toEqual(['openShift', 'sell', 'closeShift', 'safe']);
    expect(keysOf('mart_cashier')).toEqual(['openTill', 'charge', 'closeTill', 'safe']);
    expect(keysOf('storekeeper')).toEqual(['tanks', 'goods', 'count', 'safe']);
    expect(keysOf('station_manager')).toEqual(['glance', 'decide', 'tanks', 'safe']);
    expect(keysOf('owner')).toEqual(['glance', 'decide', 'tanks', 'safe']);
    expect(keysOf('accountant')).toEqual(['expenses', 'alerts', 'home', 'safe']);
  });

  it('ONB-07 someone with two jobs sees tasks of both, still on four screens', () => {
    expect(keysOf('pump_attendant', 'mart_cashier')).toEqual([
      'openShift',
      'sell',
      'openTill',
      'safe',
    ]);
  });

  it('ONB-07 only who may approve is shown approvals', () => {
    for (const role of ROLE_KEYS)
      expect(keysOf(role).includes('decide')).toBe(role === 'owner' || role === 'station_manager');
  });

  it('ONB-07 a station that records only totals is not told of a Sell button it has not', () => {
    const cards = walkthroughCards(rolePermissions('pump_attendant'), 'totals');
    expect(cards.map(({ key }) => key)).toEqual(['openShift', 'readings', 'closeShift', 'safe']);
  });

  it('ONB-07 NFR-16 the words are short, and every button named is one the app has', () => {
    for (const role of ROLE_KEYS)
      for (const { title, text } of walkthroughCards(rolePermissions(role), null)) {
        expect(text).not.toMatch(/[{}₦]/);
        expect(text.split(/\s+/).length).toBeLessThanOrEqual(24);
        expect(title.split(/\s+/).length).toBeLessThanOrEqual(5);
      }
    expect(tillEn['till.charge'].startsWith('Charge ₦')).toBe(true);
    expect(walkthroughCards(rolePermissions('mart_cashier'), null)[1]!.text).toContain('“Charge”');
    // BIL-08: nothing of what the plan lacks.
    const noShop = walkthroughCards(rolePermissions('mart_cashier'), null, { 'mart.pos': false });
    expect(noShop.map(({ key }) => key)).not.toContain('charge');
  });
});

describe('ONB-07 when it shows', () => {
  it('ONB-07 comes at the first sign-in, goes screen by screen, and not a second time', async () => {
    const { view, seen } = await signIn();
    expect(screen.getByText('Start your shift')).toBeTruthy();
    expect(home()).toBeNull();
    for (const title of ['Record each sale', 'End your shift', 'Your work is safe']) {
      expectTouchTargets();
      expect(screen.getByRole('button', { name: 'Skip' })).toBeTruthy();
      await press('Next');
      expect(screen.getByText(title)).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: 'Skip' })).toBeTruthy();
    await press('Start work');
    expect(home()).toBeTruthy();
    expect(await seen.has(USER)).toBe(true);
    await view.unmount();

    await signIn({ seen });
    expect(home()).toBeTruthy();
  });

  it('ONB-07 Skip ends it at once and for good; the next person still gets theirs', async () => {
    const { view, seen } = await signIn();
    await press('Skip');
    expect(home()).toBeTruthy();
    await view.unmount();

    const again = await signIn({ seen });
    expect(home()).toBeTruthy();
    await again.view.unmount();

    await signIn({ seen, userId: OTHER });
    expect(screen.getByText('Start your shift')).toBeTruthy();
  });

  it('ONB-07 never shows over an open shift of their own, also one that arrives while it shows', async () => {
    const local = memoryLocalSync({ shifts: [shift(USER)] });
    const { view, seen } = await signIn({ local });
    expect(home()).toBeTruthy();
    expect(await seen.has(USER)).toBe(false);
    await view.unmount();

    const late = memoryLocalSync();
    await signIn({ local: late });
    expect(screen.getByText('Start your shift')).toBeTruthy();
    await act(async () => late.set({ shifts: [shift(USER)] }));
    expect(home()).toBeTruthy();
  });

  it('ONB-07 never shows over an open till of their own; somebody else’s does not matter', async () => {
    const withTill = (cashierId: string) =>
      Object.assign(memoryLocalSync(), {
        till: memoryTillStore({
          ...EMPTY_TILL,
          tills: [
            {
              id: 'till-1',
              cashierId,
              cashierName: null,
              openingFloatKobo: 0n,
              status: 'open',
              openedAt: new Date().toISOString(),
              deviceId: null,
              shiftId: null,
              counts: [],
              takings: {} as never,
            },
          ],
        }),
      });
    const { view } = await signIn({ role: 'mart_cashier', local: withTill(USER) });
    expect(home()).toBeTruthy();
    await view.unmount();

    await signIn({ role: 'mart_cashier', local: withTill(OTHER) });
    expect(screen.getByText('Open your till')).toBeTruthy();
  });

  it('ONB-07 opens again from Settings, and Back leads back there', async () => {
    await signIn({ seen: memoryWalkthroughSeen(USER) });
    await press('Settings');
    await press('Show me around again');
    expect(screen.getByText('Start your shift')).toBeTruthy();
    await press('Next');
    await press('Back');
    expect(screen.getByText('Start your shift')).toBeTruthy();
    await press('Back');
    expect(screen.getByText('Your staff number')).toBeTruthy();
    await press('Show me around again');
    await press('Skip');
    expect(home()).toBeTruthy();
  });
});

describe('ONB-07 what the phone keeps', () => {
  it('ONB-07 DEV-02 remembers each person, and forgets them when the phone is removed', async () => {
    expect(await secureWalkthroughSeen.has(USER)).toBe(false);
    await secureWalkthroughSeen.add(USER);
    await secureWalkthroughSeen.add(OTHER);
    expect(await secureWalkthroughSeen.has(USER)).toBe(true);
    expect(await secureWalkthroughSeen.has(OTHER)).toBe(true);
    await secureWalkthroughSeen.clear();
    expect(mockKept.size).toBe(0);
  });
});
