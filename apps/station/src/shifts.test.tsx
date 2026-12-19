import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { fuelSaleUpload, fuelSaleVoidUpload, shiftOpening } from '@dip-ledger/contracts';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { ApiError, NetworkError, type StaffSession, type StationApi } from './api';
import { memoryDeviceStore } from './device-store';
import { t } from './i18n';
import { en } from './i18n/en';
import { StationApp } from './StationApp';
import { memoryStaffVault } from './staff-vault';
import { memoryLocalSync, type SyncSnapshot } from './sync/local-sync';
import {
  nozzleStates,
  sellingShifts,
  shiftStates,
  takings,
  type NozzleState,
  type SaleState,
  type ShiftState,
} from './sync/shifts';
import { enterPin } from './testing/pin';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(3);
const MUSA = uuid(4);
const GRACE = uuid(5);
const TUNDE = uuid(6);
const NOW = Date.parse('2026-12-19T09:00:00.000Z');

const DEVICE: RegisteredDevice = {
  tenantId: uuid(1),
  tenantName: 'Ade Petroleum',
  deviceId: uuid(2),
  deviceName: 'Pump tablet',
  stationId: STATION,
  stationName: 'Ikeja',
  credential: 'tenant.device.secret',
};
const person = (userId: string, staffNumber: string, name: string, permissions: string[]) =>
  ({
    token: `token-${staffNumber}`,
    userId,
    expiresAt: '2026-12-19T20:00:00.000Z',
    staffNumber,
    name,
    mustChangePin: false,
    idleMinutes: 60,
    permissions,
  }) satisfies StaffSession;
const ATTENDANT = person(MUSA, '0003', 'Musa Bello', ['shift.open', 'fuel.sale.record']);
const MANAGER = person(TUNDE, '0002', 'Tunde Ajayi', [
  'shift.open',
  'fuel.sale.record',
  'shift.variance.approve.tier1',
]);

const nozzle = (n: number, label: string, more: Partial<NozzleState> = {}): NozzleState => ({
  id: uuid(n),
  label,
  pumpName: label.slice(0, 6),
  productId: 'pms',
  productName: 'PMS (petrol)',
  unit: 'litre',
  meterReading: '1000.00',
  outOfService: false,
  ...more,
});
const A = nozzle(11, 'Pump 1 A');
const B = nozzle(12, 'Pump 1 B');
const C = nozzle(13, 'Pump 2 A');
const shift = (more: Partial<ShiftState> = {}): ShiftState => ({
  id: uuid(21),
  attendantId: MUSA,
  attendantName: 'Musa Bello',
  mode: 'per_transaction',
  openedAt: new Date(NOW - 3_600_000),
  nozzleIds: [A.id, B.id],
  sales: [],
  ...more,
});
const sale = (agoMs: number, more: Partial<SaleState> = {}): SaleState => ({
  id: uuid(31),
  nozzleId: A.id,
  productId: 'pms',
  quantityMilli: 5_000n,
  amountKobo: 475_000n,
  method: 'cash',
  reference: null,
  soldAt: new Date(NOW - agoMs),
  voided: null,
  ...more,
});
const STATION_DATA: Partial<SyncSnapshot> = {
  stationName: 'Ikeja',
  clockOffsetMs: 0,
  recordingMode: 'per_transaction',
  nozzles: [A, B, C],
  attendants: [
    { userId: GRACE, name: 'Grace Effiong' },
    { userId: MUSA, name: 'Musa Bello' },
  ],
  fuel: [
    {
      productId: 'pms',
      name: 'PMS (petrol)',
      unit: 'litre',
      prices: [
        {
          productId: 'pms',
          stationId: null,
          priceKobo: 95_000n,
          effectiveAt: new Date(NOW - 86_400_000),
          endsAt: null,
        },
      ],
    },
  ],
};

const PINS: Record<string, { pin: string; session: StaffSession }> = {
  '0003': { pin: '1234', session: ATTENDANT },
  '0002': { pin: '2468', session: MANAGER },
};

const press = (name: string | RegExp) => fireEvent.press(screen.getByRole('button', { name }));
const choose = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));
const tick = (name: string) => fireEvent.press(screen.getByRole('checkbox', { name }));

async function signedIn(as: StaffSession, data: Partial<SyncSnapshot> = {}) {
  const network = { up: true };
  const signIn = jest.fn(async (_credential: string, staffNumber: string, pin: string) => {
    if (!network.up) throw new NetworkError();
    const known = PINS[staffNumber];
    if (known?.pin !== pin) throw new ApiError(401, 'WRONG_PIN', 'wrong');
    return known.session;
  });
  const signOut = jest.fn(async () => undefined);
  const api = { signIn, signOut } as unknown as StationApi;
  const local = memoryLocalSync({ ...STATION_DATA, ...data });
  const clock = { now: NOW };
  const vault = memoryStaffVault();
  await vault.setContact({ reachedAt: NOW, seenAt: NOW });
  await render(
    <StationApp
      api={api}
      store={memoryDeviceStore(DEVICE)}
      vault={vault}
      Scanner={() => null}
      local={local}
      now={() => clock.now}
    />,
  );
  await fireEvent.changeText(await screen.findByLabelText('Staff number'), as.staffNumber);
  await enterPin('PIN', PINS[as.staffNumber]!.pin);
  await press('Sign in');
  await screen.findByText(`Hello, ${as.name}`);
  return { clock, local, network, signIn, signOut };
}

const isDisabled = (role: 'button' | 'checkbox', name: string) =>
  screen.getByRole(role, { name }).props.accessibilityState.disabled;

describe('SHF-01 opening a shift on the device', () => {
  it('SHF-01 an attendant opens their own shift, meters pre-filled, in a form the server takes', async () => {
    const { local } = await signedIn(ATTENDANT);
    await press('Shifts');
    expect(screen.getByText('You have no open shift.')).toBeTruthy();
    await press('Open a shift');
    expect(screen.queryByText('Attendant')).toBeNull();
    expect(isDisabled('button', 'Open shift')).toBe(true);
    await tick('Pump 1 A');
    await tick('Pump 1 B');
    expect(screen.getByLabelText('Opening meter of Pump 1 A').props.value).toBe('1000.00');
    await press('Open shift');

    expect(local.saved).toHaveLength(1);
    const [saved] = local.saved;
    expect(saved).toMatchObject({
      table: 'shifts',
      createdBy: MUSA,
      values: { attendant_id: MUSA, mode: 'per_transaction', status: 'open' },
    });
    const uploaded = shiftOpening.parse(saved!.values);
    expect(uploaded.nozzles.map((each) => each.nozzle_id)).toEqual([A.id, B.id]);
    expect(uploaded.nozzles[0]).toMatchObject({
      previous_meter: '1000.00',
      opening_meter: '1000.00',
    });
  });

  it('SHF-S1 a manager picks the attendant, and the station decides the recording mode', async () => {
    const { local } = await signedIn(MANAGER, { recordingMode: 'totals' });
    await press('Shifts');
    await press('Open a shift');
    await tick('Pump 2 A');
    expect(isDisabled('button', 'Open shift')).toBe(true);
    await choose('Grace Effiong');
    await press('Open shift');
    expect(local.saved[0]).toMatchObject({
      createdBy: TUNDE,
      values: { attendant_id: GRACE, mode: 'totals' },
    });
  });

  it('BR-SHF-01 SET-06 offers only free nozzles of working pumps', async () => {
    await signedIn(MANAGER, {
      nozzles: [A, B, { ...C, outOfService: true }],
      shifts: [shift({ nozzleIds: [A.id] })],
    });
    await press('Shifts');
    await press('Open a shift');
    expect(isDisabled('checkbox', 'Pump 1 A')).toBe(true);
    expect(isDisabled('checkbox', 'Pump 1 B')).toBe(false);
    expect(isDisabled('checkbox', 'Pump 2 A')).toBe(true);
    expect(screen.getByText('In an open shift')).toBeTruthy();
    expect(screen.getByText('Out of service')).toBeTruthy();
  });

  it('BR-SHF-03 a different opening meter needs a reason', async () => {
    const { local } = await signedIn(ATTENDANT);
    await press('Shifts');
    await press('Open a shift');
    await tick('Pump 1 A');
    const meter = screen.getByLabelText('Opening meter of Pump 1 A');
    await fireEvent.changeText(meter, '1000.123');
    expect(
      screen.getByText('Type the meter in litres, with at most 2 decimal places.'),
    ).toBeTruthy();
    // The same reading written differently is no change.
    await fireEvent.changeText(meter, '1000');
    expect(isDisabled('button', 'Open shift')).toBe(false);
    await fireEvent.changeText(meter, '1012.5');
    expect(isDisabled('button', 'Open shift')).toBe(true);
    await choose('Fuel was sold between shifts');
    await fireEvent.changeText(screen.getByLabelText('Note (optional)'), ' Night guard ');
    await press('Open shift');
    expect(shiftOpening.parse(local.saved[0]!.values).nozzles).toEqual([
      {
        nozzle_id: A.id,
        previous_meter: '1000.00',
        opening_meter: '1012.5',
        reason: 'sold_between_shifts',
        note: 'Night guard',
      },
    ]);
  });
});

describe('SHF-03 recording a sale on the device', () => {
  it('SHF-03 a cash sale by naira takes four touches besides typing the amount', async () => {
    const { local } = await signedIn(ATTENDANT, { shifts: [shift()] });
    await press('Record a sale');
    await choose('Pump 1 A'); // 1
    expect(screen.getByText('PMS (petrol) · ₦950.00 / litre')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Amount in ₦'), '5000'); // 2
    expect(screen.getByText('= 5.263 litres')).toBeTruthy();
    await choose('Cash'); // 3
    await press('Save sale · ₦5,000.00'); // 4
    expect(screen.getByText(/^Saved: Pump 1 A, 5\.263 litres, ₦5,000\.00, Cash\.$/)).toBeTruthy();
    expect(local.saved[0]).toMatchObject({ table: 'fuel_sales', createdBy: MUSA });
    expect(fuelSaleUpload.parse(local.saved[0]!.values)).toEqual({
      shift_id: uuid(21),
      nozzle_id: A.id,
      entered_as: 'naira',
      quantity_milli: 5_263n,
      unit_price_kobo: 95_000n,
      amount_kobo: 500_000n,
      method: 'cash',
      reference: null,
    });
    // Ready for the next customer, with nothing left over from this one.
    expect(screen.getByLabelText('Amount in ₦').props.value).toBe('');
    expect(isDisabled('button', 'Save sale')).toBe(true);
  });

  it('SHF-03 SHF-04 by litres, with a reference that is never needed', async () => {
    const { local } = await signedIn(ATTENDANT, { shifts: [shift({ nozzleIds: [A.id] })] });
    await press('Record a sale');
    await press('Enter litres instead');
    await fireEvent.changeText(screen.getByLabelText('Litres'), '10.5');
    expect(screen.getByText('= ₦9,975.00')).toBeTruthy();
    await choose('Transfer');
    expect(isDisabled('button', 'Save sale · ₦9,975.00')).toBe(false);
    await fireEvent.changeText(screen.getByLabelText('Reference (optional)'), ' T-88 ');
    await press('Save sale · ₦9,975.00');
    expect(fuelSaleUpload.parse(local.saved[0]!.values)).toMatchObject({
      entered_as: 'litres',
      quantity_milli: 10_500n,
      amount_kobo: 997_500n,
      method: 'transfer',
      reference: 'T-88',
    });
  });

  it('SHF-02 shows only the nozzles of the person’s own open shift', async () => {
    await signedIn(ATTENDANT, {
      shifts: [
        shift(),
        shift({ id: uuid(22), attendantId: GRACE, attendantName: 'Grace', nozzleIds: [C.id] }),
      ],
    });
    await press('Record a sale');
    expect(screen.getByRole('radio', { name: 'Pump 1 B' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Pump 2 A' })).toBeNull();
    await press('Back');
    await press('Shifts');
    expect(screen.queryByText(/Grace/)).toBeNull();
  });

  it('SHF-02 SHF-07 no selling without an own shift, or in one that records totals', async () => {
    const { local } = await signedIn(ATTENDANT);
    expect(screen.queryByRole('button', { name: 'Record a sale' })).toBeNull();
    await act(async () => local.set({ shifts: [shift({ mode: 'totals' })] }));
    expect(screen.queryByRole('button', { name: 'Record a sale' })).toBeNull();
    await act(async () => local.set({ shifts: [shift()] }));
    expect(screen.getByRole('button', { name: 'Record a sale' })).toBeTruthy();
  });

  it('SET-06 warns about an out-of-service pump and still records the sale', async () => {
    const { local } = await signedIn(ATTENDANT, {
      shifts: [shift()],
      nozzles: [{ ...A, outOfService: true }, B],
    });
    await press('Record a sale');
    await choose('Pump 1 A');
    expect(screen.getByText('Pump 1 is marked out of service. The sale will say so.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Amount in ₦'), '950');
    await choose('Card');
    await press('Save sale · ₦950.00');
    expect(local.saved).toHaveLength(1);
  });

  it('BR-PRC-02 asks again when the price changed while the sale was being entered', async () => {
    const [pms] = STATION_DATA.fuel!;
    const later = { ...pms!.prices[0]!, priceKobo: 100_000n, effectiveAt: new Date(NOW + 60_000) };
    const { clock, local } = await signedIn(ATTENDANT, {
      shifts: [shift({ nozzleIds: [A.id] })],
      fuel: [{ ...pms!, prices: [...pms!.prices, later] }],
    });
    await press('Record a sale');
    await fireEvent.changeText(screen.getByLabelText('Amount in ₦'), '5000');
    await choose('Cash');
    clock.now = NOW + 60_000;
    await press('Save sale · ₦5,000.00');
    expect(local.saved).toHaveLength(0);
    expect(
      screen.getByText('The price changed to ₦1,000.00. Check the sale and save it again.'),
    ).toBeTruthy();
    expect(screen.getByText('= 5 litres')).toBeTruthy();
    await press('Save sale · ₦5,000.00');
    expect(local.saved[0]!.values).toMatchObject({ unit_price_kobo: '100000' });
  });
});

describe('SHF-06 voiding a sale on the device', () => {
  const open = async (as: StaffSession, agoMs: number) => {
    const app = await signedIn(as, { shifts: [shift({ sales: [sale(agoMs)] })] });
    await press('Shifts');
    expect(screen.getByText('1 sale · ₦4,750.00')).toBeTruthy();
    await press(/^Sales of /);
    await press(/^Void the ₦4,750\.00 sale/);
    return app;
  };

  it('SHF-06 the attendant voids within two minutes, with a reason', async () => {
    const { local, signIn } = await open(ATTENDANT, 60_000);
    expect(isDisabled('button', 'Void sale')).toBe(true);
    await choose('Wrong amount');
    await press('Void sale');
    expect(local.saved[0]).toMatchObject({ table: 'fuel_sale_voids', createdBy: MUSA });
    expect(fuelSaleVoidUpload.parse(local.saved[0]!.values)).toEqual({
      sale_id: uuid(31),
      reason: 'wrong_amount',
      note: null,
      approved_by: null,
    });
    expect(signIn).toHaveBeenCalledTimes(1);
  });

  it('SHF-06 after two minutes a manager’s PIN is needed, and the attendant stays signed in', async () => {
    const { local, signOut } = await open(ATTENDANT, 121_000);
    await choose('Wrong nozzle');
    expect(isDisabled('button', 'Void sale')).toBe(true);
    // The attendant's own PIN is no approval.
    await fireEvent.changeText(screen.getByLabelText("Manager's staff number"), '0003');
    await enterPin("Manager's PIN", '1234');
    await press('Void sale');
    expect(screen.getByText('This person cannot approve a void at this station.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Manager's staff number"), '0002');
    await enterPin("Manager's PIN", '1111');
    await press('Void sale');
    expect(screen.getByText('Wrong staff number or PIN.')).toBeTruthy();
    expect(local.saved).toHaveLength(0);
    await enterPin("Manager's PIN", '2468');
    await press('Void sale');
    expect(local.saved[0]).toMatchObject({ createdBy: MUSA, values: { approved_by: TUNDE } });
    // The check left no second session on the server.
    expect(signOut).toHaveBeenLastCalledWith('token-0002');
    expect(local.connectedAs).toBe(MUSA);
  });

  it('SHF-06 DEV-07 approves offline once the manager has signed in on this device', async () => {
    const { local, network } = await open(ATTENDANT, 121_000);
    await choose('Other');
    const approve = async () => {
      await fireEvent.changeText(screen.getByLabelText("Manager's staff number"), '0002');
      await enterPin("Manager's PIN", '2468');
      await press('Void sale');
    };
    network.up = false;
    await approve();
    expect(screen.getByText(/once you have signed in on this device with one\.$/)).toBeTruthy();
    expect(local.saved).toHaveLength(0);
    // First approval with a connection, the next sale's without.
    network.up = true;
    await approve();
    expect(local.saved).toHaveLength(1);
    network.up = false;
    await press(/^Void the ₦4,750\.00 sale/);
    await choose('Other');
    await approve();
    expect(local.saved[1]!.values).toMatchObject({ approved_by: TUNDE });
  });

  it('SHF-06 the two minutes may run out while the reason is being picked', async () => {
    const { clock, local } = await open(ATTENDANT, 60_000);
    await choose('Wrong amount');
    clock.now = NOW + 90_000;
    await press('Void sale');
    expect(local.saved).toHaveLength(0);
    expect(screen.getByLabelText("Manager's staff number")).toBeTruthy();
  });

  it('SHF-06 a manager signed in voids any sale of the station without another PIN', async () => {
    const { local } = await open(MANAGER, 3_600_000);
    await choose('Wrong payment method');
    await press('Void sale');
    expect(local.saved[0]).toMatchObject({ createdBy: TUNDE, values: { approved_by: null } });
  });

  it('SHF-06 a voided sale stays listed with its reason and no longer counts', async () => {
    await signedIn(MANAGER, { shifts: [shift({ sales: [sale(0, { voided: 'wrong_amount' })] })] });
    await press('Shifts');
    expect(screen.getByText('0 sales · ₦0.00')).toBeTruthy();
    await press(/^Sales of /);
    expect(screen.getByText('Voided: Wrong amount')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Void the/ })).toBeNull();
  });
});

describe('shift rows on the device', () => {
  const row = {
    id: 's',
    attendant_id: MUSA,
    mode: 'per_transaction',
    opened_at: '2026-12-19 08:00:00.5Z',
    nozzles: null,
  };
  const people = [{ userId: MUSA, name: 'Musa Bello' }];

  it('SHF-01 a shift opened here has its nozzles before and after the server answers', () => {
    const nozzles = JSON.stringify([{ nozzle_id: 'a' }, { nozzle_id: 'b' }]);
    const [before] = shiftStates([{ ...row, nozzles }], [], [], [], people);
    const [after] = shiftStates(
      [row],
      [
        { shift_id: 's', nozzle_id: 'a' },
        { shift_id: 's', nozzle_id: 'b' },
        { shift_id: 'another', nozzle_id: 'c' },
      ],
      [],
      [],
      people,
    );
    expect(before!.nozzleIds).toEqual(['a', 'b']);
    expect(after!.nozzleIds).toEqual(['a', 'b']);
    expect(after).toMatchObject({ attendantName: 'Musa Bello' });
    expect(after!.openedAt.toISOString()).toBe('2026-12-19T08:00:00.500Z');
  });

  it('SHF-06 BR-NUM-01 counts whole kobo, newest sale first, without voided ones', () => {
    const made = (id: string, amount: string, at: string) => ({
      id,
      shift_id: 's',
      nozzle_id: 'a',
      product_id: 'pms',
      quantity_milli: '1000',
      amount_kobo: amount,
      method: 'cash',
      reference: null,
      sold_at: at,
    });
    const [state] = shiftStates(
      [row],
      [],
      [
        made('one', '9007199254740993', '2026-12-19T08:01:00Z'),
        made('two', '2', '2026-12-19T08:03:00Z'),
        made('three', '500', '2026-12-19T08:02:00Z'),
      ],
      [{ sale_id: 'three', reason: 'other' }],
      people,
    );
    expect(state!.sales.map((each) => each.id)).toEqual(['two', 'three', 'one']);
    expect(takings(state!)).toEqual({ count: 2, amountKobo: 9007199254740995n });
    expect(sellingShifts([state!], MUSA)).toHaveLength(1);
    expect(sellingShifts([state!], GRACE)).toHaveLength(0);
  });

  it('SET-06 a nozzle follows its pump out of service', () => {
    const [state] = nozzleStates(
      [
        {
          id: 'n',
          name: 'A',
          pump_id: 'p',
          pump_name: 'Pump 1',
          product_id: 'pms',
          product_name: 'PMS',
          unit: 'litre',
          meter_reading: '1000.00',
        },
      ],
      [{ id: 'p', outOfService: true }],
    );
    expect(state).toMatchObject({ label: 'Pump 1 A', outOfService: true });
  });
});

describe('L10N-01 strings', () => {
  it('L10N-01 fills in each {name} and leaves none behind', () => {
    expect(t('open.meter', { nozzle: 'Pump 1 A' })).toBe('Opening meter of Pump 1 A');
    for (const [key, text] of Object.entries(en)) {
      const names = [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name!);
      const filled = t(
        key as keyof typeof en,
        Object.fromEntries(names.map((name) => [name, 'x'])),
      );
      expect(filled).not.toMatch(/[{}]/);
    }
  });
});
