import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession, StationApi } from './api';
import { memoryDeviceStore } from './device-store';
import { StationApp } from './StationApp';
import { memoryLocalSync, type SyncSnapshot } from './sync/local-sync';
import type { AnnouncementState } from './sync/from-dip-ledger';
import type { ShiftState } from './sync/shifts';
import { enterPin } from './testing/pin';
import { expectTouchTargets } from './testing/touch';
import { memoryTillStore, NO_TAKINGS, type TillState } from './till/till-store';

// BR-SUB-03, BR-SUB-09, ADM-08: a business whose subscription ended, on the whole app.

const USER = '0193f5d2-0000-4000-8000-000000000004';
const STATION = '0193f5d2-0000-4000-8000-000000000003';
const DEVICE: RegisteredDevice = {
  tenantId: '0193f5d2-0000-4000-8000-000000000001',
  tenantName: 'Ade Petroleum',
  deviceId: '0193f5d2-0000-4000-8000-000000000002',
  deviceName: 'Pump tablet',
  stationId: STATION,
  stationName: 'Ikeja',
  credential: 'tenant.device.secret',
};
const ATTENDANT = [
  'shift.open',
  'shift.close',
  'fuel.sale.record',
  'mart.sale.record',
  'till.open',
];
const MANAGER = [...ATTENDANT, 'shift.variance.approve.tier1'];
const TITLE = 'No new shift or till';
const SHIFT: ShiftState = {
  id: 'shift-1',
  status: 'open',
  attendantId: USER,
  attendantName: 'Bisi Ade',
  attendantRole: 'attendant',
  mode: 'per_transaction',
  openedAt: new Date('2027-01-01T07:00:00.000Z'),
  nozzleIds: ['n-1'],
  openingMeters: { 'n-1': '1000.00' },
  counts: [],
  sales: [],
  readings: [],
  tests: [],
  resets: [],
};
const NOZZLES = [
  {
    id: 'n-1',
    label: 'Pump 1 A',
    meterReading: '1000.00',
    outOfService: false,
    productName: 'PMS',
  },
] as unknown as SyncSnapshot['nozzles'];
const TILL: TillState = {
  id: 'till-1',
  cashierId: USER,
  cashierName: 'Bisi Ade',
  openingFloatKobo: 0n,
  status: 'open',
  openedAt: '2027-01-01T07:00:00.000Z',
  deviceId: DEVICE.deviceId,
  shiftId: null,
  counts: [],
  takings: NO_TAKINGS,
};
const news = (id: string, title: string): AnnouncementState => ({
  id,
  kind: 'banner',
  title,
  body: `Body of ${title}`,
  endsAt: '2099-01-01T00:00:00.000Z',
  putAwayBy: [],
});

async function app(
  given: Partial<SyncSnapshot>,
  { permissions = ATTENDANT, tills = [] as TillState[] } = {},
) {
  const session: StaffSession = {
    token: 'token-1',
    userId: USER,
    expiresAt: new Date(Date.now() + 12 * 3_600_000).toISOString(),
    staffNumber: '0003',
    name: 'Bisi Ade',
    mustChangePin: false,
    idleMinutes: 5,
    permissions,
  };
  const api = {
    signIn: jest.fn(async () => session),
    signOut: jest.fn(async () => undefined),
    changePin: jest.fn(async () => undefined),
  } as unknown as jest.Mocked<StationApi>;
  const sync = memoryLocalSync({ connected: true, nozzles: NOZZLES, ...given });
  const till = memoryTillStore({ stationId: STATION, stationCode: 'IKJ', deviceCode: 1, tills });
  const local = Object.assign(sync, { till });
  await render(
    <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={() => null} local={local} />,
  );
  await screen.findByLabelText('Staff number');
  await signIn();
  await screen.findByText('Hello, Bisi');
  return { local, api };
}
async function signIn() {
  await fireEvent.changeText(screen.getByLabelText('Staff number'), '0003');
  await enterPin('PIN', '1357');
  await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
}
const press = async (name: string | RegExp) =>
  fireEvent.press((await screen.findAllByRole('button', { name }))[0]!);

describe('BR-SUB-03 a read-only business on the station app', () => {
  it('BR-SUB-03 says why on Home and whom to call, and offers no new shift', async () => {
    await app({ readOnly: true });
    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(screen.getByText(/Call the owner of the business/)).toBeTruthy();
    expect(screen.queryByText('Open a shift')).toBeNull();
    expect(screen.queryByText('Open a shift to start selling.')).toBeNull();
    expectTouchTargets();
  });

  it('BR-SUB-03 tells the owner to pay instead of whom to call', async () => {
    await app({ readOnly: true }, { permissions: [...MANAGER, 'subscription.manage'] });
    expect(screen.getByText(/^Pay on the web/)).toBeTruthy();
    expect(screen.queryByText(/Call the owner/)).toBeNull();
  });

  it('BR-SUB-03 the Shifts screen shows its history and no way to open one', async () => {
    await app({ readOnly: true, shifts: [SHIFT] }, { permissions: MANAGER });
    await press('Shifts');
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(screen.queryByText('Open a shift')).toBeNull();
    expect(screen.getAllByText('Bisi Ade').length).toBeGreaterThan(0);
  });

  it('BR-SUB-03 an open shift sells on and closes', async () => {
    await app({ readOnly: true, shifts: [SHIFT] });
    expect(screen.getByRole('button', { name: 'Record a sale' })).toBeTruthy();
    await press('Close shift');
    expect(await screen.findByLabelText('Closing meter of Pump 1 A')).toBeTruthy();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('BR-SUB-03 a form that was open when the phone was told saves nothing, and opens again after paying', async () => {
    const { local, api } = await app({});
    await press('Open a shift');
    await screen.findByText('Pump 1 A', { exact: false });
    await act(async () => local.set({ readOnly: true }));
    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(screen.queryByText('Pump 1 A', { exact: false })).toBeNull();
    // Paid: the next sync opens it again, with the same person signed in.
    await act(async () => local.set({ readOnly: false }));
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.getByText('Pump 1 A', { exact: false })).toBeTruthy();
    expect(api.signIn).toHaveBeenCalledTimes(1);
    expect(api.signOut).not.toHaveBeenCalled();
    expect(local.saved).toEqual([]);
  });

  it('BR-SUB-03 no till opens, and one that is open goes on', async () => {
    await app({ readOnly: true });
    await press('Till');
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open till' })).toBeNull();
  });

  it('BR-SUB-03 an open till goes on to its close', async () => {
    await app({ readOnly: true }, { tills: [TILL] });
    await press('Till');
    expect(await screen.findByLabelText(/Search/)).toBeTruthy();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('BR-SUB-03 people still change user and sign in, and what waits for upload stays', async () => {
    const { local } = await app({ readOnly: true, pending: 3 });
    expect(screen.getByText('3 changes waiting to upload.')).toBeTruthy();
    await press('Switch user');
    await screen.findByText('Who is signing in?');
    await press('Someone else');
    await signIn();
    expect(await screen.findByText('3 changes waiting to upload.')).toBeTruthy();
    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(local.wiped).toBe(0);
  });
});

describe('ADM-08 announcements on the station app', () => {
  it('ADM-08 shows one line on Home, opens it, and puts it away', async () => {
    await app({ announcements: [news('a', 'Offices closed'), news('b', 'New reports')] });
    expect(screen.getByText('Offices closed')).toBeTruthy();
    expect(screen.queryByText('New reports')).toBeNull();
    expect(screen.queryByText('Body of Offices closed')).toBeNull();
    await press('From Dip Ledger: Offices closed');
    expect(screen.getByText('Body of Offices closed')).toBeTruthy();
    expectTouchTargets();
    await press('Put away');
    expect(screen.queryByText('Offices closed')).toBeNull();
    expect(screen.getByText('New reports')).toBeTruthy();
  });

  it('ADM-08 never over a shift in progress or the till', async () => {
    const { local } = await app({ announcements: [news('a', 'Offices closed')], shifts: [SHIFT] });
    expect(screen.queryByText('Offices closed')).toBeNull();
    await act(async () => local.set({ shifts: [] }));
    expect(screen.getByText('Offices closed')).toBeTruthy();
    await press('Till');
    await screen.findByText('Open the till');
    expect(screen.queryByText('Offices closed')).toBeNull();
  });
});

describe('BIL-08 what the plan does not have', () => {
  const NONE = 'Not in your plan';
  const noFuel = { features: { 'forecourt.shifts': false, 'mart.pos': true } };
  const noShop = { features: { 'forecourt.shifts': true, 'mart.pos': false } };

  it('BIL-08 a shop without pumps sees nothing of fuel, and no word about it', async () => {
    await app(noFuel, { permissions: [...MANAGER, 'pump.service.set', 'pump.test.record'] });
    for (const name of ['Open a shift', 'Shifts', 'Pumps', 'Pump tests'])
      expect(screen.queryByText(name)).toBeNull();
    expect(screen.queryByText(NONE)).toBeNull();
    await press('Till');
    expect(await screen.findByRole('button', { name: 'Open till' })).toBeTruthy();
  });

  it('BIL-08 BR-SUB-09 fuel taken out of the plan: an open shift sells on and closes, and no new one opens', async () => {
    await app({ ...noFuel, shifts: [SHIFT] });
    expect(screen.getByText(NONE)).toBeTruthy();
    expect(screen.queryByText('Open a shift')).toBeNull();
    expect(screen.getByRole('button', { name: 'Record a sale' })).toBeTruthy();
    await press('Close shift');
    expect(await screen.findByLabelText('Closing meter of Pump 1 A')).toBeTruthy();
  });

  it('BIL-08 a shift form that was open when the phone was told saves nothing', async () => {
    const { local } = await app({});
    await press('Open a shift');
    await screen.findByText('Pump 1 A', { exact: false });
    await act(async () => local.set(noFuel));
    expect(screen.getByText(NONE)).toBeTruthy();
    await expect(local.save('shifts', {}, USER)).rejects.toThrow(/does not have "Fuel shifts"/);
    expect(local.saved).toEqual([]);
  });

  it('BIL-08 without the shop there is no Till and nothing of its stock', async () => {
    await app(noShop, { permissions: [...MANAGER, 'goods.receive', 'stock.count'] });
    expect(screen.queryByRole('button', { name: 'Till' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open a shift' })).toBeTruthy();
    expect(screen.queryByText('Receive goods')).toBeNull();
  });

  it('BIL-08 the shop taken out of the plan: an open till goes on, and then no other opens', async () => {
    const openTills = [{ cashierId: USER, shiftId: null }];
    await app({ ...noShop, openTills }, { tills: [TILL] });
    await press('Till');
    expect(await screen.findByLabelText(/Search/)).toBeTruthy();
  });

  it('BIL-08 a till that just closed here does not open again', async () => {
    await app({ ...noShop, openTills: [{ cashierId: USER, shiftId: null }] });
    await press('Till');
    expect(await screen.findByText(NONE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open till' })).toBeNull();
  });
});

describe('ROLE-05 a right that is gone', () => {
  it('ROLE-05 their open shift can still be closed, and sells no more', async () => {
    await app({ shifts: [SHIFT] }, { permissions: [] });
    expect(screen.queryByRole('button', { name: 'Record a sale' })).toBeNull();
    expect(screen.queryByText('Open a shift')).toBeNull();
    await press('Close shift');
    expect(await screen.findByLabelText('Closing meter of Pump 1 A')).toBeTruthy();
  });

  it('ROLE-05 their open till goes straight to its count', async () => {
    const openTills = [{ cashierId: USER, shiftId: null }];
    await app({ openTills }, { permissions: [], tills: [TILL] });
    await press('Till');
    expect(await screen.findByLabelText('Cash in the drawer (₦)')).toBeTruthy();
    expect(screen.queryByLabelText(/Search/)).toBeNull();
  });

  it('ROLE-05 without a till of their own they open none', async () => {
    await app({ openTills: [{ cashierId: USER, shiftId: null }] }, { permissions: ['shift.open'] });
    await press('Till');
    expect(await screen.findByText('You may not sell at the till. Ask a manager.')).toBeTruthy();
  });
});
