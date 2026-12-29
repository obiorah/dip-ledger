import { firstName } from './screens/HomeScreen';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { notificationReadUpload, type RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession, StationApi } from './api';
import { memoryDeviceStore } from './device-store';
import { memoryStaffVault } from './staff-vault';
import { StationApp } from './StationApp';
import { pressBack } from './ui';
import { memoryLocalSync } from './sync/local-sync';
import { inboxItems, type NotificationRow } from './sync/notifications';
import type { ShiftState } from './sync/shifts';
import { enterPin } from './testing/pin';
import { expectTouchTargets } from './testing/touch';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MUSA = uuid(4);
const TUNDE = uuid(6);
const SHIFT = uuid(21);
const NOW = Date.parse('2026-12-19T09:00:00.000Z');
const DEVICE: RegisteredDevice = {
  tenantId: uuid(1),
  tenantName: 'Ade Petroleum',
  deviceId: uuid(2),
  deviceName: 'Pump tablet',
  stationId: uuid(3),
  stationName: 'Ikeja',
  credential: 'tenant.device.secret',
};
const person = (userId: string, name: string, permissions: string[]): StaffSession => ({
  token: `token-${name}`,
  userId,
  expiresAt: '2026-12-19T20:00:00.000Z',
  staffNumber: '0002',
  name,
  mustChangePin: false,
  idleMinutes: 60,
  permissions,
});
const ATTENDANT = person(MUSA, 'Musa Bello', ['shift.open', 'shift.close']);
const MANAGER = person(TUNDE, 'Tunde Ajayi', [
  'shift.open',
  'shift.close',
  'shift.variance.approve.tier1',
]);

const row = (n: number, more: Partial<NotificationRow> = {}): NotificationRow => ({
  id: uuid(n),
  user_id: TUNDE,
  type: 'approval_requested',
  entity_id: SHIFT,
  params: JSON.stringify({ station: 'Ikeja', person: 'Musa Bello', varianceKobo: '-500000' }),
  created_at: '2026-12-19T08:55:00.000Z',
  is_read: 0,
  ...more,
});
const WAITING: ShiftState = {
  id: SHIFT,
  attendantId: MUSA,
  attendantName: 'Musa Bello',
  attendantRole: 'pump_attendant',
  mode: 'per_transaction',
  openedAt: new Date(NOW - 3_600_000),
  status: 'pending_approval',
  nozzleIds: [],
  openingMeters: {},
  counts: [
    {
      id: uuid(41),
      expectedSalesKobo: 9_500_000n,
      pettyCashKobo: 0n,
      cardKobo: 0n,
      transferKobo: 0n,
      expectedCashKobo: 9_500_000n,
      declaredCashKobo: 9_000_000n,
      varianceKobo: -500_000n,
      band: 'manager',
      createdBy: MUSA,
      declaredAt: new Date(NOW - 300_000),
      decision: null,
    },
  ],
  sales: [],
  readings: [],
  tests: [],
  resets: [],
};

/** NFR-16: before each press, every control on the screen is 48 dp or more. */
const press = (name: string | RegExp) => {
  expectTouchTargets();
  return fireEvent.press(screen.getByRole('button', { name }));
};

/** A phone's push messages: `tap` is a message tapped in Android. */
function phonePush(address: string | null = 'ExponentPushToken[phone]') {
  let listener: ((id: string) => void) | null = null;
  return {
    address: jest.fn(async () => address),
    onTapped: (given: (id: string) => void) => {
      listener = given;
      return () => undefined;
    },
    tap: (id: string) => act(async () => listener!(id)),
  };
}

const pushOn = jest.fn<Promise<void>, [string, string]>();
beforeEach(() => pushOn.mockReset().mockResolvedValue(undefined));

async function signedIn(
  as: StaffSession,
  rows: NotificationRow[],
  push?: ReturnType<typeof phonePush>,
  before?: () => Promise<void>,
) {
  const local = memoryLocalSync({ clockOffsetMs: 0, shifts: [WAITING], inbox: inboxItems(rows) });
  const vault = memoryStaffVault();
  await vault.setContact({ reachedAt: NOW, seenAt: NOW });
  await render(
    <StationApp
      api={
        {
          signIn: async () => as,
          signOut: async () => undefined,
          pushOn,
        } as unknown as StationApi
      }
      store={memoryDeviceStore(DEVICE)}
      vault={vault}
      Scanner={() => null}
      local={local}
      push={push}
      now={() => NOW}
    />,
  );
  await screen.findByLabelText('Staff number');
  await before?.();
  await fireEvent.changeText(screen.getByLabelText('Staff number'), '0002');
  await enterPin('PIN', '2468');
  await press('Sign in');
  if (!before) await screen.findByText(`Hello, ${firstName(as.name)}`);
  return local;
}

describe('NOT-01 the inbox on the device', () => {
  it('NOT-01 SHF-12 a manager goes from a notification to the variance it is about', async () => {
    const local = await signedIn(MANAGER, [row(61)]);
    await press('Alerts (1 new)');
    expect(screen.getByText('Cash variance to approve')).toBeTruthy();
    expect(screen.getByText('Musa Bello’s shift is short by ₦5,000.00.')).toBeTruthy();
    await press('Decide this variance');
    expect(
      screen.getByText('Check the figures, then approve it or send it back for a recount.'),
    ).toBeTruthy();
    expect(local.saved).toMatchObject([{ table: 'notification_reads', createdBy: TUNDE }]);
    expect(notificationReadUpload.parse(local.saved[0]!.values)).toEqual({
      notification_id: uuid(61),
    });
  });

  it('SHF-14 a manager may see, not decide, a variance that is for the owner', async () => {
    await signedIn(MANAGER, [row(61, { type: 'variance_above_tier2' })]);
    await press('Alerts (1 new)');
    expect(screen.getByText('Large cash variance')).toBeTruthy();
    expect(screen.queryByText('Decide this variance')).toBeNull();
    expect(screen.getByText('See this variance')).toBeTruthy();
  });

  it('NOT-01 marks only the new ones as read, and says so when the rows come back', async () => {
    const rows = [row(61), row(62, { type: 'long_shift' }), row(63, { is_read: 1 })];
    const local = await signedIn(MANAGER, rows);
    await press('Alerts (2 new)');
    await press('Mark all as read');
    expect(local.saved.map(({ values }) => values.notification_id)).toEqual([uuid(61), uuid(62)]);
    await act(() =>
      local.set({ inbox: inboxItems(rows.map((each) => ({ ...each, is_read: 1 }))) }),
    );
    expect(screen.queryByText('Mark all as read')).toBeNull();
    // Alerts is a top-level screen now: the bar's Home goes back.
    await press('Home');
    expect(screen.getByRole('button', { name: 'Alerts' })).toBeTruthy();
  });

  it('NOT-01 never shows the notifications of whoever was signed in before', async () => {
    await signedIn(ATTENDANT, [row(61)]);
    await press('Alerts');
    expect(screen.getByText('Nothing yet.')).toBeTruthy();
    expect(screen.queryByText('Cash variance to approve')).toBeNull();
  });

  it('SHF-12 an attendant is led to their shifts, not to a decision', async () => {
    const decided = { type: 'approval_decided', user_id: MUSA };
    await signedIn(ATTENDANT, [
      row(61, { ...decided, params: JSON.stringify({ station: 'Ikeja', decision: 'reject' }) }),
    ]);
    await press('Alerts (1 new)');
    expect(screen.getByText('Cash sent back for a recount')).toBeTruthy();
    expect(screen.queryByText('Decide this variance')).toBeNull();
    await press('See my shifts');
    expect(screen.getByRole('header', { name: 'Shifts' })).toBeTruthy();
  });

  it('NOT-02 DEV-09 a held record is listed, and decided in the back office', async () => {
    const params = JSON.stringify({ station: 'Ikeja', person: 'Musa Bello', record: 'held' });
    await signedIn(MANAGER, [row(61, { params })]);
    await press('Alerts (1 new)');
    expect(screen.getByText('Held record to approve')).toBeTruthy();
    expect(screen.queryByText('Decide this variance')).toBeNull();
  });

  it('NOT-01 leaves out a type this build does not know', () => {
    expect(inboxItems([row(61, { type: 'from_the_future' }), row(62)])).toHaveLength(1);
  });
});

describe('NOT-01 push messages on the phone', () => {
  it('NOT-01 the signed-in person gets theirs on this device', async () => {
    await signedIn(MANAGER, [], phonePush());
    expect(pushOn.mock.calls).toEqual([[MANAGER.token, 'ExponentPushToken[phone]']]);
  });

  it('NOT-07 PLT-07 the idle lock keeps the push address: it is given again only after the old session ends', async () => {
    let ended: () => void = () => undefined;
    const signOut = jest.fn(() => new Promise<void>((resolve) => (ended = resolve)));
    const signIn = jest
      .fn()
      .mockResolvedValueOnce(MANAGER)
      .mockResolvedValueOnce({ ...MANAGER, token: 'token-2' });
    const vault = memoryStaffVault();
    await vault.setContact({ reachedAt: NOW, seenAt: NOW });
    await render(
      <StationApp
        api={{ signIn, signOut, pushOn } as unknown as StationApi}
        store={memoryDeviceStore(DEVICE)}
        vault={vault}
        Scanner={() => null}
        local={memoryLocalSync({ clockOffsetMs: 0 })}
        push={phonePush()}
        now={() => NOW}
      />,
    );
    await fireEvent.changeText(await screen.findByLabelText('Staff number'), '0002');
    await enterPin('PIN', '2468');
    await press('Sign in');
    await screen.findByText('Hello, Tunde');
    await press('Lock now');
    await enterPin('PIN', '2468');
    await press('Unlock');
    await screen.findByText('Hello, Tunde');

    // The server drops this device's address when the old session signs out, so it must land first.
    expect(signOut).toHaveBeenCalledWith(MANAGER.token);
    expect(pushOn.mock.calls).toEqual([[MANAGER.token, 'ExponentPushToken[phone]']]);
    await act(async () => ended());
    expect(pushOn.mock.calls).toEqual([
      [MANAGER.token, 'ExponentPushToken[phone]'],
      ['token-2', 'ExponentPushToken[phone]'],
    ]);
  });

  it('NOT-01 without permission nothing is sent here', async () => {
    await signedIn(MANAGER, [], phonePush(null));
    expect(pushOn).not.toHaveBeenCalled();
  });

  it('NOT-01 when the server can’t be told, work goes on', async () => {
    pushOn.mockRejectedValue(new Error('no answer'));
    await signedIn(MANAGER, [], phonePush());
    expect(screen.getByText('Hello, Tunde')).toBeTruthy();
  });

  it('NOT-01 SHF-12 tapping one opens the variance it is about, and reads it', async () => {
    const push = phonePush();
    const local = await signedIn(MANAGER, [row(61)], push);
    await push.tap(uuid(61));
    expect(
      screen.getByText('Check the figures, then approve it or send it back for a recount.'),
    ).toBeTruthy();
    expect(local.saved).toMatchObject([{ values: { notification_id: uuid(61) } }]);
  });

  it('NOT-01 NFR-16 Back from a screen a tapped alert opened goes home, by the button or the Back key', async () => {
    const push = phonePush();
    await signedIn(MANAGER, [row(61)], push);
    await push.tap(uuid(61));
    expect(
      screen.getByText('Check the figures, then approve it or send it back for a recount.'),
    ).toBeTruthy();
    await press('Back');
    expect(await screen.findByText('Hello, Tunde')).toBeTruthy();

    await push.tap(uuid(61));
    expect(
      screen.getByText('Check the figures, then approve it or send it back for a recount.'),
    ).toBeTruthy();
    expect(await act(async () => pressBack())).toBe(true);
    expect(await screen.findByText('Hello, Tunde')).toBeTruthy();
  });

  it('NOT-01 opened from the alerts list, Back from the variance still goes to the shifts', async () => {
    await signedIn(MANAGER, [row(61)]);
    await press('Alerts (1 new)');
    await press('Decide this variance');
    await press('Back');
    expect(screen.queryByText('Hello, Tunde')).toBeNull();
    expect(
      screen.queryByText('Check the figures, then approve it or send it back for a recount.'),
    ).toBeNull();
  });

  it('NOT-01 tapped before signing in, it opens only after the PIN', async () => {
    const push = phonePush();
    await signedIn(MANAGER, [row(61)], push, async () => {
      await push.tap(uuid(61));
      expect(screen.getByLabelText('Staff number')).toBeTruthy();
    });
    expect(
      await screen.findByText('Check the figures, then approve it or send it back for a recount.'),
    ).toBeTruthy();
  });

  it('NOT-05 one for somebody else leads only to the person’s own inbox', async () => {
    const push = phonePush();
    const local = await signedIn(ATTENDANT, [row(61)], push);
    await push.tap(uuid(61));
    expect(screen.getByText('Nothing yet.')).toBeTruthy();
    expect(local.saved).toEqual([]);
  });

  it('NOT-01 never takes a half-filled form away', async () => {
    const push = phonePush();
    await signedIn(MANAGER, [row(61)], push);
    await press('Alerts (1 new)');
    await press('Decide this variance');
    await push.tap(uuid(62));
    expect(
      screen.getByText('Check the figures, then approve it or send it back for a recount.'),
    ).toBeTruthy();
    await press('Back');
    expect(await screen.findByText('Cash variance to approve')).toBeTruthy();
  });
});
