import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession, StationApi } from '../api';
import { memoryDeviceStore } from '../device-store';
import type { PhotoCameraComponent } from '../photos/PhotoCamera';
import type { QrScanner } from '../screens/RegisterScreen';
import { StationApp } from '../StationApp';
import { memoryLocalSync } from '../sync/local-sync';
import { enterPin } from '../testing/pin';
import { MessageHost } from '../ui';
import { DipsScreen, openingDipsDue, parseMm, type NewDip } from './DipsScreen';
import {
  EMPTY_WET_STOCK,
  memoryWetStockStore,
  type DipState,
  type TankState,
} from './wet-stock-store';
import { expectTouchTargets } from '../testing/touch';

/** NFR-16: before each press, every control on the screen is 48 dp or more. */
const tap = (control: Parameters<typeof fireEvent.press>[0]) => {
  expectTouchTargets();
  return fireEvent.press(control);
};

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(3);
const TANK = uuid(10);
const OTHER_TANK = uuid(11);
// 10:00 in Lagos on 28 Dec: trading day 2026-12-28 with the 06:00 start.
const NOW = Date.parse('2026-12-28T09:00:00Z');
const TODAY = '2026-12-28';

// BR-WET-01's worked example: 1,000 mm is 9,000 L and 1,100 mm is 10,000 L.
const tank = (overrides: Partial<TankState> = {}): TankState => ({
  id: TANK,
  name: 'Tank 1',
  productId: uuid(20),
  productName: 'PMS (petrol)',
  unit: 'litre',
  capacityMilli: 33_000_000n,
  archived: false,
  chart: [
    { dipMm: 0, volumeMilli: 0n },
    { dipMm: 1000, volumeMilli: 9_000_000n },
    { dipMm: 1100, volumeMilli: 10_000_000n },
    { dipMm: 3000, volumeMilli: 33_000_000n },
  ],
  ...overrides,
});

let dipCount = 100;
const dip = (overrides: Partial<DipState> = {}): DipState => ({
  id: uuid(dipCount++),
  tankId: TANK,
  purpose: 'opening',
  dipMm: 1050,
  waterMm: null,
  volumeMilli: 9_500_000n,
  dippedAt: '2026-12-28T06:30:00.000Z',
  tradingDay: TODAY,
  createdBy: uuid(4),
  pending: false,
  ...overrides,
});

async function dipsScreen(
  tanks: TankState[],
  dips: DipState[] = [],
  Camera?: PhotoCameraComponent,
) {
  const saved: NewDip[] = [];
  await render(
    <>
      <DipsScreen
        snapshot={{ ...EMPTY_WET_STOCK, stationId: STATION, tanks, dips }}
        tradingDayStart="06:00"
        clockOffsetMs={null}
        now={() => NOW}
        onSave={async (each) => void saved.push(each)}
        onBack={() => undefined}
        Camera={Camera}
      />
      <MessageHost />
    </>,
  );
  return saved;
}

describe('WET-01 taking a dip', () => {
  it('WET-01 NFR-22 takes an optional photo of the dipstick with the dip', async () => {
    const taken = { content: '/9j/4AAQSkZJRg==', sizeBytes: 10 };
    const Camera: PhotoCameraComponent = ({ title, onTaken }) => (
      <>
        <Text>{title}</Text>
        <Text onPress={() => onTaken(taken)}>Snap</Text>
      </>
    );
    const saved = await dipsScreen([tank()], [], Camera);
    await tap(screen.getByRole('button', { name: 'Take a dip' }));
    await fireEvent.changeText(screen.getByLabelText('Dip (mm)'), '1050');
    await tap(screen.getByRole('button', { name: 'Add a photo of the dipstick' }));
    await tap(screen.getByText('Snap'));
    expect(screen.getByLabelText('Photo of the dipstick')).toBeTruthy();
    await tap(screen.getByRole('button', { name: 'Save dip' }));
    expect(saved).toEqual([expect.objectContaining({ dipMm: 1050, photo: taken })]);
  });

  it('WET-01 BR-WET-01 shows the litres from the chart before saving, and saves the dip', async () => {
    const saved = await dipsScreen([tank()]);
    await tap(screen.getByRole('button', { name: 'Take a dip' }));
    expect(screen.getByText('Dip Tank 1')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Dip (mm)'), '1050');
    expect(screen.getByText('9,500.0 L')).toBeTruthy();
    expect(
      screen.getByText('The server works this out again from its chart when the dip is sent.'),
    ).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Water (mm, optional)'), '12');
    await tap(screen.getByRole('button', { name: 'Save dip' }));
    expect(saved).toEqual([
      {
        tankId: TANK,
        purpose: 'opening',
        dipMm: 1050,
        waterMm: 12,
        volumeMilli: 9_500_000n,
        photo: null,
      },
    ]);
    expect(await screen.findByText('Dip saved: 9,500.0 L.')).toBeTruthy();
    expect(screen.getByText('Tanks and dips')).toBeTruthy();
  });

  it('WET-01 refuses a dip outside the chart, a typing slip and water above the dip', async () => {
    const saved = await dipsScreen([tank()]);
    await tap(screen.getByRole('button', { name: 'Take a dip' }));
    const save = () => screen.getByRole('button', { name: 'Save dip' });

    await fireEvent.changeText(screen.getByLabelText('Dip (mm)'), '3200');
    expect(
      screen.getByText('The chart runs from 0 to 3000 mm. Dip again and check the reading.'),
    ).toBeTruthy();
    expect(save()).toBeDisabled();

    await fireEvent.changeText(screen.getByLabelText('Dip (mm)'), '12.5');
    expect(screen.getByText('Type the dip in whole millimetres, such as 1250.')).toBeTruthy();
    expect(save()).toBeDisabled();

    await fireEvent.changeText(screen.getByLabelText('Dip (mm)'), '500');
    await fireEvent.changeText(screen.getByLabelText('Water (mm, optional)'), '600');
    expect(
      screen.getByText('Type the water in whole millimetres, no higher than the dip.'),
    ).toBeTruthy();
    await tap(save());
    expect(saved).toEqual([]);
  });

  it('WET-01 a tank with no chart cannot be dipped from the phone', async () => {
    await dipsScreen([tank({ chart: [] })]);
    expect(
      screen.getByText(
        'This tank has no calibration chart yet. Set it in the back office before taking a dip.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take a dip' })).toBeNull();
  });

  it('WET-01 reads whole millimetres only', () => {
    expect(parseMm(' 1250 ')).toBe(1250);
    expect(parseMm('0')).toBe(0);
    for (const text of ['', '12.5', '-3', '1e3', '1234567']) expect(parseMm(text)).toBeNull();
  });
});

describe('WET-02 the day’s opening and closing dips', () => {
  it('WET-02 shows the opening dip due, then the dips taken, with one not sent yet', async () => {
    await dipsScreen(
      [tank(), tank({ id: OTHER_TANK, name: 'Tank 2' })],
      [dip({ tankId: OTHER_TANK, pending: true })],
    );
    expect(screen.getByText('Opening dip due')).toBeTruthy();
    expect(screen.getByText('1050 mm · 9,500.0 L')).toBeTruthy();
    expect(screen.getAllByText('Not taken yet')).toHaveLength(2);
    expect(screen.getByText('Not sent yet')).toBeTruthy();
  });

  it('WET-02 counts the active tanks still needing an opening dip today, for Home', () => {
    const snapshot = {
      ...EMPTY_WET_STOCK,
      stationId: STATION,
      tanks: [
        tank(),
        tank({ id: OTHER_TANK, name: 'Tank 2' }),
        tank({ id: uuid(12), name: 'Old tank', archived: true }),
        tank({ id: uuid(13), name: 'New tank', chart: [] }),
      ],
      dips: [dip({ tankId: OTHER_TANK }), dip({ tradingDay: '2026-12-27', purpose: 'closing' })],
    };
    expect(openingDipsDue(snapshot, TODAY)).toBe(1);
    expect(openingDipsDue(snapshot, '2026-12-27')).toBe(2);
  });

  it('WET-02 a dip again for the same purpose says it counts instead', async () => {
    await dipsScreen([tank()], [dip()]);
    await tap(screen.getByRole('button', { name: 'Take a dip' }));
    await tap(screen.getByRole('radio', { name: 'Opening' }));
    expect(screen.getByText('Taken already today: this one will count instead.')).toBeTruthy();
    await tap(screen.getByRole('radio', { name: 'Check' }));
    expect(screen.queryByText('Taken already today: this one will count instead.')).toBeNull();
  });

  it('WET-02 shows yesterday’s closing dip as missing, never estimated', async () => {
    await dipsScreen(
      [tank()],
      [dip({ tradingDay: '2026-12-27', dippedAt: '2026-12-27T06:30:00Z' })],
    );
    expect(screen.getByText(/Closing dip of .* missing/)).toBeTruthy();
  });
});

const DEVICE: RegisteredDevice = {
  tenantId: uuid(1),
  tenantName: 'Ade Petroleum',
  deviceId: uuid(2),
  deviceName: 'Pump tablet',
  stationId: STATION,
  stationName: 'Ikeja',
  credential: 'tenant.device.secret',
};

const noScanner: QrScanner = () => null;

async function signedIn(permissions: string[]) {
  const session: StaffSession = {
    token: 'token-1',
    userId: uuid(4),
    expiresAt: new Date(Date.now() + 12 * 3_600_000).toISOString(),
    staffNumber: '0002',
    name: 'Tunde Bello',
    mustChangePin: false,
    idleMinutes: 5,
    permissions,
  };
  const api = {
    signIn: jest.fn(async () => session),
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
  } as unknown as StationApi;
  const local = Object.assign(memoryLocalSync(), {
    wetStock: memoryWetStockStore({ stationId: STATION, tanks: [tank()] }),
  });
  await render(
    <StationApp api={api} store={memoryDeviceStore(DEVICE)} Scanner={noScanner} local={local} />,
  );
  await fireEvent.changeText(await screen.findByLabelText('Staff number'), '0002');
  await enterPin('PIN', '2468');
  await tap(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('button', { name: 'Lock now' });
  return local;
}

describe('WET-01 WET-02 dips from Home', () => {
  it('WET-01 WET-02 a manager opens Tanks and dips from Home and the dip is saved on the device', async () => {
    const local = await signedIn(['tank.dip.record']);
    await tap(screen.getByRole('button', { name: 'Tanks and dips (1 due)' }));
    await tap(screen.getByRole('button', { name: 'Take a dip' }));
    await fireEvent.changeText(screen.getByLabelText('Dip (mm)'), '1101');
    await tap(screen.getByRole('button', { name: 'Save dip' }));
    await screen.findByText('Dip saved: 10,012.105 L.');
    expect(local.saved).toHaveLength(1);
    expect(local.saved[0]).toMatchObject({
      table: 'dips',
      createdBy: uuid(4),
      values: {
        tank_id: TANK,
        purpose: 'opening',
        dip_mm: 1101,
        water_mm: null,
        volume_milli: '10012105',
      },
    });
  });

  it('ROLE-02 WET-01 someone without tank.dip.record sees no Tanks and dips on Home', async () => {
    await signedIn(['shift.open']);
    expect(screen.queryByRole('button', { name: /Tanks and dips/ })).toBeNull();
  });
});
