import { firstName } from './screens/HomeScreen';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { color, font } from '@dip-ledger/ui';
import { Keyboard, StyleSheet, type StyleProp, type TextStyle } from 'react-native';
import {
  fuelSaleUpload,
  fuelSaleVoidUpload,
  priceReadingUpload,
  pumpTestUpload,
  shiftClosingUpload,
  shiftDecisionUpload,
  shiftOpening,
  shiftRecountUpload,
  terminalTotalUpload,
  type ShiftDay,
  type ShiftSales,
} from '@dip-ledger/contracts';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { ApiError, NetworkError, type StaffSession, type StationApi } from './api';
import { memoryDeviceStore } from './device-store';
import { t } from './i18n';
import { en } from './i18n/en';
import { StationApp, type StationServices } from './StationApp';
import { FACES } from './type';
import { pressBack } from './ui';
import { memoryStaffVault } from './staff-vault';
import { memoryLocalSync, type LocalSync, type SyncSnapshot } from './sync/local-sync';
import { memoryTillStore } from './till/till-store';
import type { ReceiptPrinter } from './till/printer';
import {
  hasLateReading,
  knownShifts,
  nozzleStates,
  sellingShifts,
  shiftStates,
  takings,
  testedMilli,
  varianceStep,
  workingShifts,
  type ClosingRow,
  type CountRow,
  type CountState,
  type NozzleState,
  type PumpTestState,
  type ReadingState,
  type SaleState,
  type ShiftState,
} from './sync/shifts';
import {
  dayCard,
  reportStates,
  shiftCard,
  terminalStates,
  type ReportState,
  type SegmentRow,
  type TerminalState,
} from './sync/reports';
import { basisText } from './screens/CardTerminals';
import { salesLines, salesSummary } from './screens/ShiftSalesScreen';
import { formatLagosTime } from './screens/NeedsAttentionScreen';
import { enterPin } from './testing/pin';
import { expectTouchTargets, tallness } from './testing/touch';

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
const ATTENDANT = person(MUSA, '0003', 'Musa Bello', [
  'shift.open',
  'shift.close',
  'fuel.sale.record',
]);
const MANAGER = person(TUNDE, '0002', 'Tunde Ajayi', [
  'shift.open',
  'shift.close',
  'fuel.sale.record',
  'shift.variance.approve.tier1',
  'pump.test.record',
  'reports.station.view',
]);

const OWNER = person(uuid(7), '0001', 'Adaeze Nwosu', [
  ...MANAGER.permissions,
  'shift.variance.approve.tier2',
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
  attendantRole: 'pump_attendant',
  mode: 'per_transaction',
  openedAt: new Date(NOW - 3_600_000),
  status: 'open',
  nozzleIds: [A.id, B.id],
  openingMeters: { [A.id]: '1000.00', [B.id]: '1000.00' },
  counts: [],
  sales: [],
  readings: [],
  tests: [],
  resets: [],
  ...more,
});
/** 20 litres of Pump 1 A, all of it poured back. */
const pumpTest = (more: Partial<PumpTestState> = {}): PumpTestState => ({
  id: uuid(51),
  nozzleId: A.id,
  dispensedMilli: 20_000n,
  returnedMilli: 20_000n,
  witness: 'Grace Effiong',
  at: new Date(NOW - 600_000),
  takenBack: false,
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

/** PMS went from ₦950 to ₦960 so long ago; below zero is still to come. */
const repriced = (agoMs: number) => {
  const [pms] = STATION_DATA.fuel!;
  const before = { ...pms!.prices[0]!, endsAt: new Date(NOW - agoMs) };
  const after = { ...before, priceKobo: 96_000n, effectiveAt: before.endsAt, endsAt: null };
  return [{ ...pms!, prices: [before, after] }];
};

const PINS: Record<string, { pin: string; session: StaffSession }> = {
  '0003': { pin: '1234', session: ATTENDANT },
  '0002': { pin: '2468', session: MANAGER },
  '0001': { pin: '1357', session: OWNER },
};

/** NFR-16: before each press, every control on the screen is 48 dp or more. */
const press = (name: string | RegExp) => {
  expectTouchTargets();
  return fireEvent.press(screen.getByRole('button', { name }));
};
const choose = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));
const tick = (name: string) => fireEvent.press(screen.getByRole('checkbox', { name }));

/** NFR-16: the face a piece of text is shown in. */
const faceOf = (text: string) =>
  StyleSheet.flatten(screen.getByText(text).props.style as StyleProp<TextStyle>)?.fontFamily;

async function signedIn(
  as: StaffSession,
  data: Partial<SyncSnapshot> = {},
  /** SHF-15: the phone's printer and what it keeps of it and of the logo. */
  more: Pick<StationServices, 'printer'> & Pick<LocalSync, 'till' | 'logo'> = {},
) {
  const network = { up: true };
  const signIn = jest.fn(async (_credential: string, staffNumber: string, pin: string) => {
    if (!network.up) throw new NetworkError();
    const known = PINS[staffNumber];
    if (known?.pin !== pin) throw new ApiError(401, 'WRONG_PIN', 'wrong');
    return known.session;
  });
  const signOut = jest.fn(async () => undefined);
  // ADR 0011: an older day of Shift reports, read live; none of its shifts closed unless a test says so.
  const shiftDay = jest.fn<Promise<ShiftDay>, [token: string, stationId: string, day: string]>(
    async () => {
      if (!network.up) throw new NetworkError();
      return { ...wireDay(), shifts: [], card: { ...wireDay().card, terminals: [] } };
    },
  );
  // SHF-15: a closed shift's sales, read live; a test gives the pages.
  const shiftSales = jest.fn<Promise<ShiftSales>, [token: string, shiftId: string, offset: number]>(
    async () => {
      if (!network.up) throw new NetworkError();
      throw new ApiError(404, 'NOT_FOUND', 'No such shift.');
    },
  );
  const api = { signIn, signOut, shiftDay, shiftSales } as unknown as StationApi;
  const local = Object.assign(memoryLocalSync({ ...STATION_DATA, ...data }), {
    till: more.till,
    logo: more.logo,
  });
  const clock = { now: NOW };
  const sharePdf = jest.fn<Promise<void>, [html: string, title: string, fileName?: string]>(
    async () => undefined,
  );
  const vault = memoryStaffVault();
  await vault.setContact({ reachedAt: NOW, seenAt: NOW });
  await render(
    <StationApp
      api={api}
      store={memoryDeviceStore(DEVICE)}
      vault={vault}
      Scanner={() => null}
      local={local}
      sharePdf={sharePdf}
      printer={more.printer}
      now={() => clock.now}
    />,
  );
  await fireEvent.changeText(await screen.findByLabelText('Staff number'), as.staffNumber);
  await enterPin('PIN', PINS[as.staffNumber]!.pin);
  await press('Sign in');
  await screen.findByText(`Hello, ${firstName(as.name)}`);
  return { clock, local, network, sharePdf, shiftDay, shiftSales, signIn, signOut };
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
    expect(screen.getAllByText('Last reading: 1,000.0')).toHaveLength(2);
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

  it('SHF-01 does not open while a chosen nozzle has no opening meter', async () => {
    await signedIn(ATTENDANT);
    await press('Shifts');
    await press('Open a shift');
    await tick('Pump 1 A');
    expect(isDisabled('button', 'Open shift')).toBe(false);
    await fireEvent.changeText(screen.getByLabelText('Opening meter of Pump 1 A'), '');
    expect(isDisabled('button', 'Open shift')).toBe(true);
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
    await press('Sell');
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

  it('DEV-03 a sale is called saved only once the device has it, and not at all when that fails', async () => {
    const { local } = await signedIn(ATTENDANT, { shifts: [shift()] });
    let keep!: () => void;
    let fail!: (error: Error) => void;
    const disk = jest
      .spyOn(local, 'save')
      .mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
      .mockImplementationOnce(() => new Promise((resolve) => (keep = () => resolve(uuid(90)))));
    await press('Sell');
    await choose('Pump 1 A');
    await fireEvent.changeText(screen.getByLabelText('Amount in ₦'), '5000');
    await choose('Cash');

    await press('Save sale · ₦5,000.00');
    await act(async () => fail(new Error('The phone is full.')));
    expect(screen.getByText('The phone is full.')).toBeTruthy();
    expect(screen.queryByText(/^Saved: /)).toBeNull();
    expect(screen.getByLabelText('Amount in ₦').props.value).toBe('5000');

    await press('Save sale · ₦5,000.00');
    expect(disk).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/^Saved: /)).toBeNull();
    await act(async () => keep());
    expect(screen.getByText(/^Saved: Pump 1 A, 5\.263 litres, ₦5,000\.00, Cash\.$/)).toBeTruthy();
  });

  it('NFR-01 a sale with the network lost is saved like any other, and no error is shown', async () => {
    const { local, network } = await signedIn(ATTENDANT, { shifts: [shift()] });
    network.up = false;
    await press('Sell');
    await choose('Pump 1 A');
    await fireEvent.changeText(screen.getByLabelText('Amount in ₦'), '5000');
    await choose('Cash');
    await press('Save sale · ₦5,000.00');
    expect(screen.getByText(/^Saved: Pump 1 A, /)).toBeTruthy();
    expect(local.saved.map(({ table }) => table)).toEqual(['fuel_sales']);
    // The "Saved" line is the only notice.
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('NFR-16 the worked-out litres and naira on Sell are in IBM Plex Mono', async () => {
    await signedIn(ATTENDANT, { shifts: [shift()] });
    await press('Sell');
    await choose('Pump 1 A');
    await fireEvent.changeText(screen.getByLabelText('Amount in ₦'), '5000');
    expect(faceOf('= 5.263 litres')).toBe(FACES.figures600);
    await choose('Litres');
    await fireEvent.changeText(screen.getByLabelText('Amount in litres'), '10');
    expect(faceOf('= ₦9,500.00')).toBe(FACES.figures600);
  });

  it('SHF-03 SHF-04 by litres, with a reference that is never needed', async () => {
    const { local } = await signedIn(ATTENDANT, { shifts: [shift({ nozzleIds: [A.id] })] });
    await press('Sell');
    await choose('Litres');
    await fireEvent.changeText(screen.getByLabelText('Amount in litres'), '10.5');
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
    await press('Sell');
    expect(screen.getByRole('radio', { name: 'Pump 1 B' })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Pump 2 A' })).toBeNull();
    await press('Back');
    await press('Shifts');
    expect(screen.queryByText(/Grace/)).toBeNull();
  });

  it('SHF-02 SHF-07 no selling without an own shift, or in one that records totals', async () => {
    const { local } = await signedIn(ATTENDANT);
    expect(screen.queryByRole('button', { name: 'Sell' })).toBeNull();
    await act(async () => local.set({ shifts: [shift({ mode: 'totals' })] }));
    expect(screen.queryByRole('button', { name: 'Sell' })).toBeNull();
    await act(async () => local.set({ shifts: [shift()] }));
    expect(screen.getByRole('button', { name: 'Sell' })).toBeTruthy();
  });

  it('BR-SHF-11 Q4 an open shift keeps its mode when the station changes, on the phone and offline', async () => {
    const { local } = await signedIn(ATTENDANT, {
      recordingMode: 'per_transaction',
      shifts: [shift()],
    });
    expect(screen.getByRole('button', { name: 'Sell' })).toBeTruthy();
    // The owner switches the station to totals and the phone hears of it: the open shift still sells.
    await act(async () => local.set({ recordingMode: 'totals' }));
    expect(screen.getByRole('button', { name: 'Sell' })).toBeTruthy();
    // And a totals shift stays a totals shift when the station goes back.
    await act(async () =>
      local.set({ recordingMode: 'per_transaction', shifts: [shift({ mode: 'totals' })] }),
    );
    expect(screen.queryByRole('button', { name: 'Sell' })).toBeNull();
  });

  it('BR-SHF-11 Q4 the next shift opened after a change takes the new mode', async () => {
    const { local } = await signedIn(MANAGER, {
      recordingMode: 'per_transaction',
      shifts: [shift({ nozzleIds: [A.id] })],
    });
    await act(async () => local.set({ recordingMode: 'totals' }));
    await press('Shifts');
    await press('Open a shift');
    await tick('Pump 2 A');
    await choose('Grace Effiong');
    await press('Open shift');
    expect(local.saved.at(-1)).toMatchObject({ values: { attendant_id: GRACE, mode: 'totals' } });
  });

  it('SET-06 warns about an out-of-service pump and still records the sale', async () => {
    const { local } = await signedIn(ATTENDANT, {
      shifts: [shift()],
      nozzles: [{ ...A, outOfService: true }, B],
    });
    await press('Sell');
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
    await press('Sell');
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

  it('SHF-03 NFR-16 three numbered steps, and the saved line stays until the next sale begins', async () => {
    await signedIn(ATTENDANT, { shifts: [shift({ nozzleIds: [A.id] })] });
    await press('Sell');
    for (const step of ['1. Nozzle', '2. How much', '3. Paid by'])
      expect(screen.getByRole('header', { name: step })).toBeTruthy();
    // Naira or litres is a switch, Naira first.
    expect(screen.getByRole('radio', { name: 'Naira' }).props.accessibilityState.checked).toBe(
      true,
    );
    await fireEvent.changeText(screen.getByLabelText('Amount in ₦'), '950');
    await choose('Cash');
    await press('Save sale · ₦950.00');
    const saved = /^Saved: Pump 1 A, 1 litres, ₦950\.00, Cash\.$/;
    expect(screen.getByText(saved)).toBeTruthy();
    // Still there while the next customer walks up; gone at the first touch of the next sale.
    await choose('Litres');
    expect(screen.queryByText(saved)).toBeNull();
    expect(screen.getByLabelText('Amount in litres').props.value).toBe('');
  });
});

describe('SHF-06 voiding a sale on the device', () => {
  const open = async (as: StaffSession, agoMs: number) => {
    const app = await signedIn(as, { shifts: [shift({ sales: [sale(agoMs)] })] });
    await press('Shifts');
    expect(screen.getByText('1 sale · ₦4,750.00')).toBeTruthy();
    await press(/, Open, /);
    await press(/^See (all \d+ )?sales$/);
    await press(/ sale of ₦4,750\.00, /);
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

  it('SHF-06 Other needs a typed reason before the sale is voided (ADR 0007)', async () => {
    const { local } = await open(ATTENDANT, 60_000);
    await choose('Other');
    expect(isDisabled('button', 'Void sale')).toBe(true);
    await fireEvent.changeText(screen.getByLabelText('Reason (needed for Other)'), 'Test sale');
    await press('Void sale');
    expect(fuelSaleVoidUpload.parse(local.saved[0]!.values)).toMatchObject({
      reason: 'other',
      note: 'Test sale',
    });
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
    await choose('Wrong amount');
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
    await press(/ sale of ₦4,750\.00, /);
    await choose('Wrong amount');
    await approve();
    // Offline the PIN is checked on the device, a slice at a time.
    await waitFor(() => expect(local.saved).toHaveLength(2));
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
    await press(/, Open, /);
    await press(/^See (all \d+ )?sales$/);
    expect(screen.getByText('Voided: Wrong amount')).toBeTruthy();
    expect(screen.queryByRole('button', { name: / sale of ₦/ })).toBeNull();
  });

  const mixed = () => [
    sale(60_000, { id: uuid(41), method: 'card', amountKobo: 1_000_000n, reference: 'C-1' }),
    sale(120_000, { id: uuid(42), method: 'cash', amountKobo: 250_000n }),
    sale(7_100_000, { id: uuid(43), method: 'cash', voided: 'wrong_amount' }),
    sale(7_200_000, { id: uuid(44), method: 'transfer', amountKobo: 333_333n }),
  ];

  it('SHF-06 the switch picks a method; the count and sum leave out voided sales and match Home', async () => {
    await signedIn(MANAGER, { shifts: [shift({ sales: mixed() })] });
    const home = takings(shift({ sales: mixed() }));
    await press('Shifts');
    await press(/, Open, /);
    await press(/^See (all \d+ )?sales$/);
    // All: three sales that count, the voided one listed but not counted, as on Home to the kobo.
    expect(home).toEqual({ count: 3, amountKobo: 1_583_333n });
    expect(screen.getByText('3 sales')).toBeTruthy();
    expect(screen.getByText('₦15,833.33')).toBeTruthy();
    expect(screen.getByText('Voided: Wrong amount')).toBeTruthy();
    expect(screen.getByText('Reference: C-1')).toBeTruthy();
    // A screen reader hears the reference and the void, not only the sale.
    expect(screen.getByLabelText(/^Card sale of ₦10,000\.00, .*, Reference: C-1$/)).toBeTruthy();
    expect(screen.getByLabelText(/^Cash sale of .*, Voided: Wrong amount$/)).toBeTruthy();
    await choose('Cash');
    expect(screen.getByText('1 sale by cash')).toBeTruthy();
    expect(screen.getAllByText('₦2,500.00')).toHaveLength(2);
    expect(screen.queryByText('Reference: C-1')).toBeNull();
    // The voided cash sale is still listed under Cash.
    expect(screen.getByText('Voided: Wrong amount')).toBeTruthy();
    await choose('Transfer');
    expect(screen.getByText('1 sale by transfer')).toBeTruthy();
    expect(screen.getAllByText('₦3,333.33')).toHaveLength(2);
    await choose('All');
    expect(screen.getByText('3 sales')).toBeTruthy();
  });

  it('SHF-06 sales are grouped by the hour, newest first, each heading with its count', async () => {
    await signedIn(MANAGER, { shifts: [shift({ sales: mixed() })] });
    await press('Shifts');
    await press(/, Open, /);
    await press(/^See (all \d+ )?sales$/);
    const hours = screen
      .getAllByText(/^From /)
      .map((each) => (each.props.children as string).replace(/\s/g, ' '));
    expect(hours).toHaveLength(2);
    // In Lagos (UTC+1): the two sales of the last minutes, from 9:00, then two from two hours ago; a
    // voided sale is listed, so it is in its hour's count.
    expect(hours).toEqual(['From 9:00 am', 'From 8:00 am']);
    expect(screen.getAllByText('2 sales')).toHaveLength(2);
  });

  it('SHF-06 times read the same on the phone as in Node: Lagos time, 12-hour, am or pm', () => {
    expect(formatLagosTime(new Date('2026-12-19T04:30:00Z'))).toBe('5:30 am');
    expect(formatLagosTime(new Date('2026-12-19T11:05:00Z'))).toBe('12:05 pm');
    expect(formatLagosTime(new Date('2026-12-19T13:09:00Z'))).toBe('2:09 pm');
    expect(formatLagosTime(new Date('2026-12-19T23:15:00Z'))).toBe('12:15 am');
  });

  it('SHF-06 tapping the sale again, or Cancel, closes the void form', async () => {
    const { local } = await open(ATTENDANT, 60_000);
    expect(screen.getByText('Why void this sale?')).toBeTruthy();
    await press(/ sale of ₦4,750\.00, /);
    expect(screen.queryByText('Why void this sale?')).toBeNull();
    await press(/ sale of ₦4,750\.00, /);
    await choose('Wrong amount');
    await press('Cancel');
    expect(screen.queryByText('Why void this sale?')).toBeNull();
    expect(local.saved).toHaveLength(0);
  });

  it('NFR-01 SHF-06 a shift of 600 sales opens its full list without drawing every row at once', async () => {
    const many = Array.from({ length: 600 }, (_, n) =>
      sale(n * 30_000, { id: uuid(1000 + n), method: n % 3 === 0 ? 'card' : 'cash' }),
    );
    await signedIn(MANAGER, { shifts: [shift({ sales: many })] });
    await press('Shifts');
    const started = performance.now();
    await press(/, Open, /);
    await press(/^See (all \d+ )?sales$/);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(screen.getByText('600 sales')).toBeTruthy();
    expect(screen.getByText('₦2,850,000.00')).toBeTruthy();
    // A virtual list: the rows are drawn as they scroll in, not all 600 at once.
    const drawn = screen.getAllByRole('button', { name: / sale of ₦/ }).length;
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(600);
  });
});

describe('shift rows on the device', () => {
  const row = {
    id: 's',
    attendant_id: MUSA,
    mode: 'per_transaction',
    status: 'open',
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
        { shift_id: 's', nozzle_id: 'a', opening_meter: '1' },
        { shift_id: 's', nozzle_id: 'b', opening_meter: '2' },
        { shift_id: 'another', nozzle_id: 'c', opening_meter: '3' },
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

  it('SHF-15 names whoever worked the shift and their role, also a manager not on the attendant list', () => {
    const [manager] = shiftStates(
      [
        {
          ...row,
          attendant_id: 'tunde',
          attendant_name: 'Tunde Bakare',
          attendant_role: 'station_manager',
        },
      ],
      [],
      [],
      [],
      people,
    );
    const [notSynced] = shiftStates([row], [], [], [], people);
    const [stranger] = shiftStates([{ ...row, attendant_id: 'gone' }], [], [], [], people);
    expect(manager).toMatchObject({
      attendantName: 'Tunde Bakare',
      attendantRole: 'station_manager',
    });
    expect(notSynced).toMatchObject({
      attendantName: 'Musa Bello',
      attendantRole: 'pump_attendant',
    });
    expect(stranger).toMatchObject({ attendantName: null, attendantRole: null });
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

/** The first count of a shift: ₦95,000.00 sold, and the cash so many kobo off. */
const count = (varianceKobo: bigint, more: Partial<CountState> = {}): CountState => ({
  id: uuid(41),
  expectedSalesKobo: 9_500_000n,
  pettyCashKobo: 0n,
  cardKobo: 0n,
  transferKobo: 0n,
  expectedCashKobo: 9_500_000n,
  declaredCashKobo: 9_500_000n + varianceKobo,
  varianceKobo,
  band: 'manager',
  createdBy: MUSA,
  declaredAt: new Date(NOW - 300_000),
  decision: null,
  ...more,
});
const type = (label: string, text: string) =>
  fireEvent.changeText(screen.getByLabelText(label), text);

describe('SHF-09 closing a shift on the device', () => {
  const one = (more: Partial<ShiftState> = {}) =>
    shift({ nozzleIds: [A.id], openingMeters: { [A.id]: '1000.00' }, ...more });
  const closing = async (as: StaffSession, data: Partial<SyncSnapshot>) => {
    const app = await signedIn(as, data);
    await press('Shifts');
    await press(/, Open, /);
    await press('Close shift');
    return app;
  };

  it('NFR-16 the opening meter under each closing meter is in IBM Plex Mono', async () => {
    await closing(ATTENDANT, { shifts: [one()] });
    expect(faceOf('Opening meter: 1,000.0')).toBe(FACES.figures500);
  });

  it('SHF-09 SHF-10 shows expected, declared and the difference before saving, then signs the attendant out', async () => {
    // 100 litres at ₦950; ₦4,750 of it by card, and a voided transfer that does not count.
    const sales = [
      sale(60_000, { method: 'card' }),
      sale(60_000, { id: uuid(32), method: 'transfer', voided: 'wrong_amount' }),
    ];
    const { local, signOut } = await closing(ATTENDANT, { shifts: [one({ sales })] });
    expect(screen.queryByLabelText('Total card sales (₦)')).toBeNull();
    expect(isDisabled('button', 'Next: count the cash')).toBe(true);
    await type('Closing meter of Pump 1 A', '1100');
    await press('Next: count the cash');
    expect(isDisabled('button', 'Next: check the figures')).toBe(true);
    await type('Cash handed in (₦)', '89,750');
    await press('Next: check the figures');

    expect(screen.getByText('Pump 1 A · PMS (petrol)')).toBeTruthy();
    expect(screen.getByText('100.0 L at ₦950.00')).toBeTruthy();
    expect(screen.getAllByText('₦95,000.00').length).toBeGreaterThan(0);
    expect(screen.getByText('₦90,250.00')).toBeTruthy();
    expect(screen.getByText('Short by ₦500.00.')).toBeTruthy();
    expect(screen.getByText('The shift closes now.')).toBeTruthy();
    expect(local.saved).toHaveLength(0);
    await press('Close shift');

    expect(local.saved[0]).toMatchObject({ table: 'shift_closings', createdBy: MUSA });
    expect(shiftClosingUpload.parse(local.saved[0]!.values)).toEqual({
      shift_id: uuid(21),
      nozzles: [{ nozzle_id: A.id, closing_meter: '1100' }],
      declared_cash_kobo: 8_975_000n,
      cash_count: null,
      card_kobo: null,
      transfer_kobo: null,
      expected_cash_kobo: 9_025_000n,
    });
    // PLT-07: closing their own shift ends the session.
    expect(await screen.findByText('Your shift is closed. Short by ₦500.00.')).toBeTruthy();
    expect(screen.getByText('Who is signing in?')).toBeTruthy();
    expect(signOut).toHaveBeenCalledWith('token-0003');
  });

  it('NFR-01 a shift closes with the network lost, and no error is shown', async () => {
    const { local, network } = await closing(ATTENDANT, { shifts: [one()] });
    network.up = false;
    await type('Closing meter of Pump 1 A', '1100');
    await press('Next: count the cash');
    await type('Cash handed in (₦)', '95,000');
    await press('Next: check the figures');
    await press('Close shift');
    expect(await screen.findByText(/^Your shift is closed\./)).toBeTruthy();
    expect(local.saved.map(({ table }) => table)).toEqual(['shift_closings']);
    expect(screen.queryAllByRole('alert')).toEqual([]);
  });

  it('SHF-07 SHF-10 a totals shift takes card and transfer totals and cash by notes', async () => {
    const { local } = await closing(MANAGER, { shifts: [one({ mode: 'totals' })] });
    await type('Closing meter of Pump 1 A', '1100.00');
    await press('Next: count the cash');
    await choose('By notes');
    await type('₦1,000 notes', '60');
    await type('₦500 notes', '3');
    await type('Coins (₦)', '2.50');
    expect(screen.getByText('Counted')).toBeTruthy();
    expect(screen.getByText('₦61,502.50')).toBeTruthy();
    await type('Total card sales (₦)', '20000');
    expect(isDisabled('button', 'Next: check the figures')).toBe(true);
    await type('Total transfer sales (₦)', '10000');
    await press('Next: check the figures');
    expect(screen.getByText('Short by ₦3,497.50.')).toBeTruthy();
    expect(screen.getByText('The station manager must approve this difference.')).toBeTruthy();
    await press('Close shift');
    expect(shiftClosingUpload.parse(local.saved[0]!.values)).toMatchObject({
      declared_cash_kobo: 6_150_250n,
      cash_count: { notes: { '1000': 60, '500': 3 }, coins_kobo: 250n },
      card_kobo: 2_000_000n,
      transfer_kobo: 1_000_000n,
      expected_cash_kobo: 6_500_000n,
    });
    // A manager closing someone else's shift stays signed in.
    expect(screen.getByRole('header', { name: 'Shifts' })).toBeTruthy();
  });

  it('SHF-10 the count by notes takes one of every note, ₦1,000 down to ₦5', async () => {
    await closing(ATTENDANT, { shifts: [one()] });
    await type('Closing meter of Pump 1 A', '1100');
    await press('Next: count the cash');
    await choose('By notes');
    for (const note of ['1,000', '500', '200', '100', '50', '20', '10', '5'])
      await type(`₦${note} notes`, '1');
    expect(screen.getByText('₦1,885.00')).toBeTruthy();
  });

  it('POS-12 SHF-13 in totals the slip totals include the shop sales; only the fuel part is sent, and less is refused', async () => {
    const app = await signedIn(MANAGER, { shifts: [one({ mode: 'totals' })] });
    // The shift's forecourt till took ₦1,075 by card and ₦500 by transfer.
    const shop = { cashKobo: 0n, cardKobo: 107_500n, transferKobo: 50_000n };
    Object.assign(app.local, {
      till: {
        watch: (listener: (snapshot: { tills: [] }) => void) => {
          listener({ tills: [] });
          return () => undefined;
        },
        shopTakings: async () => shop,
      },
    });
    await press('Shifts');
    await press(/, Open, /);
    await press('Close shift');
    await type('Closing meter of Pump 1 A', '1100.00');
    await press('Next: count the cash');
    await type('Cash handed in (₦)', '60000');
    expect(await screen.findByText('Of which shop sales ₦1,075.00')).toBeTruthy();
    expect(screen.getByText('Of which shop sales ₦500.00')).toBeTruthy();
    await type('Total card sales (₦)', '1000');
    await type('Total transfer sales (₦)', '10000');
    expect(
      screen.getByText(
        'Type the whole slip total: it can’t be less than the shop sales of ₦1,075.00.',
      ),
    ).toBeTruthy();
    expect(isDisabled('button', 'Next: check the figures')).toBe(true);
    await type('Total card sales (₦)', '20000');
    await press('Next: check the figures');
    await press('Close shift');
    expect(shiftClosingUpload.parse(app.local.saved[0]!.values)).toMatchObject({
      card_kobo: 2_000_000n - 107_500n,
      transfer_kobo: 1_000_000n - 50_000n,
    });
  });

  it('SHF-09 lists the nozzles in the station order, however the shift stored them', async () => {
    await closing(ATTENDANT, {
      shifts: [
        shift({
          nozzleIds: [B.id, A.id],
          openingMeters: { [A.id]: '1000.00', [B.id]: '1000.00' },
        }),
      ],
    });
    const names = (found: { props: Record<string, unknown> }[]) =>
      found.map((each) => String(each.props.accessibilityLabel ?? each.props.children));
    expect(names(screen.getAllByLabelText(/^Closing meter of /))).toEqual([
      'Closing meter of Pump 1 A',
      'Closing meter of Pump 1 B',
    ]);
    await type('Closing meter of Pump 1 A', '1001');
    await type('Closing meter of Pump 1 B', '1002');
    await press('Next: count the cash');
    await type('Cash handed in (₦)', '0');
    await press('Next: check the figures');
    expect(names(screen.getAllByText(/^Pump 1 [AB] · /))).toEqual([
      'Pump 1 A · PMS (petrol)',
      'Pump 1 B · PMS (petrol)',
    ]);
    expect(names(screen.getAllByText(/ L at ₦/))).toEqual(['1.0 L at ₦950.00', '2.0 L at ₦950.00']);
  });

  it('SHF-09 rejects a closing meter below opening', async () => {
    const { local } = await closing(ATTENDANT, { shifts: [one()] });
    await type('Closing meter of Pump 1 A', '999.99');
    const below = 'The closing meter of Pump 1 A is below its opening meter.';
    expect(screen.getByText(below)).toBeTruthy();
    await press('Next: count the cash');
    expect(screen.getByRole('header', { name: 'Closing meters' })).toBeTruthy();
    expect(screen.queryByLabelText('Cash handed in (₦)')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close shift' })).toBeNull();
    expect(local.saved).toHaveLength(0);
  });

  it('BR-SHF-05 does not close over a price change without the reading from that moment', async () => {
    const { local } = await closing(ATTENDANT, { shifts: [one()], fuel: repriced(60_000) });
    // Closing asks for it first.
    expect(screen.getByText('Meters at the price change')).toBeTruthy();
    await press('Back');
    expect(screen.getByRole('header', { name: 'Shifts' })).toBeTruthy();
    await press(/, Open, /);
    await press('Close shift');
    await fireEvent.changeText(screen.getByLabelText(/^Meter of Pump 1 A at /), '1040');
    await press('Save readings');
    // Not on this device yet, so the closing still refuses, and leads back to the readings.
    await type('Closing meter of Pump 1 A', '1100');
    await press('Next: count the cash');
    expect(screen.getByText(/^The price of Pump 1 A changed at /)).toBeTruthy();
    expect(screen.queryByLabelText('Cash handed in (₦)')).toBeNull();
    expect(local.saved.map(({ table }) => table)).toEqual(['shift_price_readings']);
    await press('Enter the meter reading');
    expect(screen.getByText('Meters at the price change')).toBeTruthy();
  });

  it('SHF-10 a sale that arrives while the figures are read is shown before saving', async () => {
    const { local } = await closing(MANAGER, { shifts: [one()] });
    await type('Closing meter of Pump 1 A', '1100');
    await press('Next: count the cash');
    await type('Cash handed in (₦)', '95000');
    await press('Next: check the figures');
    expect(screen.getByText('No difference.')).toBeTruthy();
    await act(async () =>
      local.set({ shifts: [one({ sales: [sale(1_000, { method: 'card' })] })] }),
    );
    await press('Close shift');
    expect(local.saved).toHaveLength(0);
    expect(screen.getByText('Over by ₦4,750.00.')).toBeTruthy();
    await press('Close shift');
    expect(local.saved).toHaveLength(1);
  });

  it('BR-SHF-08 uses the limits of the business', async () => {
    await closing(ATTENDANT, {
      shifts: [one()],
      varianceLimits: { tier1Kobo: 100n, tier2Kobo: 200n },
    });
    await type('Closing meter of Pump 1 A', '1100');
    await press('Next: count the cash');
    await type('Cash handed in (₦)', '94990');
    await press('Next: check the figures');
    expect(screen.getByText('An owner must approve this difference.')).toBeTruthy();
  });

  it('NFR-16 closes in three steps, and Back goes one step back keeping what was typed', async () => {
    await closing(ATTENDANT, { shifts: [one()] });
    expect(screen.getByRole('header', { name: 'Closing meters' })).toBeTruthy();
    expect(screen.getByLabelText('Step 1 of 3')).toBeTruthy();
    await type('Closing meter of Pump 1 A', '1100');
    await press('Next: count the cash');
    expect(screen.getByRole('header', { name: 'Count the cash' })).toBeTruthy();
    expect(screen.getByLabelText('Step 2 of 3')).toBeTruthy();
    await type('Cash handed in (₦)', '95000');
    await press('Next: check the figures');
    expect(screen.getByRole('header', { name: 'Check the figures' })).toBeTruthy();
    expect(screen.getByLabelText('Step 3 of 3')).toBeTruthy();

    await press('Back');
    expect(screen.getByLabelText('Cash handed in (₦)').props.value).toBe('95000');
    await press('Back');
    expect(screen.getByLabelText('Closing meter of Pump 1 A').props.value).toBe('1100');
    // The first step's Back leads to the shift screen it was opened from.
    await press('Back');
    expect(screen.getByRole('button', { name: 'Close shift' })).toBeTruthy();
    expect(screen.queryByLabelText('Closing meter of Pump 1 A')).toBeNull();
  });

  it('NFR-16 Change the figures goes back to the meters with everything kept', async () => {
    await closing(ATTENDANT, { shifts: [one()] });
    await type('Closing meter of Pump 1 A', '1100');
    await press('Next: count the cash');
    await type('Cash handed in (₦)', '95000');
    await press('Next: check the figures');
    await press('Change the figures');
    expect(screen.getByLabelText('Closing meter of Pump 1 A').props.value).toBe('1100');
    await press('Next: count the cash');
    expect(screen.getByLabelText('Cash handed in (₦)').props.value).toBe('95000');
  });

  it('NFR-16 SHF-10 the count is one total or by notes, with a sum beside each note', async () => {
    await closing(ATTENDANT, { shifts: [one()] });
    await type('Closing meter of Pump 1 A', '1100');
    await press('Next: count the cash');
    const total = screen.getByRole('radio', { name: 'One total' });
    expect(total.props.accessibilityState).toMatchObject({ checked: true });
    await choose('By notes');
    expect(screen.queryByLabelText('Cash handed in (₦)')).toBeNull();
    await type('₦200 notes', '7');
    // The row's own sum, and the Counted total under the notes.
    expect(screen.getAllByText('₦1,400.00')).toHaveLength(2);
    expect(isDisabled('button', 'Next: check the figures')).toBe(false);
    await choose('One total');
    expect(screen.getByLabelText('Cash handed in (₦)')).toBeTruthy();
  });
});

describe('BR-SHF-05 the meters at a price change, on the device', () => {
  const one = (more: Partial<ShiftState> = {}) =>
    shift({ nozzleIds: [A.id], openingMeters: { [A.id]: '1000.00' }, ...more });
  const readingAt = (changedMsAgo: number, readMsAgo: number, meter: string): ReadingState => ({
    nozzleId: A.id,
    effectiveAt: new Date(NOW - changedMsAgo),
    readAt: new Date(NOW - readMsAgo),
    meter,
  });
  const METER = /^Meter of Pump 1 A at /;
  const typeMeter = (text: string) => fireEvent.changeText(screen.getByLabelText(METER), text);

  it('BR-SHF-05 asks for the meters as soon as the price changes, and sales go on at the new price', async () => {
    const { clock, local } = await signedIn(ATTENDANT, {
      shifts: [one()],
      fuel: repriced(-60_000),
    });
    await press('Sell');
    expect(screen.queryByText('The price has changed')).toBeNull();
    jest.useFakeTimers();
    try {
      // New prices arrive, so the wait starts again on the test's timers.
      await act(async () => local.set({ fuel: repriced(-60_000) }));
      clock.now += 60_000;
      await act(async () => jest.advanceTimersByTime(60_000));
    } finally {
      jest.useRealTimers();
    }
    expect(screen.getByText('The price has changed')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Amount in ₦'), '960');
    await choose('Cash');
    await press('Save sale · ₦960.00');
    expect(local.saved[0]).toMatchObject({
      table: 'fuel_sales',
      values: { unit_price_kobo: '96000', quantity_milli: '1000' },
    });
    await press('Enter meters: Pump 1 A');
    await press('Back');
    expect(screen.getByLabelText('Amount in ₦')).toBeTruthy();
  });

  it('BR-SHF-05 saves the reading in a form the server takes and stops asking', async () => {
    const { local } = await signedIn(ATTENDANT, { shifts: [one()], fuel: repriced(60_000) });
    await press('Enter meters: Pump 1 A');
    expect(screen.getByText(/^PMS \(petrol\) changed to ₦960\.00 at /)).toBeTruthy();
    expect(isDisabled('button', 'Save readings')).toBe(true);
    await typeMeter('999');
    expect(screen.getByText('This is below the reading before it, 1000.00.')).toBeTruthy();
    expect(isDisabled('button', 'Save readings')).toBe(true);
    await typeMeter('1040.50');
    expect(screen.queryByText(/kept as an estimate/)).toBeNull();
    await press('Save readings');
    expect(local.saved).toHaveLength(1);
    expect(local.saved[0]).toMatchObject({ table: 'shift_price_readings', createdBy: MUSA });
    expect(priceReadingUpload.parse(local.saved[0]!.values)).toEqual({
      shift_id: uuid(21),
      nozzle_id: A.id,
      effective_at: new Date(NOW - 60_000),
      meter: '1040.50',
    });
    expect(screen.getByText('Hello, Musa')).toBeTruthy();
    await act(async () =>
      local.set({ shifts: [one({ readings: [readingAt(60_000, 0, '1040.50')] })] }),
    );
    expect(screen.queryByText('The price has changed')).toBeNull();
  });

  it('BR-SHF-05 says when a reading is so late that it is an estimate, and puts a wrong one right', async () => {
    const { local } = await signedIn(MANAGER, {
      shifts: [one({ readings: [readingAt(1_920_000, 60_000, '1040.50')] })],
      fuel: repriced(1_920_000),
    });
    await press('Shifts');
    await press(/, Open, /);
    await press('Meters at the price change');
    expect(screen.getByLabelText(METER).props.value).toBe('1040.50');
    expect(screen.getByText(/kept as an estimate/)).toBeTruthy();
    expect(isDisabled('button', 'Save readings')).toBe(true);
    await typeMeter('1041');
    await press('Save readings');
    expect(local.saved[0]).toMatchObject({ createdBy: TUNDE, values: { meter: '1041' } });
    // Saving leads back to the shift screen it was opened from.
    expect(screen.getByRole('header', { name: 'Musa Bello' })).toBeTruthy();
  });

  it('BR-SHF-05 an attendant is asked only about their own shift', async () => {
    const other = one({ attendantId: GRACE, attendantName: 'Grace Effiong' });
    await signedIn(ATTENDANT, { shifts: [other], fuel: repriced(60_000) });
    expect(screen.queryByText('The price has changed')).toBeNull();
  });

  it('SHF-09 SHF-08 closes with each price on its own line, pump tests left out and a late reading named', async () => {
    // Made after the meter was read, so it is part of what the second price sold.
    const test = pumpTest({ at: new Date(NOW - 30_000), returnedMilli: 10_000n });
    const { local } = await signedIn(ATTENDANT, {
      shifts: [
        one({
          readings: [readingAt(1_920_000, 60_000, '1040.00')],
          tests: [test, pumpTest({ id: uuid(52), takenBack: true })],
        }),
      ],
      fuel: repriced(1_920_000),
    });
    await press('Shifts');
    await press(/, Open, /);
    await press('Close shift');
    await type('Closing meter of Pump 1 A', '1100');
    await press('Next: count the cash');
    await type('Cash handed in (₦)', '86000');
    await press('Next: check the figures');
    // 40 litres at ₦950, then 60 at ₦960 of which 10 went back to the tank.
    expect(screen.getByText('Pump 1 A · PMS (petrol)')).toBeTruthy();
    expect(screen.getAllByText('₦86,000.00').length).toBeGreaterThan(0);
    expect(screen.getByText('40.0 L at ₦950.00: ₦38,000.00')).toBeTruthy();
    expect(screen.getByText('50.0 L at ₦960.00: ₦48,000.00')).toBeTruthy();
    expect(screen.getByText('Pump tests, not sold: 10.0 L')).toBeTruthy();
    expect(screen.getByText(/entered more than 30 minutes late/)).toBeTruthy();
    expect(screen.getByText('No difference.')).toBeTruthy();
    await press('Close shift');
    expect(local.saved[0]).toMatchObject({ table: 'shift_closings' });
  });

  it('SET-05 SHF-09 a replaced meter may close below its opening', async () => {
    const reset = {
      nozzleId: A.id,
      at: new Date(NOW - 600_000),
      oldFinal: '1060.00',
      newStart: '0.00',
    };
    await signedIn(ATTENDANT, { shifts: [one({ resets: [reset] })] });
    await press('Shifts');
    await press(/, Open, /);
    await press('Close shift');
    await type('Closing meter of Pump 1 A', '40');
    await press('Next: count the cash');
    await type('Cash handed in (₦)', '95000');
    await press('Next: check the figures');
    expect(screen.getByText('100.0 L at ₦950.00')).toBeTruthy();
  });

  it('SHF-08 does not close when tests put back more than the meter moved', async () => {
    await signedIn(ATTENDANT, { shifts: [one({ tests: [pumpTest()] })] });
    await press('Shifts');
    await press(/, Open, /);
    await press('Close shift');
    await type('Closing meter of Pump 1 A', '1005');
    await press('Next: count the cash');
    expect(screen.getByText(/^Pump tests put back more from Pump 1 A /)).toBeTruthy();
  });

  it('SHF-12 whoever approves sees a late reading and what was tested', async () => {
    await signedIn(MANAGER, {
      shifts: [
        one({
          status: 'pending_approval',
          counts: [count(-500_000n)],
          readings: [readingAt(3_000_000, 0, '1040.00')],
          tests: [pumpTest()],
        }),
      ],
    });
    await press('Shifts');
    await press(/, (Waiting for|Sent back)/);
    expect(screen.getByText('Pump tests, not sold: 20.0 L')).toBeTruthy();
    expect(screen.getByText(/entered more than 30 minutes late/)).toBeTruthy();
  });
});

describe('SHF-08 pump tests on the device', () => {
  const TESTER = { shifts: [shift()] };

  it('SHF-08 records a test with its witness, by staff number, in a form the server takes (ADR 0007)', async () => {
    const { local } = await signedIn(MANAGER, TESTER);
    await press('Pump tests');
    expect(screen.queryByRole('radio', { name: 'Pump 2 A' })).toBeNull();
    await choose('Pump 1 B');
    await type('Litres pumped', '20');
    await type('Litres returned to the tank', '20.5');
    await type('Witness’s staff number', ' 0003 ');
    expect(screen.getByText('More cannot go back than was pumped.')).toBeTruthy();
    expect(isDisabled('button', 'Save pump test')).toBe(true);
    await type('Litres returned to the tank', '19.5');
    await press('Save pump test');
    expect(local.saved[0]).toMatchObject({ table: 'pump_tests', createdBy: TUNDE });
    expect(pumpTestUpload.parse(local.saved[0]!.values)).toEqual({
      reverses_id: null,
      shift_id: uuid(21),
      nozzle_id: B.id,
      dispensed_milli: 20_000n,
      returned_milli: 19_500n,
      witness_staff_number: '0003',
    });
    // The server sets the witness's name; the device may not write it (sync/writable.ts).
    expect(local.saved[0]!.values).not.toHaveProperty('witness');
    expect(screen.getByText('Saved: Pump 1 B, 20 litres pumped.')).toBeTruthy();
    expect(screen.getByLabelText('Witness’s staff number').props.value).toBe('');
  });

  it('SHF-08 takes a wrong test back with a reason and keeps it listed', async () => {
    const { local } = await signedIn(MANAGER, { shifts: [shift({ tests: [pumpTest()] })] });
    await press('Pump tests');
    expect(screen.getByText(/^20 litres pumped, 20 returned · /)).toBeTruthy();
    await press('Take back: Pump 1 A, 20 litres');
    expect(isDisabled('button', 'Take back this test')).toBe(true);
    await type('Why take this test back?', 'Wrong nozzle');
    await press('Take back this test');
    expect(pumpTestUpload.parse(local.saved[0]!.values)).toEqual({
      reverses_id: uuid(51),
      reason: 'Wrong nozzle',
    });
    await act(async () =>
      local.set({ shifts: [shift({ tests: [pumpTest({ takenBack: true })] })] }),
    );
    expect(screen.getByText('Taken back')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Take back/ })).toBeNull();
  });

  it('SHF-08 is not offered without the permission, and needs an open shift', async () => {
    await signedIn(ATTENDANT, TESTER);
    expect(screen.queryByRole('button', { name: 'Pump tests' })).toBeNull();
  });

  it('SHF-08 says that a test needs an open shift', async () => {
    await signedIn(MANAGER);
    await press('Pump tests');
    expect(screen.getByText(/^A pump test belongs to an open shift/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save pump test' })).toBeNull();
  });
});

describe('SHF-12 deciding a variance on the device', () => {
  const waiting = async (
    as: StaffSession,
    counts: CountState[],
    more: Partial<ShiftState> = {},
    data: Partial<SyncSnapshot> = {},
  ) => {
    const app = await signedIn(as, {
      shifts: [shift({ status: 'pending_approval', counts, ...more })],
      ...data,
    });
    await press('Shifts');
    await press(/, (Waiting for|Sent back)/);
    return app;
  };

  it('SHF-12 a manager approves with a comment', async () => {
    const { local } = await waiting(MANAGER, [count(-500_000n)]);
    expect(
      screen.getByText('Check the figures, then approve it or send it back for a recount.'),
    ).toBeTruthy();
    expect(screen.getByLabelText('Short by ₦5,000.00.')).toBeTruthy();
    expect(screen.getByText('Write a comment below the figures to decide.')).toBeTruthy();
    expect(isDisabled('button', 'Approve')).toBe(true);
    await type('Comment', ' Agreed with Musa ');
    await press('Approve');
    expect(local.saved[0]).toMatchObject({ table: 'shift_decisions', createdBy: TUNDE });
    expect(shiftDecisionUpload.parse(local.saved[0]!.values)).toEqual({
      declaration_id: uuid(41),
      decision: 'approve',
      comment: 'Agreed with Musa',
    });
  });

  it('SHF-12 the list says when a shift was sent back', async () => {
    const rejected = count(-500_000n, {
      decision: { approved: false, comment: 'Count again', byName: null },
    });
    await waiting(MANAGER, [rejected]);
    expect(screen.getByText('Sent back: the cash must be counted again.')).toBeTruthy();
    expect(screen.getByLabelText('Short by ₦5,000.00.')).toBeTruthy();
    await press('Back');
    expect(screen.getByRole('button', { name: /^Musa Bello, Sent back, / })).toBeTruthy();
  });

  it('SHF-12 after a rejection the cash is counted again and the first count stays', async () => {
    const rejected = count(-500_000n, {
      decision: { approved: false, comment: 'Count again', byName: null },
    });
    const { local } = await waiting(MANAGER, [rejected]);
    expect(screen.getByText('Sent back: Count again')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    await press('Count the cash again');
    expect(screen.queryByLabelText('Closing meter of Pump 1 A')).toBeNull();
    // NFR-16: two steps, the cash first, with why it came back.
    expect(screen.getByLabelText('Step 1 of 2')).toBeTruthy();
    expect(screen.getByText('Sent back: Count again')).toBeTruthy();
    await type('Cash handed in (₦)', '95000');
    await press('Next: check the figures');
    expect(screen.getByLabelText('Step 2 of 2')).toBeTruthy();
    await press('Save the new count');
    expect(local.saved[0]).toMatchObject({ table: 'shift_declarations', createdBy: TUNDE });
    expect(shiftRecountUpload.parse(local.saved[0]!.values)).toMatchObject({
      declared_cash_kobo: 9_500_000n,
      expected_cash_kobo: 9_500_000n,
    });
  });

  /** POS-12: the forecourt till's takings as this phone knows them now. */
  const shopOf = (
    local: object,
    shop: { cashKobo: bigint; cardKobo: bigint; transferKobo: bigint },
  ) =>
    Object.assign(local, {
      till: {
        watch: (listener: (snapshot: { tills: [] }) => void) => {
          listener({ tills: [] });
          return () => undefined;
        },
        shopTakings: async () => shop,
      },
    });

  it('POS-12 SHF-12 a recount adds the shop cash the phone knows now, also a sale that came after the first count', async () => {
    // The first count had no shop sales; a ₦5,000 cash sale made before it reached the phone later.
    const rejected = count(-500_000n, {
      decision: { approved: false, comment: 'Count again', byName: null },
    });
    const { local } = await waiting(MANAGER, [rejected]);
    shopOf(local, { cashKobo: 500_000n, cardKobo: 0n, transferKobo: 0n });
    await press('Count the cash again');
    await type('Cash handed in (₦)', '100000');
    await press('Next: check the figures');
    expect(await screen.findByText('No difference.')).toBeTruthy();
    await press('Save the new count');
    expect(shiftRecountUpload.parse(local.saved[0]!.values)).toMatchObject({
      declared_cash_kobo: 10_000_000n,
      expected_cash_kobo: 10_000_000n,
    });
  });

  it('POS-12 SHF-12 when the server still works out another figure, the attendant is told the server’s', async () => {
    const rejected = count(-500_000n, {
      decision: { approved: false, comment: 'Count again', byName: null },
    });
    const { local } = await waiting(ATTENDANT, [rejected], {}, { connected: true });
    // Another phone's shop sale of ₦2,000 reached the server only: it is ₦2,000 short there.
    local.nextSync = async () => {
      const mine = local.saved[0]!;
      local.set({
        shifts: [
          shift({
            status: 'pending_approval',
            counts: [
              rejected,
              count(-200_000n, { id: mine.id, expectedCashKobo: 9_700_000n, band: 'automatic' }),
            ],
          }),
        ],
      });
      return 'synced';
    };
    await press('Count the cash again');
    await type('Cash handed in (₦)', '95000');
    await press('Next: check the figures');
    expect(await screen.findByText('No difference.')).toBeTruthy();
    await press('Save the new count');
    expect(await screen.findByText('Your shift is closed. Short by ₦2,000.00.')).toBeTruthy();
  });

  it('BR-SHF-08 ROLE-03 leaves large differences to an owner, and nobody decides their own', async () => {
    const large = count(-1_000_001n, { band: 'owner' });
    await waiting(MANAGER, [large]);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByText(/so an owner must decide it\.$/)).toBeTruthy();
    const state = shift({ status: 'pending_approval', counts: [large] });
    expect(varianceStep(state, OWNER.userId, true)).toBe('decide');
    const own = { ...state, attendantId: TUNDE, counts: [count(-200_000n)] };
    expect(varianceStep(own, TUNDE, false)).toBe('someone_else');
    const entered = { ...state, counts: [count(-200_000n, { createdBy: TUNDE })] };
    expect(varianceStep(entered, TUNDE, false)).toBe('someone_else');
    const byOwner = { ...state, counts: [count(-200_000n, { createdBy: OWNER.userId })] };
    expect(varianceStep(byOwner, OWNER.userId, true)).toBe('someone_else');
  });

  it('SHF-S4 ROLE-03 whoever counted the cash is told it waits for someone else', async () => {
    await waiting(MANAGER, [count(-500_000n, { createdBy: TUNDE })]);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByText('Waiting for another manager or the owner to approve.')).toBeTruthy();
  });

  it('SHF-11 an attendant sees that their shift waits and cannot decide, sell or close', async () => {
    await signedIn(ATTENDANT, {
      shifts: [shift({ status: 'pending_approval', counts: [count(-500_000n)] })],
    });
    expect(screen.queryByRole('button', { name: 'Sell' })).toBeNull();
    await press('Shifts');
    await press(/^Musa Bello, Waiting for a manager, /);
    expect(screen.getByText('Closed and waiting for approval.')).toBeTruthy();
    expect(screen.getByLabelText('Short by ₦5,000.00.')).toBeTruthy();
    expect(screen.getByText('Waiting for another manager or the owner to approve.')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /^(Approve|Close shift|Count the cash again)/ }),
    ).toBeNull();
  });
});

describe('closing rows on the device', () => {
  const row = {
    id: 's',
    attendant_id: MUSA,
    mode: 'per_transaction',
    status: 'open',
    opened_at: '2026-12-19T08:00:00.000Z',
    nozzles: JSON.stringify([{ nozzle_id: 'a', opening_meter: '1000.00' }]),
  };
  const counted = (id: string, attempt: number | null, band: string) => ({
    id,
    shift_id: 's',
    attempt,
    card_kobo: null,
    transfer_kobo: null,
    expected_sales_kobo: '9500000',
    expected_cash_kobo: '9500000',
    declared_cash_kobo: '9000000',
    variance_kobo: '-500000',
    band,
    created_by: MUSA,
    declared_at: '2026-12-19T09:00:00.000Z',
  });
  const closed = (id: string, band: string) => ({
    ...counted(id, 1, band),
    nozzles: JSON.stringify([{ nozzle_id: 'a', closing_meter: '1100.00' }]),
  });
  const states = (more: Partial<Parameters<typeof shiftStates>[5]>) =>
    shiftStates([row], [], [], [], [], { closings: [], counts: [], decisions: [], ...more });

  it('SHF-11 a closing made offline closes the shift here, or leaves it waiting', () => {
    expect(states({})[0]).toMatchObject({ status: 'open', openingMeters: { a: '1000.00' } });
    expect(states({ closings: [closed('z', 'automatic')] })).toEqual([]);
    expect(states({ closings: [closed('z', 'manager')] })[0]).toMatchObject({
      status: 'pending_approval',
      counts: [{ id: 'z', varianceKobo: -500_000n, decision: null }],
    });
  });

  it('SHF-12 keeps the counts in order while some are not numbered yet', () => {
    const rejected = { declaration_id: 'z', decision: 'reject', comment: 'Again' };
    const recounted = states({
      closings: [closed('z', 'manager')],
      counts: [counted('b', null, 'manager'), counted('a', null, 'manager')],
      decisions: [rejected],
    });
    expect(recounted[0]!.counts.map((each) => each.id)).toEqual(['z', 'b', 'a']);
    const approved = { declaration_id: 'a', decision: 'approve', comment: 'Fine' };
    expect(
      states({
        closings: [closed('z', 'manager')],
        counts: [counted('a', null, 'manager')],
        decisions: [rejected, approved],
      }),
    ).toEqual([]);
  });

  it('BR-SHF-03 SHF-06 Other needs a typed reason before the shift opens (ADR 0007)', async () => {
    const { local } = await signedIn(ATTENDANT);
    await press('Shifts');
    await press('Open a shift');
    await tick('Pump 1 A');
    await fireEvent.changeText(screen.getByLabelText('Opening meter of Pump 1 A'), '1012.5');
    await choose('Other');
    expect(isDisabled('button', 'Open shift')).toBe(true);
    await fireEvent.changeText(screen.getByLabelText('Reason (needed for Other)'), '  ');
    expect(isDisabled('button', 'Open shift')).toBe(true);
    await fireEvent.changeText(
      screen.getByLabelText('Reason (needed for Other)'),
      'Meter replaced',
    );
    await press('Open shift');
    expect(shiftOpening.parse(local.saved[0]!.values).nozzles[0]).toMatchObject({
      reason: 'other',
      note: 'Meter replaced',
    });
  });

  it('BR-SHF-03 the next shift opens from the closing meter typed here', () => {
    const [state] = nozzleStates(
      [
        {
          id: 'a',
          name: 'A',
          pump_id: 'p',
          pump_name: 'Pump 1',
          product_id: 'pms',
          product_name: 'PMS',
          unit: 'litre',
          meter_reading: '1000.00',
        },
      ],
      [],
      [closed('z', 'automatic')],
    );
    expect(state!.meterReading).toBe('1100.00');
  });

  it('BR-SHF-05 SHF-08 SET-05 puts readings, tests and replaced meters with their shift', () => {
    const reading = (read_at: string, meter: string, shift_id = 's') => ({
      shift_id,
      nozzle_id: 'a',
      effective_at: '2026-12-19T08:10:00.000Z',
      read_at,
      meter,
    });
    const tested = (id: string, reverses_id: string | null) => ({
      id,
      shift_id: reverses_id ? null : 's',
      nozzle_id: reverses_id ? null : 'a',
      dispensed_milli: reverses_id ? null : '20000',
      returned_milli: reverses_id ? null : '15000',
      witness: reverses_id ? null : 'Grace',
      reverses_id,
      tested_at: '2026-12-19T08:30:00.000Z',
    });
    const reset = (nozzle_id: string, created_at: string) => ({
      nozzle_id,
      old_final: '1060.00',
      new_start: '0.00',
      created_at,
    });
    const meters = {
      readings: [
        reading('2026-12-19T08:50:00.000Z', '1040.00'),
        reading('2026-12-19T08:12:00.000Z', '1400.00'),
        reading('2026-12-19T08:12:00.000Z', '1.00', 'other'),
      ],
      tests: [tested('t1', null), tested('t2', null), tested('t3', 't1')],
      resets: [
        reset('a', '2026-12-19T08:20:00.000Z'),
        reset('a', '2026-12-18T08:20:00.000Z'),
        reset('b', '2026-12-19T08:20:00.000Z'),
      ],
    };
    const none = { closings: [], counts: [], decisions: [] };
    const [state] = shiftStates([row], [], [], [], [], none, meters);
    expect(state!.readings.map(({ meter }) => meter)).toEqual(['1400.00', '1040.00']);
    expect(hasLateReading(state!)).toBe(true);
    expect(state!.tests.map(({ id, takenBack }) => [id, takenBack])).toEqual([
      ['t1', true],
      ['t2', false],
    ]);
    expect(testedMilli(state!)).toBe(15_000n);
    expect(state!.resets).toEqual([
      {
        nozzleId: 'a',
        at: new Date('2026-12-19T08:20:00.000Z'),
        oldFinal: '1060.00',
        newStart: '0.00',
      },
    ]);
  });
});

/** Musa's closed shift on Pump 1 A: 100 litres, ₦20,000 of it by card, ₦500 short. */
const report = (more: Partial<ReportState> = {}): ReportState => ({
  shiftId: uuid(21),
  attendantName: 'Musa Bello',
  attendantRole: 'pump_attendant',
  status: 'closed',
  version: 1,
  tradingDay: '2026-12-19',
  openedAt: new Date(NOW - 3_600_000),
  closedAt: new Date(NOW - 300_000),
  latePriceReading: false,
  nozzles: [
    {
      nozzleId: A.id,
      label: A.label,
      productName: A.productName,
      unit: 'litre',
      openingMeter: '1000.00',
      closingMeter: '1120.00',
      testedMilli: 20_000n,
      soldMilli: 100_000n,
      valueKobo: 9_500_000n,
      prices: [
        { priceKobo: 95_000n, soldMilli: 100_000n, valueKobo: 9_500_000n, estimated: false },
      ],
    },
  ],
  counts: [
    count(-50_000n, {
      cardKobo: 2_000_000n,
      expectedCashKobo: 7_500_000n,
      declaredCashKobo: 7_450_000n,
      band: 'automatic',
    }),
  ],
  ...more,
});
const terminal = (
  label: string,
  totalKobo: bigint,
  more: Partial<TerminalState> = {},
): TerminalState => ({
  shiftId: null,
  tradingDay: '2026-12-19',
  label,
  totalKobo,
  enteredAt: new Date(NOW),
  ...more,
});

describe('SHF-13 card terminals on the device', () => {
  it('SHF-13 a manager enters a terminal for the day, in a form the server takes', async () => {
    const { local } = await signedIn(MANAGER, { reports: [report()] });
    await press('Shift reports');
    expect(screen.getByText('No terminal total entered.')).toBeTruthy();
    // S083: where a total belongs.
    expect(screen.getByText(t('reports.wholeStation'))).toBeTruthy();
    // Station redesign: the form opens from the station card's button.
    await press('Enter a terminal total');
    expect(isDisabled('button', 'Save terminal total')).toBe(true);
    await type('Terminal, such as POS 1', ' POS 1 ');
    await type('End-of-day total (₦)', '20,000.505');
    expect(screen.getByText(t('card.amount'))).toBeTruthy();
    await type('End-of-day total (₦)', '20,000.50');
    await press('Save terminal total');

    expect(local.saved[0]).toMatchObject({ table: 'terminal_totals', createdBy: TUNDE });
    expect(terminalTotalUpload.parse(local.saved[0]!.values)).toEqual({
      shift_id: null,
      trading_day: '2026-12-19',
      label: 'POS 1',
      total_kobo: 2_000_050n,
      reason: null,
    });
  });

  it('SHF-13 a total entered again needs a reason, and the report shows it as corrected (PRD-GAPS 10)', async () => {
    const { local } = await signedIn(MANAGER, {
      reports: [report()],
      terminals: [
        terminal('POS 1', 900_000n, { enteredAt: new Date(NOW - 120_000), byName: 'Tunde Ade' }),
        terminal('pos 1', 950_000n, {
          enteredAt: new Date(NOW - 60_000),
          byName: 'Tunde Ade',
          reason: 'Second slip',
          late: true,
        }),
      ],
    });
    await press('Shift reports');
    expect(
      screen.getByText(
        /^Corrected .*Tunde Ade: ₦9,000\.00 before, ₦9,500\.00 after\. Reason: Second slip It arrived after/,
      ),
    ).toBeTruthy();
    await press('Enter a terminal total');
    await type('Terminal, such as POS 1', 'Pos 1');
    await type('End-of-day total (₦)', '9,500');
    // The same total changes nothing, so it needs no reason.
    expect(isDisabled('button', 'Save terminal total')).toBe(false);
    expect(screen.queryByLabelText('Why the total changes')).toBeNull();
    await type('End-of-day total (₦)', '9,600');
    expect(isDisabled('button', 'Save terminal total')).toBe(true);
    await type('Why the total changes', ' Counted again ');
    await press('Save terminal total');
    expect(terminalTotalUpload.parse(local.saved[0]!.values)).toMatchObject({
      total_kobo: 960_000n,
      reason: 'Counted again',
    });
  });

  it('SHF-13 after the trading day a manager cannot replace a total on the phone, an owner can (PRD-GAPS 10)', async () => {
    const yesterday = { tradingDay: '2026-12-18' };
    const data = {
      reports: [report(yesterday)],
      terminals: [terminal('POS 1', 900_000n, yesterday)],
    };
    const tryIt = async () => {
      await press('Shift reports');
      await choose('Yesterday');
      await press('Enter a terminal total');
      await type('Terminal, such as POS 1', 'POS 1');
      await type('End-of-day total (₦)', '9,600');
    };
    await signedIn(MANAGER, data);
    await tryIt();
    expect(screen.getByText(t('card.ownerOnly'))).toBeTruthy();
    expect(screen.queryByLabelText('Why the total changes')).toBeNull();
    expect(isDisabled('button', 'Save terminal total')).toBe(true);
    // Another terminal's first total is still taken.
    await type('Terminal, such as POS 1', 'POS 2');
    expect(isDisabled('button', 'Save terminal total')).toBe(false);
    await screen.unmount();
    await signedIn(OWNER, data);
    await tryIt();
    await type('Why the total changes', 'Misread');
    expect(isDisabled('button', 'Save terminal total')).toBe(false);
  });

  it('SHF-13 a terminal of one shift is entered in its report, on the trading day of that shift', async () => {
    const { local } = await signedIn(MANAGER, {
      reports: [report({ tradingDay: '2026-12-18' })],
    });
    await press('Shift reports');
    expect(screen.getByText('No shift of this day has closed.')).toBeTruthy();
    await choose('Yesterday');
    await press(/^Musa Bello, Pump attendant, Closed/);
    await press('Enter a terminal total');
    await type('Terminal, such as POS 1', 'POS 2');
    await type('End-of-day total (₦)', '0');
    await press('Save terminal total');
    expect(terminalTotalUpload.parse(local.saved[0]!.values)).toEqual({
      shift_id: uuid(21),
      trading_day: '2026-12-18',
      label: 'POS 2',
      total_kobo: 0n,
      reason: null,
    });
  });

  it('BR-SHF-09 shows the card difference apart from the cash, and alerts above ₦500', async () => {
    const data = { reports: [report()] };
    await signedIn(MANAGER, { ...data, terminals: [terminal('POS 1', 1_949_999n)] });
    await press('Shift reports');
    expect(screen.getByText('The terminals took ₦500.01 less than the card sales.')).toBeTruthy();
    expect(screen.getByText(t('card.alert'))).toBeTruthy();
    expect(screen.getByText(/Short by ₦500\.00\./)).toBeTruthy();
  });

  it('BR-SHF-09 NFR-16 a shift card with a card alert says so in red, and the station card keeps to the day’s totals', async () => {
    await signedIn(MANAGER, {
      reports: [report()],
      terminals: [terminal('POS 1', 1_949_999n, { shiftId: uuid(21) })],
    });
    await press('Shift reports');
    const [onCard] = screen.getAllByText('The terminals took ₦500.01 less than the card sales.');
    expect(StyleSheet.flatten(onCard!.props.style)).toMatchObject({ color: color['status-over'] });
    // A total of one shift is not the station's (ADR 0007). P1.4 walk (CTO, 28 Dec 2026): when each
    // shift entered its own, the station card says so rather than "no total" or "₦0.00".
    expect(screen.getByText('Card totals were entered in the shifts.')).toBeTruthy();
    expect(screen.queryByText('No terminal total entered.')).toBeNull();
    expect(screen.queryByText(/Card sales recorded/)).toBeNull();
  });

  it('BR-SHF-09 the day total counts a shift that also entered that terminal, and each report says which totals it used (ADR 0007)', () => {
    const entries = [
      terminal('POS 1', 2_100_000n),
      terminal('pos 1', 2_000_000n, { shiftId: uuid(21) }),
    ];
    expect(dayCard('2026-12-19', [report()], entries)).toMatchObject({
      cardSalesKobo: 2_000_000n,
      differenceKobo: 100_000n,
      basis: 'day',
    });
    const own = shiftCard(report(), entries);
    expect(own).toMatchObject({ differenceKobo: 0n, basis: 'shift' });
    expect(basisText(own)).toBe('From this shift’s own terminal totals.');
    const covered = shiftCard(report(), [entries[0]!]);
    expect(covered).toMatchObject({ differenceKobo: null, basis: 'day' });
    expect(basisText(covered)).toBe('Checked in the day’s terminal totals, with the other shifts.');
  });

  it('BR-SHF-09 ₦500 exactly raises no alert, and a corrected total replaces the first', () => {
    const entries = [
      terminal('POS 1', 1n, { enteredAt: new Date(NOW - 1000) }),
      terminal('pos 1', 2_050_000n),
      terminal('POS 1', 9n, { tradingDay: '2026-12-18' }),
    ];
    expect(dayCard('2026-12-19', [report()], entries)).toMatchObject({
      differenceKobo: 50_000n,
      alert: false,
      terminals: [{ totalKobo: 2_050_000n }],
    });
    expect(shiftCard(report(), entries).differenceKobo).toBeNull();
  });
});

/** ADR 0011: GET /shifts/reports for an older day, as the server sends it (strings for big numbers). */
const wireDay = (): ShiftDay => {
  const card = {
    terminals: [{ label: 'POS 1', totalKobo: '1990000' }],
    cardSalesKobo: '2000000',
    differenceKobo: '-10000',
    alert: false,
    basis: 'shift' as const,
  };
  return {
    openShifts: 0,
    card: { ...card, basis: 'day' },
    mayEnter: true,
    mayReopen: false,
    mayCorrect: false,
    shifts: [
      {
        shiftId: uuid(41),
        attendantName: 'Ade Kola',
        attendantRole: 'pump_attendant',
        mode: 'per_transaction',
        status: 'closed',
        version: 1,
        latePriceReading: false,
        openedAt: '2026-12-14T05:00:00.000Z',
        closedAt: '2026-12-14T13:00:00.000Z',
        nozzles: [
          {
            nozzleId: A.id,
            label: A.label,
            productName: A.productName,
            unit: 'litre',
            openingMeter: '2000.00',
            closingMeter: '2085.51',
            testedMilli: '0',
            soldMilli: '85510',
            valueKobo: '8123450',
            prices: [
              { priceKobo: '95000', soldMilli: '85510', valueKobo: '8123450', estimated: false },
            ],
          },
        ],
        declarations: [
          {
            id: uuid(42),
            expectedSalesKobo: '8123450',
            cardKobo: '2000000',
            transferKobo: '0',
            expectedCashKobo: '6123450',
            declaredCashKobo: '6100000',
            varianceKobo: '-23450',
            declaredAt: '2026-12-14T13:00:00.000Z',
            declaredByName: 'Ade Kola',
            decision: {
              decision: 'approve',
              comment: 'Counted twice',
              decidedAt: '2026-12-14T13:30:00.000Z',
              decidedByName: 'Tunde Bakare',
            },
          },
        ],
        reopened: null,
        card,
        priceCorrected: [],
        earlier: [],
      },
    ],
  };
};

describe('SHF-15 older days of Shift reports on the device (ADR 0011)', () => {
  const pick = async (day: string) => {
    await choose('Pick a day');
    await press(day);
  };

  it('SHF-15 Pick a day opens a calendar: Monday first, no day after today, today outlined, Back closes it', async () => {
    await signedIn(MANAGER);
    await press('Shift reports');
    expect(screen.getByRole('header', { name: 'Saturday 19 December' })).toBeTruthy();
    await choose('Pick a day');
    expect(screen.getByRole('header', { name: 'December 2026' })).toBeTruthy();
    expect(
      screen.getAllByText(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/).map((each) => each.props.children),
    ).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(isDisabled('button', 'Sunday 20 December')).toBe(true);
    expect(isDisabled('button', 'Saturday 19 December')).toBe(false);
    expect(
      StyleSheet.flatten(screen.getByRole('button', { name: 'Saturday 19 December' }).props.style),
    ).toMatchObject({ borderWidth: 2 });
    // No month after this one.
    expect(screen.queryByRole('button', { name: t('reports.monthAfter') })).toBeNull();
    await press(t('reports.monthBefore'));
    expect(screen.getByRole('header', { name: 'November 2026' })).toBeTruthy();
    await press(t('reports.monthAfter'));
    // The phone's Back key closes the calendar and stays on the day.
    await act(async () => {
      screen.getByTestId('day-picker').props.onRequestClose();
    });
    expect(screen.queryByRole('header', { name: 'December 2026' })).toBeNull();
    expect(screen.getByRole('header', { name: 'Saturday 19 December' })).toBeTruthy();
  });

  it('SHF-15 BR-SHF-09 an older day is read from the server with the person’s own sign-in, for reading, its figures as the server sent them', async () => {
    const { shiftDay, sharePdf } = await signedIn(MANAGER);
    shiftDay.mockResolvedValueOnce(wireDay());
    await press('Shift reports');
    await pick('Monday 14 December');
    await screen.findByText('Ade Kola, Pump attendant');
    expect(shiftDay).toHaveBeenCalledWith(MANAGER.token, STATION, '2026-12-14');
    expect(screen.getByRole('radio', { name: '14 Dec' }).props.accessibilityState.checked).toBe(
      true,
    );
    expect(screen.getByRole('header', { name: 'Monday 14 December' })).toBeTruthy();
    expect(screen.getByText('1 shift, not open.')).toBeTruthy();
    expect(screen.getByLabelText('Short by ₦234.50.')).toBeTruthy();
    // The station card lists each terminal and where the difference comes from; nothing to enter.
    expect(screen.getByText('Terminal total, POS 1')).toBeTruthy();
    expect(
      screen.getAllByText('The terminals took ₦100.00 less than the card sales.').length,
    ).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Enter a terminal total' })).toBeNull();

    await press(/^Ade Kola, Pump attendant, Closed, /);
    expect(screen.getByRole('header', { name: 'Shift report' })).toBeTruthy();
    for (const text of ['2,000.0 to 2,085.51', '₦61,234.50', '₦61,000.00'])
      expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText(/Counted twice/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enter a terminal total' })).toBeNull();
    await press('Share as PDF');
    expect(sharePdf.mock.calls[0]![0]).toContain('Ade Kola');
    // P1.4 walk: the file has a name people can read, not the UUID it was printed under.
    expect(sharePdf.mock.calls[0]![2]).toMatch(/^Shift report .+ 2026-12-14 Ade Kola\.pdf$/);

    // Back to the day, from memory: the server is not asked again.
    await press('Back');
    expect(screen.getByRole('header', { name: 'Monday 14 December' })).toBeTruthy();
    expect(screen.getByText('Ade Kola, Pump attendant')).toBeTruthy();
    expect(shiftDay).toHaveBeenCalledTimes(1);
  });

  it('SHF-15 airplane mode: an older day says it needs the internet; today and yesterday still open', async () => {
    const { network, local } = await signedIn(MANAGER, { reports: [report()] });
    network.up = false;
    await press('Shift reports');
    await pick('Monday 14 December');
    expect(await screen.findByText('This day needs the internet')).toBeTruthy();
    expect(
      screen.getByText(
        'Today and yesterday are kept on this phone. Older days open when it is online.',
      ),
    ).toBeTruthy();
    await choose('Today');
    expect(
      screen.getByRole('button', { name: /^Musa Bello, Pump attendant, Closed, / }),
    ).toBeTruthy();
    expect(local.saved).toHaveLength(0);
  });

  it('SHF-15 offline, an older day the phone still holds shows the phone’s copy, for reading', async () => {
    const { network } = await signedIn(MANAGER, {
      reports: [report({ tradingDay: '2026-12-14' })],
      terminals: [terminal('POS 1', 2_000_000n, { tradingDay: '2026-12-14' })],
    });
    network.up = false;
    await press('Shift reports');
    await pick('Monday 14 December');
    expect(
      await screen.findByText('No internet: this is the copy of this day kept on this phone.'),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /^Musa Bello, Pump attendant, Closed, / }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Enter a terminal total' })).toBeNull();
  });

  it('SHF-15 a server error says so, and Try again reads the day again', async () => {
    const { shiftDay } = await signedIn(MANAGER);
    shiftDay
      .mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'Something went wrong'))
      .mockResolvedValueOnce(wireDay());
    await press('Shift reports');
    await pick('Monday 14 December');
    expect(await screen.findByText('The day could not be read from the server.')).toBeTruthy();
    await press('Try again');
    expect(await screen.findByText('Ade Kola, Pump attendant')).toBeTruthy();
    expect(shiftDay).toHaveBeenCalledTimes(2);
  });

  it('SHF-15 a day with no closed shift says so', async () => {
    await signedIn(MANAGER);
    await press('Shift reports');
    await pick('Monday 14 December');
    expect(await screen.findByText('No shift of this day has closed.')).toBeTruthy();
  });

  it('SHF-15 PLT-07 a read day is forgotten when the app locks', async () => {
    const { shiftDay } = await signedIn(MANAGER);
    shiftDay.mockResolvedValue(wireDay());
    await press('Shift reports');
    await pick('Monday 14 December');
    await screen.findByText('Ade Kola, Pump attendant');
    await press('Home');
    await press('Lock now');
    await enterPin('PIN', '2468');
    await press('Unlock');
    await screen.findByText('Hello, Tunde');
    await press('Shift reports');
    await pick('Monday 14 December');
    await screen.findByText('Ade Kola, Pump attendant');
    expect(shiftDay).toHaveBeenCalledTimes(2);
  });
});

describe('SHF-15 the shift report on the device', () => {
  const open = async (more: Partial<ReportState> = {}) => {
    const app = await signedIn(MANAGER, {
      reports: [report(more)],
      terminals: [terminal('POS 1', 2_000_000n, { shiftId: uuid(21) })],
    });
    await press('Shift reports');
    // Station redesign: the shift's card opens its report.
    await press(/, Pump 1 A, /);
    return app;
  };

  it('SHF-15 shows meters, tests, litres, price, value, payments, cash, card and approvals', async () => {
    await open();
    for (const text of ['1,000.0 to 1,120.0', '20.0 L', '100.0 L', 'at ₦950.00'])
      expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText('Pump tests, not sold')).toBeTruthy();
    for (const heading of ['Meters', 'Money', 'Counts and approvals'])
      expect(screen.getByRole('header', { name: heading })).toBeTruthy();
    expect(screen.getByText('₦75,000.00')).toBeTruthy();
    expect(screen.getByText('₦74,500.00')).toBeTruthy();
    expect(screen.getByText('No card difference.')).toBeTruthy();
    expect(screen.getByText(/Within the limit, no approval needed\./)).toBeTruthy();
    // BR-SHF-13
    expect(screen.getByText('Attendant shortage, uncharged.')).toBeTruthy();
  });

  it('SHF-15 NFR-16 the report shows its difference once, with its mark, and the PDF writes litres, meters and times as the screen does', async () => {
    const { sharePdf } = await open();
    expect(screen.getAllByLabelText('Short by ₦500.00.')).toHaveLength(1);
    await press('Share as PDF');
    const [html] = sharePdf.mock.calls[0]!;
    for (const text of [
      '1,000.0 to 1,120.0',
      '100.0 L',
      'at ₦950.00',
      'Pump tests, not sold',
      '20.0 L',
    ])
      expect(html).toContain(text);
    expect(html).toMatch(/Count 1, 19 Dec, \d{1,2}:\d\d (am|pm): /);
    expect(html).not.toMatch(/\d\d:\d\d(?! [ap]m)/);
  });

  it('POS-12 SHF-15 the report and its PDF give the shop sales in cash, by card and by transfer on their own lines', async () => {
    // ₦1,075 of shop cash is expected on top of the fuel's ₦75,000; the shop also took ₦2,000 by card.
    const { sharePdf } = await open({
      counts: [
        count(-50_000n, {
          cardKobo: 2_000_000n,
          expectedCashKobo: 7_607_500n,
          declaredCashKobo: 7_557_500n,
        }),
      ],
      shop: { cashKobo: 107_500n, cardKobo: 200_000n, transferKobo: 0n },
    });
    expect(screen.getByText('Shop sales in cash')).toBeTruthy();
    expect(screen.getByText('Shop sales by card')).toBeTruthy();
    expect(screen.queryByText('Shop sales by transfer')).toBeNull();
    await press('Share as PDF');
    const [html] = sharePdf.mock.calls[0]!;
    expect(html).toMatch(/Shop sales in cash.*₦1,075\.00/s);
    expect(html).toMatch(/Shop sales by card.*₦2,000\.00/s);
    expect(html).not.toContain('Shop sales by transfer');
  });

  it('SHF-15 shares the report as a PDF in which names cannot become markup', async () => {
    const decision = { approved: true, comment: '<b>ok</b>', byName: 'Ade & Sons' };
    const { sharePdf } = await open({
      attendantName: '<script>x</script>',
      counts: [count(-500_000n, { decision })],
    });
    await press('Share as PDF');
    const [html, title] = sharePdf.mock.calls[0]!;
    expect(title).toBe('Shift report');
    expect(html).toContain('<div class="business">Ade Petroleum</div>');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).toContain('Approved by Ade &amp; Sons: &lt;b&gt;ok&lt;/b&gt;');
    expect(html).not.toMatch(/<script|<b>/);
  });

  it('NFR-16 SHF-15 the PDF is headed by the business and station, with Dip Ledger only as "Powered by"', async () => {
    const { sharePdf } = await open();
    await press('Share as PDF');
    const html = sharePdf.mock.calls[0]![0];
    const header = html.slice(html.indexOf('<div class="print-header">'), html.indexOf('<h1>'));
    expect(header).toContain('<div class="business">Ade Petroleum</div>');
    expect(header).toContain('<div>Ikeja · Trading day 2026-12-19</div>');
    expect(header).toContain('<div class="powered-by"><svg');
    expect(header).toMatch(/<\/svg>Powered by Dip Ledger<\/div>/);
    // The header comes first, and the business is not named again under the title.
    expect(html.indexOf('print-header')).toBeLessThan(html.indexOf('<h1>Shift report</h1>'));
    expect(html.split('Ade Petroleum')).toHaveLength(2);
  });

  it('NFR-16 SHF-15 the PDF takes its colours and faces from the tokens, embedded for use offline', async () => {
    const { sharePdf } = await open();
    await press('Share as PDF');
    const html = sharePdf.mock.calls[0]![0];
    const faces = [...html.matchAll(/@font-face\{font-family:"([^"]+)";font-weight:(\d+)/g)].map(
      ([, family, weight]) => `${family} ${weight}`,
    );
    expect(faces).toEqual([
      `${font.display.family} 700`,
      `${font.body.family} 400`,
      `${font.figures.family} 500`,
    ]);
    expect(html).toContain(`--dl-ink:${color.ink}`);
    expect(html).toContain(`--dl-line:${color.line}`);
    expect(html).toMatch(/td\{[^}]*font-family:var\(--dl-font-figures\);font-weight:500/);
    // Nothing is fetched: the faces are in the page.
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
  });

  it('SHF-15 shows the name and role of whoever worked the shift, on screen and in the PDF', async () => {
    const { sharePdf } = await open({
      attendantName: 'Tunde Bakare',
      attendantRole: 'station_manager',
    });
    expect(screen.getByText(/^Tunde Bakare, Station manager · /)).toBeTruthy();
    await press('Share as PDF');
    expect(sharePdf.mock.calls[0]![0]).toContain('Tunde Bakare, Station manager · ');
  });

  it('SHF-15 prints on the phone’s printer with no network; a printer that is off leaves the report here, to try again', async () => {
    const print = jest.fn<Promise<void>, [address: string, bytes: Uint8Array]>(
      async () => undefined,
    );
    const printer = { print } as unknown as ReceiptPrinter;
    const till = memoryTillStore({
      printer: { address: 'AA:BB', name: 'MTP-II', paper: 58, logo: null },
    });
    const { network } = await signedIn(MANAGER, { reports: [report()] }, { printer, till });
    network.up = false;
    await press('Shift reports');
    await press(/, Pump 1 A, /);
    print.mockRejectedValueOnce(new Error('not connected'));
    await press('Print');
    expect(await screen.findByText(t('report.notPrinted'))).toBeTruthy();
    expect(screen.getByText('1,000.0 to 1,120.0')).toBeTruthy();
    await press('Try again');
    expect(await screen.findByText(t('report.printed'))).toBeTruthy();
    expect(screen.queryByText(t('report.notPrinted'))).toBeNull();
    const [address, bytes] = print.mock.calls[1]!;
    expect(address).toBe('AA:BB');
    expect(String.fromCharCode(...bytes)).toMatch(/Musa Bello/);
  });

  it('SHF-15 with no printer chosen, Print opens the choice of a printer, and Back returns to the report', async () => {
    const print = jest.fn(async () => undefined);
    const printer = {
      print,
      paired: async () => [{ name: 'MTP-II', address: 'AA:BB' }],
    } as unknown as ReceiptPrinter;
    await signedIn(MANAGER, { reports: [report()] }, { printer, till: memoryTillStore() });
    await press('Shift reports');
    await press(/, Pump 1 A, /);
    await press('Print');
    await press('Find paired printers');
    await choose('MTP-II');
    await press('Use this printer');
    await act(async () => void pressBack());
    await press('Print');
    expect(await screen.findByText(t('report.printed'))).toBeTruthy();
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('NFR-25 SHF-15 the PDF carries the logo kept on the phone, and goes without it when there is none', async () => {
    const logo = {
      address: jest.fn(async () => 'data:image/png;base64,iVBORw0KGgo='),
      refresh: async () => undefined,
    };
    const { sharePdf } = await signedIn(MANAGER, { reports: [report()] }, { logo });
    await press('Shift reports');
    await press(/, Pump 1 A, /);
    await press('Share as PDF');
    const header = (html: string) =>
      html.slice(html.indexOf('<div class="print-header">'), html.indexOf('<h1>'));
    expect(header(sharePdf.mock.calls[0]![0])).toContain(
      '<img class="logo" alt="" src="data:image/png;base64,iVBORw0KGgo=">',
    );
    logo.address.mockRejectedValueOnce(new Error('no file'));
    await press('Share as PDF');
    expect(header(sharePdf.mock.calls[1]![0])).not.toContain('<img');
  });

  it('SHF-15 says so when the PDF cannot be made', async () => {
    const { sharePdf } = await open();
    sharePdf.mockRejectedValueOnce(new Error('no app'));
    await press('Share as PDF');
    expect(screen.getByText(t('report.notShared'))).toBeTruthy();
  });

  it('SHF-15 an attendant has no shift reports', async () => {
    await signedIn(ATTENDANT, { shifts: [shift()], reports: [report()] });
    await press('Shifts');
    expect(screen.queryByRole('button', { name: 'Shift reports' })).toBeNull();
    expect(screen.queryByRole('radio', { name: /^Closed / })).toBeNull();
  });

  it('SHF-15 the figures worked out here and those of the server make the same report', () => {
    const declared_at = '2026-12-19T09:00:00.000Z';
    const row = {
      id: 's',
      attendant_id: MUSA,
      mode: 'per_transaction',
      opened_at: '2026-12-19T08:00:00.000Z',
      trading_day: '2026-12-19',
      nozzles: JSON.stringify([{ nozzle_id: A.id, opening_meter: '1000.00' }]),
    };
    const counted = {
      id: 'z',
      shift_id: 's',
      attempt: 1,
      card_kobo: '0',
      transfer_kobo: '0',
      expected_sales_kobo: '9500000',
      expected_cash_kobo: '9500000',
      declared_cash_kobo: '9500000',
      variance_kobo: '0',
      band: 'automatic',
      created_by: MUSA,
      declared_at,
    };
    const local = {
      ...counted,
      nozzles: JSON.stringify([{ nozzle_id: A.id, closing_meter: '1100.00' }]),
    };
    const segment: SegmentRow = {
      closing_id: 'z',
      nozzle_id: A.id,
      segment: 1,
      opening_meter: '1000.00',
      price_kobo: '95000',
      end_meter: '1100.00',
      returned_milli: '0',
      sold_milli: '100000',
      value_kobo: '9500000',
      estimated: 0,
    };
    const station = {
      id: STATION,
      nozzles: [A],
      prices: STATION_DATA.fuel![0]!.prices,
      tradingDayStart: '06:00',
    };
    const states = (status: string, closings: ClosingRow[], counts: CountRow[]) =>
      knownShifts([{ ...row, status }], [], [], [], STATION_DATA.attendants!, {
        closings,
        counts,
        decisions: [],
      });
    const offline = states('open', [local], []);
    const answered = states('closed', [], [counted]);
    // BR-SHF-12: closed either way, so nothing can be sold on it or closed again.
    expect(offline[0]!.status).toBe('closed');
    expect(answered[0]!.status).toBe('closed');
    const here = reportStates(offline, { closings: [local], synced: [], segments: [] }, station);
    const server = reportStates(
      answered,
      {
        closings: [],
        synced: [
          { id: 'z', shift_id: 's', version: 1, closed_at: declared_at, late_price_reading: 0 },
        ],
        segments: [segment],
      },
      station,
    );
    expect(here).toHaveLength(1);
    expect(here).toEqual(server);

    // SHF-17: an owner reopens it, and then corrects its meters.
    const being = states('reopened', [], [{ ...counted, version: 1 }]);
    expect(being[0]!.status).toBe('reopened');
    expect(workingShifts(being)).toEqual([]);
    const v1 = {
      id: 'z',
      shift_id: 's',
      version: 1,
      closed_at: declared_at,
      late_price_reading: 0,
    };
    const second = { ...counted, id: 'y', version: 2, variance_kobo: '-1', band: 'manager' };
    const corrected = states('pending_approval', [], [{ ...counted, version: 1 }, second]);
    expect(corrected[0]!.status).toBe('pending_approval');
    expect(corrected[0]!.counts.map(({ id }) => id)).toEqual(['y']);
    const recounted = { ...counted, id: 'x', attempt: null, version: null };
    const pending = states('pending_approval', [], [{ ...counted, version: 1 }, second, recounted]);
    expect(pending[0]!.counts.map(({ id }) => id)).toEqual(['y', 'x']);
    const [after] = reportStates(
      corrected,
      {
        closings: [],
        synced: [v1, { ...v1, id: 'y', version: 2 }],
        segments: [segment, { ...segment, closing_id: 'y', opening_meter: '1010.00' }],
      },
      station,
    );
    expect(after).toMatchObject({ version: 2, nozzles: [{ openingMeter: '1010.00' }] });
  });

  it('SHF-17 says when a report is being corrected, and when it was', async () => {
    await open({ status: 'reopened' });
    expect(screen.getByText(t('report.reopened'))).toBeTruthy();
    expect(screen.queryByText('Attendant shortage, uncharged.')).toBeNull();
  });

  it('SHF-17 says which version of a corrected report this is, also in the PDF', async () => {
    const { sharePdf } = await open({ version: 2 });
    const text = 'Corrected in the back office. This is version 2.';
    expect(screen.getByText(text)).toBeTruthy();
    await press('Share as PDF');
    expect(sharePdf.mock.calls[0]![0]).toContain(text);
  });

  it('SHF-13 reads the synced terminal totals', () => {
    const [state] = terminalStates([
      {
        shift_id: null,
        trading_day: '2026-12-19',
        label: 'POS 1',
        total_kobo: '2000000',
        entered_at: '2026-12-19T09:00:00.000Z',
      },
    ]);
    expect(state).toEqual(
      terminal('POS 1', 2_000_000n, { byName: null, reason: null, late: false }),
    );
  });
});

describe('PLT-05 the session ending during an open shift', () => {
  it('PLT-05 locks when the session ends mid-shift, keeps the unsent sale, and the next PIN carries on', async () => {
    // Ends before the 60 idle minutes, so it is the session end that locks.
    const kept = PINS['0003']!;
    PINS['0003'] = {
      pin: kept.pin,
      session: { ...ATTENDANT, expiresAt: new Date(NOW + 30 * 60_000).toISOString() },
    };
    jest.useFakeTimers();
    try {
      const { clock, local, signIn, signOut } = await signedIn(ATTENDANT, { shifts: [shift()] });
      await press('Sell');
      await choose('Pump 1 A');
      await fireEvent.changeText(screen.getByLabelText('Amount in ₦'), '5000');
      await choose('Cash');
      await press('Save sale · ₦5,000.00');
      expect(local.saved).toHaveLength(1);

      clock.now = NOW + 30 * 60_000 - 1;
      await act(async () => jest.advanceTimersByTime(30 * 60_000 - 1));
      expect(screen.queryByText('Locked')).toBeNull();
      clock.now += 1;
      await act(async () => jest.advanceTimersByTime(1));
      expect(screen.getByText('Locked')).toBeTruthy();
      // Nothing is lost or blocked: the sale still waits to upload, and sync still runs as Musa.
      expect(local.saved).toHaveLength(1);
      expect(local.connectedAs).toBe(MUSA);
      expect(signOut).not.toHaveBeenCalled();

      PINS['0003'] = kept;
      await enterPin('PIN', kept.pin);
      await press('Unlock');
      await screen.findByText('Hello, Musa');
      expect(signIn).toHaveBeenCalledTimes(2);
      expect(local.saved).toHaveLength(1);
      expect(local.connectedAs).toBe(MUSA);
    } finally {
      PINS['0003'] = kept;
      jest.useRealTimers();
    }
  });
});

describe('NFR-16 the bottom bar in the app', () => {
  const bar = () =>
    screen.queryAllByTestId(/^bar-/).map((item) => String(item.props.testID).slice('bar-'.length));

  it('NFR-16 a manager has Home, Shifts, Reports and Alerts, and Back from Shifts goes Home', async () => {
    await signedIn(MANAGER);
    expect(bar()).toEqual(['home', 'shifts', 'reports', 'alerts']);
    await press('Shifts');
    expect(screen.getByRole('header', { name: 'Shifts' })).toBeTruthy();
    // A top-level screen has no Back arrow: the bar's Home, or the phone's Back key, goes Home.
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    expect(await act(async () => pressBack())).toBe(true);
    expect(screen.getByText('Hello, Tunde')).toBeTruthy();
    await press('Shift reports');
    await press('Home');
    expect(screen.getByText('Hello, Tunde')).toBeTruthy();
  });

  it('NFR-16 SHF-02 an attendant gets Sell on the bar only with a selling shift; inner screens have none', async () => {
    await signedIn(ATTENDANT);
    expect(bar()).toEqual(['home', 'shifts', 'alerts']);
    await press('Open a shift');
    // Open a shift is an inner screen: no bar, a Back arrow.
    expect(bar()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy();
  });

  it('NFR-16 SHF-02 with their shift open the attendant has Sell, and Record a sale opens it without the bar', async () => {
    await signedIn(ATTENDANT, {
      shifts: [shift({ nozzleIds: [A.id], openingMeters: { [A.id]: '1000.00' } })],
    });
    expect(bar()).toEqual(['home', 'sell', 'shifts', 'alerts']);
    await press('Record a sale');
    expect(bar()).toEqual([]);
  });

  it('NFR-16 the bar steps aside while the keyboard is up', async () => {
    type Listener = () => void;
    const listeners = new Map<string, Listener>();
    const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      listener: Listener,
    ) => {
      listeners.set(event, listener);
      return { remove: () => listeners.delete(event) };
    }) as never);
    try {
      await signedIn(MANAGER);
      expect(bar()).not.toEqual([]);
      await act(async () => listeners.get('keyboardDidShow')?.());
      expect(bar()).toEqual([]);
      await act(async () => listeners.get('keyboardDidHide')?.());
      expect(bar()).toEqual(['home', 'shifts', 'reports', 'alerts']);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('NFR-16 Shifts and the shift screen', () => {
  const waitingShift = (more: Partial<CountState> = {}) =>
    shift({
      status: 'pending_approval',
      nozzleIds: [B.id],
      openingMeters: { [B.id]: '1000.00' },
      counts: [count(-500_000n, more)],
    });
  const graceShift = shift({
    id: uuid(22),
    attendantId: GRACE,
    attendantName: 'Grace Okafor',
    nozzleIds: [A.id],
    openingMeters: { [A.id]: '1000.00' },
  });

  it('SHF-11 NFR-16 a manager sees Waiting first with counts of each state, and a card opens its shift', async () => {
    await signedIn(MANAGER, {
      shifts: [waitingShift(), graceShift],
      reports: [report({ shiftId: uuid(23), attendantName: 'Ade Kola' })],
    });
    await press('Shifts');
    expect(screen.getByRole('radio', { name: 'Waiting 1' }).props.accessibilityState.checked).toBe(
      true,
    );
    expect(screen.getByRole('radio', { name: 'Open 1' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Closed 1' })).toBeTruthy();
    // SHF-S1, S030: Open a shift stays in the footer, also with shifts open.
    expect(screen.getByRole('button', { name: 'Open a shift' })).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: 'Musa Bello, Waiting for you, Pump 1 B, 9:00 am to 9:55 am, ₦90,000.00',
      }),
    ).toBeTruthy();
    expect(screen.getByLabelText('Short by ₦5,000.00.')).toBeTruthy();

    await choose('Open 1');
    expect(screen.queryByRole('button', { name: /^Musa Bello, / })).toBeNull();
    await press('Grace Okafor, Open, Pump 1 A, 9:00 am to now, 0 sales · ₦0.00');
    expect(screen.getByRole('header', { name: 'Grace Okafor' })).toBeTruthy();
    expect(screen.getByText('Pump 1 A, 9:00 am to now')).toBeTruthy();
    expect(
      screen.getByText('Meters are read and cash is counted when the shift closes.'),
    ).toBeTruthy();
    await press('Back');

    await choose('Closed 1');
    await press('Ade Kola, Pump attendant, Closed, Pump 1 A, 9:00 am to 9:55 am');
    expect(screen.getByRole('header', { name: 'Shift report' })).toBeTruthy();
    await press('Back');
    expect(screen.getByRole('header', { name: 'Shifts' })).toBeTruthy();
  });

  it('SHF-01 NFR-16 with no shift waiting, Shifts opens on Open', async () => {
    await signedIn(MANAGER, { shifts: [graceShift] });
    await press('Shifts');
    expect(screen.getByRole('radio', { name: 'Open 1' }).props.accessibilityState.checked).toBe(
      true,
    );
    await choose('Waiting 0');
    expect(screen.getByText('No shift is waiting for a decision.')).toBeTruthy();
    await choose('Closed 0');
    expect(screen.getByText('No shift has closed today.')).toBeTruthy();
  });

  it('SHF-02 SHF-06 an attendant sees their own shifts with no switch; the shift holds its sales, meters and Close shift', async () => {
    await signedIn(ATTENDANT, {
      shifts: [
        shift({
          sales: [
            sale(60_000),
            sale(120_000, { id: uuid(32), method: 'card', amountKobo: 1_000_000n }),
          ],
        }),
      ],
    });
    await press('Shifts');
    expect(screen.queryByRole('radiogroup')).toBeNull();
    await press(/^Musa Bello, Open, Pump 1 A, Pump 1 B, 9:00 am to now, 2 sales · ₦14,750\.00$/);
    expect(screen.getByRole('header', { name: 'Musa Bello' })).toBeTruthy();
    expect(screen.getByText('2 sales so far')).toBeTruthy();
    expect(screen.getByText('₦14,750.00')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Last sales' })).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Meters' })).toBeTruthy();
    expect(screen.getAllByText('Opening meter')).toHaveLength(2);
    await press('See all 2 sales');
    expect(screen.getByRole('header', { name: 'Sales' })).toBeTruthy();
    await press('Back');
    expect(screen.getByRole('header', { name: 'Musa Bello' })).toBeTruthy();
    await press('Close shift');
    expect(screen.getByRole('header', { name: 'Closing meters' })).toBeTruthy();
    await press('Back');
    expect(screen.getByRole('header', { name: 'Musa Bello' })).toBeTruthy();
    await press('Back');
    expect(screen.getByRole('header', { name: 'Shifts' })).toBeTruthy();
  });

  it('SHF-06 BR-NUM-01 the shift counts no voided sale, and shows its meters as read', async () => {
    await signedIn(ATTENDANT, {
      shifts: [
        shift({
          openingMeters: { [A.id]: '18422.00', [B.id]: '1000.55' },
          sales: [
            sale(60_000),
            sale(90_000, { id: uuid(33), voided: 'wrong_amount' }),
            sale(120_000, { id: uuid(32), method: 'card', amountKobo: 1_000_000n }),
          ],
        }),
      ],
    });
    await press('Shifts');
    await press(/, Open, /);
    expect(screen.getByText('2 sales so far')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'See all 2 sales' })).toBeTruthy();
    expect(screen.getByText('18,422.0')).toBeTruthy();
    expect(screen.getByText('1,000.55')).toBeTruthy();
  });

  it('SHF-02 SHF-07 a shift closed by totals says so in place of its sales', async () => {
    await signedIn(MANAGER, { shifts: [shift({ mode: 'totals' })] });
    await press('Shifts');
    await press(/^Musa Bello, Open, .*, Totals are entered when this shift closes\.$/);
    expect(screen.getByText('Totals are entered when this shift closes.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^See / })).toBeNull();
  });

  it('NOT-01 NFR-16 a shift opened from Home goes back Home, also after its sales', async () => {
    await signedIn(MANAGER, { shifts: [graceShift] });
    await press('Grace Okafor');
    expect(screen.getByRole('header', { name: 'Grace Okafor' })).toBeTruthy();
    await press('See sales');
    await press('Back');
    expect(screen.getByRole('header', { name: 'Grace Okafor' })).toBeTruthy();
    await press('Back');
    expect(screen.getByText('Hello, Tunde')).toBeTruthy();
  });

  it('SHF-12 Approve and Send back sit together and wait for a comment of at most 300 characters', async () => {
    await signedIn(MANAGER, { shifts: [waitingShift()] });
    await press('Shifts');
    await press(/^Musa Bello, Waiting for you, /);
    expect(screen.getByLabelText('Comment').props.maxLength).toBe(300);
    expect(screen.getByText('Write a comment below the figures to decide.')).toBeTruthy();
    expect(isDisabled('button', 'Approve')).toBe(true);
    expect(isDisabled('button', 'Send back for a recount')).toBe(true);
    // NFR-16 (05-review): the two stand level, 56 dp each.
    const height = (name: string) => tallness(screen.getByRole('button', { name }) as never);
    expect(height('Approve')).toBe(56);
    expect(height('Send back for a recount')).toBe(56);
    await type('Comment', 'Counted twice');
    expect(screen.queryByText('Write a comment below the figures to decide.')).toBeNull();
    expect(isDisabled('button', 'Approve')).toBe(false);
    expect(isDisabled('button', 'Send back for a recount')).toBe(false);
  });

  it('BR-SHF-08 ROLE-03 the chip says who decides: the owner, another manager, or a recount', async () => {
    await signedIn(MANAGER, {
      shifts: [
        waitingShift({ band: 'owner', varianceKobo: -1_000_001n }),
        {
          ...graceShift,
          status: 'pending_approval',
          counts: [count(-200_000n, { createdBy: TUNDE })],
        },
        shift({
          id: uuid(24),
          attendantName: 'Ade Kola',
          status: 'pending_approval',
          counts: [
            count(-500_000n, { decision: { approved: false, comment: 'Again', byName: null } }),
          ],
        }),
      ],
    });
    await press('Shifts');
    expect(screen.getByRole('button', { name: /^Musa Bello, Waiting for owner, / })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /^Grace Okafor, Waiting for a manager, / }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Ade Kola, Sent back, / })).toBeTruthy();
  });

  it('SHF-15 NFR-16 the shift screen shows the difference only at the top, and the terminal form opens from Enter a terminal total', async () => {
    await signedIn(MANAGER, {
      shifts: [waitingShift()],
      reports: [report({ status: 'pending_approval' })],
    });
    await press('Shifts');
    await press(/^Musa Bello, Waiting for you, /);
    expect(screen.getAllByLabelText('Short by ₦5,000.00.')).toHaveLength(1);
    for (const heading of ['Meters', 'Money', 'Counts and approvals'])
      expect(screen.getByRole('header', { name: heading })).toBeTruthy();
    expect(screen.getByText('Expected cash')).toBeTruthy();
    expect(screen.getByText('Declared cash')).toBeTruthy();
    expect(screen.queryByLabelText(t('card.terminal'))).toBeNull();
    await press('Enter a terminal total');
    expect(screen.getByLabelText(t('card.terminal'))).toBeTruthy();
  });

  it('NFR-16 a shift open since an earlier trading day shows the date it opened', async () => {
    await signedIn(MANAGER, {
      shifts: [shift({ openedAt: new Date('2026-12-16T21:37:00.000Z') })],
    });
    await press('Shifts');
    expect(screen.getAllByText(/16 Dec, 10:37 pm to now/).length).toBeGreaterThan(0);
    await press(/^Musa Bello, Open, /);
    expect(screen.getByText(/16 Dec, 10:37 pm to now/)).toBeTruthy();
  });

  it('SHF-15 a waiting shift shows its report figures and Share as PDF on the shift screen', async () => {
    const { sharePdf } = await signedIn(MANAGER, {
      shifts: [waitingShift()],
      reports: [report({ status: 'pending_approval' })],
    });
    await press('Shifts');
    await press(/^Musa Bello, Waiting for you, /);
    expect(screen.getByText('The cash difference is waiting for approval.')).toBeTruthy();
    expect(screen.getByRole('header', { name: 'Meters' })).toBeTruthy();
    await press('Share as PDF');
    expect(sharePdf).toHaveBeenCalledTimes(1);
  });
});

/** SHF-15: one page of a closed shift's sales as the server sends it. */
const wireSales = (more: Partial<ShiftSales> = {}): ShiftSales => ({
  shift: {
    shiftId: uuid(21),
    stationId: STATION,
    stationName: 'Ikeja',
    tradingDay: '2026-12-19',
    attendantName: 'Musa Bello',
    openedAt: new Date(NOW - 3_600_000).toISOString(),
    closedAt: new Date(NOW - 300_000).toISOString(),
    mode: 'per_transaction',
    status: 'closed',
  },
  soFar: false,
  rungUp: {
    rungUpKobo: '950000',
    cashKobo: '475000',
    cardKobo: '475000',
    transferKobo: '0',
    count: 2,
    voidedCount: 1,
  },
  declared: null,
  metersKobo: '9500000',
  sales: [
    {
      saleId: uuid(41),
      soldAt: new Date(NOW - 1_200_000).toISOString(),
      nozzle: 'Pump 1 A',
      productName: 'PMS (petrol)',
      unit: 'litre',
      quantityMilli: '5000',
      amountKobo: '475000',
      method: 'cash',
      reference: null,
      voided: null,
    },
    {
      saleId: uuid(42),
      soldAt: new Date(NOW - 900_000).toISOString(),
      nozzle: 'Pump 1 A',
      productName: 'PMS (petrol)',
      unit: 'litre',
      quantityMilli: '5000',
      amountKobo: '475000',
      method: 'transfer',
      reference: 'TRF-1',
      voided: { reason: 'wrong_method', note: null, at: new Date(NOW - 800_000).toISOString() },
    },
  ],
  nextOffset: null,
  ...more,
});

describe('SHF-15 a shift’s sales after it stops being open, on the device', () => {
  it('SHF-15 a waiting shift’s sales open from the phone, offline too, for reading only', async () => {
    const { network } = await signedIn(MANAGER, {
      shifts: [
        shift({
          status: 'pending_approval',
          counts: [count(-500_000n)],
          sales: [
            sale(1_200_000),
            sale(900_000, { id: uuid(32), method: 'card', voided: 'wrong_amount' }),
          ],
        }),
      ],
    });
    network.up = false;
    await press('Shifts');
    await press(/, (Waiting for|Sent back)/);
    await press('See sales');
    expect(screen.getByText('For reading only')).toBeTruthy();
    // Listed, voided one too; nothing to tap, nothing to void.
    expect(screen.getByLabelText(/^Cash sale of ₦4,750\.00/)).toBeTruthy();
    expect(screen.getByLabelText(/^Card sale of ₦4,750\.00.*Voided: Wrong amount/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /sale of ₦/ })).toBeNull();
    expect(screen.queryByText(t('sales.tip'))).toBeNull();
    // The sum leaves the voided sale out: ₦4,750.00 on each row and as the sum, never ₦9,500.00.
    expect(screen.getAllByText('₦4,750.00', { exact: false })).toHaveLength(3);
    expect(screen.queryByText('₦9,500.00', { exact: false })).toBeNull();
  });

  it('SHF-15 an attendant is not offered another person’s waiting sales', async () => {
    await signedIn(ATTENDANT, {
      shifts: [shift({ status: 'pending_approval', counts: [count(-500_000n)], sales: [sale(1)] })],
    });
    await press('Shifts');
    await press(/, (Waiting for|Sent back)/);
    expect(screen.queryByRole('button', { name: 'See sales' })).toBeNull();
  });

  it('SHF-15 ADR 0011 a closed shift’s sales are read live with the person’s own sign-in, a page at a time; offline it needs the internet', async () => {
    const { network, shiftSales } = await signedIn(MANAGER, { reports: [report()] });
    shiftSales
      .mockResolvedValueOnce(wireSales({ nextOffset: 2 }))
      .mockResolvedValueOnce(wireSales({ sales: [], nextOffset: null }));
    await press('Shift reports');
    await press(/^Musa Bello, Pump attendant, Closed/);
    await press('See sales');
    await screen.findByText('Sales rung up');
    expect(shiftSales).toHaveBeenCalledWith(MANAGER.token, uuid(21), 0);
    expect(screen.getByText('Sales by the meters')).toBeTruthy();
    expect(screen.getByText('₦9,500.00')).toBeTruthy();
    expect(screen.getByText('₦95,000.00')).toBeTruthy();
    expect(screen.getByText('2 sales, and 1 voided (listed, left out of the sums).')).toBeTruthy();
    expect(
      screen.getByLabelText(/^Transfer sale of ₦4,750\.00.*Voided: Wrong payment method/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /sale of ₦/ })).toBeNull();
    await press('Show more sales');
    await waitFor(() => expect(shiftSales).toHaveBeenLastCalledWith(MANAGER.token, uuid(21), 2));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Show more sales' })).toBeNull(),
    );

    await press('Back');
    network.up = false;
    await press('See sales');
    await screen.findByText('This needs the internet');
  });

  it('SHF-15 a totals shift says single sales were not recorded and shows the declared money', () => {
    const totals = wireSales({
      rungUp: null,
      sales: [],
      declared: { cashKobo: '6447500', cardKobo: '3000000', transferKobo: '2000000' },
    });
    expect(salesSummary(totals)).toBe(t('shiftSales.totalsMode'));
    expect(salesLines(totals)).toEqual([
      ['Sales by the meters', '₦95,000.00'],
      ['Cash counted', '₦64,475.00'],
      ['Card', '₦30,000.00'],
      ['Transfer', '₦20,000.00'],
    ]);
  });
});
