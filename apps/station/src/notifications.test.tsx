import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { notificationReadUpload, type RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession, StationApi } from './api';
import { memoryDeviceStore } from './device-store';
import { memoryStaffVault } from './staff-vault';
import { StationApp } from './StationApp';
import { memoryLocalSync } from './sync/local-sync';
import { inboxItems, type NotificationRow } from './sync/notifications';
import type { ShiftState } from './sync/shifts';
import { enterPin } from './testing/pin';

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
  mode: 'per_transaction',
  openedAt: new Date(NOW - 3_600_000),
  status: 'pending_approval',
  nozzleIds: [],
  openingMeters: {},
  counts: [
    {
      id: uuid(41),
      expectedSalesKobo: 9_500_000n,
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

const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));

async function signedIn(as: StaffSession, rows: NotificationRow[]) {
  const local = memoryLocalSync({ clockOffsetMs: 0, shifts: [WAITING], inbox: inboxItems(rows) });
  const vault = memoryStaffVault();
  await vault.setContact({ reachedAt: NOW, seenAt: NOW });
  await render(
    <StationApp
      api={{ signIn: async () => as, signOut: async () => undefined } as unknown as StationApi}
      store={memoryDeviceStore(DEVICE)}
      vault={vault}
      Scanner={() => null}
      local={local}
      now={() => NOW}
    />,
  );
  await fireEvent.changeText(await screen.findByLabelText('Staff number'), '0002');
  await enterPin('PIN', '2468');
  await press('Sign in');
  await screen.findByText(`Hello, ${as.name}`);
  return local;
}

describe('NOT-01 the inbox on the device', () => {
  it('NOT-01 SHF-12 a manager goes from a notification to the variance it is about', async () => {
    const local = await signedIn(MANAGER, [row(61)]);
    await press('Notifications (1 new)');
    expect(screen.getByText('Cash variance to approve')).toBeTruthy();
    expect(screen.getByText('Musa Bello’s shift is short by ₦5,000.00.')).toBeTruthy();
    await press('Decide this variance');
    expect(screen.getByText('Short by ₦5,000.00.')).toBeTruthy();
    expect(local.saved).toMatchObject([{ table: 'notification_reads', createdBy: TUNDE }]);
    expect(notificationReadUpload.parse(local.saved[0]!.values)).toEqual({
      notification_id: uuid(61),
    });
  });

  it('SHF-14 a manager may see, not decide, a variance that is for the owner', async () => {
    await signedIn(MANAGER, [row(61, { type: 'variance_above_tier2' })]);
    await press('Notifications (1 new)');
    expect(screen.getByText('Large cash variance')).toBeTruthy();
    expect(screen.queryByText('Decide this variance')).toBeNull();
    expect(screen.getByText('See this variance')).toBeTruthy();
  });

  it('NOT-01 marks only the new ones as read, and says so when the rows come back', async () => {
    const rows = [row(61), row(62, { type: 'long_shift' }), row(63, { is_read: 1 })];
    const local = await signedIn(MANAGER, rows);
    await press('Notifications (2 new)');
    await press('Mark all as read');
    expect(local.saved.map(({ values }) => values.notification_id)).toEqual([uuid(61), uuid(62)]);
    await act(() =>
      local.set({ inbox: inboxItems(rows.map((each) => ({ ...each, is_read: 1 }))) }),
    );
    expect(screen.queryByText('Mark all as read')).toBeNull();
    await press('Back');
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy();
  });

  it('NOT-01 never shows the notifications of whoever was signed in before', async () => {
    await signedIn(ATTENDANT, [row(61)]);
    await press('Notifications');
    expect(screen.getByText('Nothing yet.')).toBeTruthy();
    expect(screen.queryByText('Cash variance to approve')).toBeNull();
  });

  it('SHF-12 an attendant is led to their shifts, not to a decision', async () => {
    const decided = { type: 'approval_decided', user_id: MUSA };
    await signedIn(ATTENDANT, [
      row(61, { ...decided, params: JSON.stringify({ station: 'Ikeja', decision: 'reject' }) }),
    ]);
    await press('Notifications (1 new)');
    expect(screen.getByText('Cash sent back for a recount')).toBeTruthy();
    expect(screen.queryByText('Decide this variance')).toBeNull();
    await press('See my shifts');
    expect(screen.getByText(/Shifts/)).toBeTruthy();
  });

  it('NOT-01 leaves out a type this build does not know', () => {
    expect(inboxItems([row(61, { type: 'from_the_future' }), row(62)])).toHaveLength(1);
  });
});
