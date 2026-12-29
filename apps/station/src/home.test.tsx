import type { ReactNode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet, type ViewStyle } from 'react-native';
import { color } from '@dip-ledger/ui';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import type { StaffSession } from './api';
import { LOCKUP_MIN_WIDTH, lockupLayout } from './brand';
import { HomeScreen } from './screens/HomeScreen';
import { ReadingsDue } from './screens/PriceReadingsScreen';
import { EMPTY_SNAPSHOT, type SyncSnapshot } from './sync/local-sync';
import type { NeedItem } from './sync/needs-you';
import type { PriceChangeState, SaleState, ShiftState } from './sync/shifts';
import type { TodaySoFar } from './sync/today';
import { barItems } from './bar';
import { expectTouchTargets } from './testing/touch';
import { BottomBar, type BarItem } from './ui';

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
const session = (permissions: readonly string[]): StaffSession => ({
  token: 'token-1',
  userId: USER,
  expiresAt: '2026-12-17T10:00:00.000Z',
  staffNumber: '0003',
  name: 'Bisi Ade',
  mustChangePin: false,
  idleMinutes: 5,
  permissions,
});

const SYNC: SyncSnapshot = {
  ...EMPTY_SNAPSHOT,
  connected: true,
  stationName: 'Ikeja',
  lastSyncedAt: '2026-12-19T09:00:00.000Z',
};
const MANAGER = [
  'shift.open',
  'shift.close',
  'pump.test.record',
  'pump.service.set',
  'shift.variance.approve.tier1',
];

const noop = () => undefined;
const OPENED = new Date('2026-12-19T07:00:00.000Z');
const shift = (over: Partial<ShiftState> = {}): ShiftState => ({
  id: 'shift-1',
  status: 'open',
  attendantId: USER,
  attendantName: 'Bisi Ade',
  attendantRole: 'attendant',
  mode: 'per_transaction',
  openedAt: OPENED,
  nozzleIds: ['n-1'],
  openingMeters: { 'n-1': '1000.00' },
  counts: [],
  sales: [],
  readings: [],
  tests: [],
  resets: [],
  ...over,
});
const sale = (amountKobo: bigint, voided: SaleState['voided'] = null): SaleState => ({
  id: `sale-${amountKobo}`,
  nozzleId: 'n-1',
  productId: 'pms',
  quantityMilli: 1_000n,
  amountKobo,
  method: 'cash',
  reference: null,
  soldAt: OPENED,
  voided,
});
const NOZZLES = [{ id: 'n-1', label: 'Pump 1 A' }] as unknown as SyncSnapshot['nozzles'];

async function home({
  permissions = MANAGER,
  sync = SYNC,
  notice,
  needs,
  manages,
  today,
}: {
  permissions?: readonly string[];
  sync?: SyncSnapshot;
  notice?: ReactNode;
  needs?: readonly NeedItem[];
  manages?: boolean;
  today?: TodaySoFar | null;
} = {}) {
  const calls: string[] = [];
  const call = (name: string) => () => void calls.push(name);
  await render(
    <HomeScreen
      device={DEVICE}
      session={session(permissions)}
      sync={sync}
      onLock={call('lock')}
      onSwitchUser={call('switch')}
      onNeedsAttention={call('attention')}
      onSyncNow={async () => 'synced'}
      onPumps={call('pumps')}
      onShift={call('shift')}
      onPumpTests={call('tests')}
      onSettings={call('settings')}
      notice={notice}
      needs={needs}
      onNeed={(item) => void calls.push(`need:${item.kind}`)}
      manages={manages}
      today={today}
      onOpenShift={call('open')}
      onSell={call('sell')}
      onSales={(each) => void calls.push(`sales:${each.id}`)}
      onCloseShift={(each) => void calls.push(`close:${each.id}`)}
      now={() => Date.parse('2026-12-19T10:00:00.000Z')}
    />,
  );
  return calls;
}

const PRICE_DUE = (
  <ReadingsDue
    due={[
      {
        shift: { id: 'shift-1' } as ShiftState,
        changes: [{ nozzle: { label: 'Pump 1 A' } } as PriceChangeState],
      },
    ]}
    onEnter={noop}
  />
);
const REFUSED: NeedItem = { kind: 'refused', count: 2 };
const waiting = shift({
  id: 'shift-2',
  status: 'pending_approval',
  attendantId: 'someone-else',
  attendantName: 'Musa Bello',
  counts: [
    {
      id: 'count-1',
      expectedSalesKobo: 1_000_000n,
      pettyCashKobo: 0n,
      cardKobo: 0n,
      transferKobo: 0n,
      expectedCashKobo: 1_000_000n,
      declaredCashKobo: 985_000n,
      varianceKobo: -15_000n,
      band: 'manager',
      createdBy: 'someone-else',
      declaredAt: new Date('2026-12-19T09:30:00.000Z'),
      decision: null,
    },
  ],
});

const tiles = () =>
  screen.queryAllByTestId(/^tile-/).map((tile) => String(tile.props.testID).slice('tile-'.length));

const amberButtons = () =>
  screen
    .getAllByRole('button')
    .filter(
      (button) =>
        (StyleSheet.flatten(button.props.style as never) as ViewStyle | undefined)
          ?.backgroundColor === color.amber,
    );

describe('NFR-16 station home', () => {
  it('NFR-16 greets the person by first name, with the station, device and a lock button', async () => {
    const calls = await home();
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();
    expect(screen.getByText('Ikeja · Pump tablet')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Lock now' }));
    expect(calls).toEqual(['lock']);
    expectTouchTargets();
  });

  it('NFR-16 Needs you is hidden when nothing waits, and says so', async () => {
    await home();
    expect(screen.queryByTestId('needs-you')).toBeNull();
    expect(screen.getByText('Nothing needs you now.')).toBeTruthy();
  });

  it("NFR-16 DEV-09 refused work is under Needs you, with its count and today's button words", async () => {
    const calls = await home({ needs: [REFUSED] });
    expect(screen.getByTestId('needs-you')).toBeTruthy();
    expect(screen.getByLabelText('1 thing needs you')).toBeTruthy();
    expect(
      screen.getByText('2 changes not applied. Nothing is lost: a manager sees them too.'),
    ).toBeTruthy();
    const button = screen.getByRole('button', { name: 'Needs attention (2)' });
    // The first thing that needs you is the one amber button.
    expect(amberButtons()).toEqual([button]);
    await fireEvent.press(button);
    expect(calls).toEqual(['attention']);
  });

  it('NFR-16 SHF-11 the first need has the full button, the rest are rows that open the same place', async () => {
    const calls = await home({
      needs: [{ kind: 'decide', shift: waiting }, REFUSED],
      manages: true,
    });
    expect(screen.getByLabelText('2 things need you')).toBeTruthy();
    expect(screen.getByText('Decide Musa Bello’s cash difference')).toBeTruthy();
    expect(amberButtons()).toEqual([screen.getByRole('button', { name: 'Review' })]);
    await fireEvent.press(screen.getByRole('button', { name: 'Review' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Needs attention (2)' }));
    expect(calls).toEqual(['need:decide', 'attention']);
    expectTouchTargets();
  });

  it('NFR-16 the price-change card is the only amber primary on the home', async () => {
    await home({ notice: PRICE_DUE, needs: [REFUSED], sync: { ...SYNC, shifts: [shift()] } });
    const amber = amberButtons();
    expect(amber).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Enter meters: Pump 1 A' })).toBe(amber[0]);
    expect(screen.getByLabelText('2 things need you')).toBeTruthy();
  });

  it('NFR-16 BR-SHF-05 two shifts with meters due are both counted, and only the first is amber', async () => {
    const twoDue = (
      <ReadingsDue
        due={[
          {
            shift: { id: 'shift-1' } as ShiftState,
            changes: [{ nozzle: { label: 'Pump 1 B' } } as PriceChangeState],
          },
          {
            shift: { id: 'shift-2' } as ShiftState,
            changes: [{ nozzle: { label: 'Pump 2 A' } } as PriceChangeState],
          },
        ]}
        onEnter={noop}
      />
    );
    await render(
      <HomeScreen
        device={DEVICE}
        session={session(MANAGER)}
        sync={SYNC}
        onLock={noop}
        onSwitchUser={noop}
        onNeedsAttention={noop}
        onSyncNow={async () => 'synced'}
        onPumps={noop}
        onShift={noop}
        onPumpTests={noop}
        notice={twoDue}
        noticeCount={2}
        needs={[REFUSED]}
      />,
    );
    expect(screen.getByLabelText('3 things need you')).toBeTruthy();
    expect(amberButtons()).toEqual([
      screen.getByRole('button', { name: 'Enter meters: Pump 1 B' }),
    ]);
    expect(screen.getByRole('button', { name: 'Enter meters: Pump 2 A' })).toBeTruthy();
  });

  it('NFR-16 BR-SHF-05 on Record a sale the meters notice is secondary, so Save sale stays the one amber button', async () => {
    await render(
      <ReadingsDue
        due={[
          {
            shift: { id: 'shift-1' } as ShiftState,
            changes: [{ nozzle: { label: 'Pump 2 A' } } as PriceChangeState],
          },
        ]}
        onEnter={noop}
        secondary
      />,
    );
    expect(screen.getByRole('button', { name: 'Enter meters: Pump 2 A' })).toBeTruthy();
    expect(amberButtons()).toEqual([]);
  });

  it('NFR-16 More follows the permissions: an attendant sees Settings and Switch user', async () => {
    await home({ permissions: ['shift.open', 'shift.close'] });
    expect(tiles()).toEqual(['settings', 'switch']);
  });

  it('NFR-16 More follows the permissions: a manager sees Pumps, Pump tests, Settings and Switch user', async () => {
    const calls = await home({ manages: true });
    expect(tiles()).toEqual(['pumps', 'tests', 'settings', 'switch']);
    for (const name of ['Pumps', 'Pump tests', 'Settings', 'Switch user'])
      await fireEvent.press(screen.getByRole('button', { name }));
    expect(calls).toEqual(['pumps', 'tests', 'settings', 'switch']);
  });

  it('NFR-16 SHF-08 a storekeeper sees Pump tests, Settings and Switch user, and no shift', async () => {
    await home({ permissions: ['pump.test.record'] });
    expect(tiles()).toEqual(['tests', 'settings', 'switch']);
    expect(screen.queryByText('You have no open shift')).toBeNull();
  });

  it('NFR-16 Pump tests waits for the first sync', async () => {
    await home({ sync: null as unknown as SyncSnapshot, manages: true });
    expect(tiles()).toEqual(['pumps', 'settings', 'switch']);
  });

  it("NFR-16 SHF-02 an attendant's own open shift: what it took, Record a sale, See sales, Close shift", async () => {
    const own = shift({ sales: [sale(500_000n), sale(250_000n), sale(100_000n, 'wrong_amount')] });
    const calls = await home({
      permissions: ['shift.open', 'shift.close'],
      sync: { ...SYNC, shifts: [own], nozzles: NOZZLES },
    });
    expect(screen.getByText('Your shift')).toBeTruthy();
    expect(screen.getByText('Pump 1 A')).toBeTruthy();
    // As in the mockup: the count above, the amount once, in large figures.
    expect(screen.getByText('2 sales')).toBeTruthy();
    expect(screen.queryByText('2 sales · ₦7,500.00')).toBeNull();
    expect(screen.getByText('₦7,500.00')).toBeTruthy();
    expect(amberButtons()).toEqual([screen.getByRole('button', { name: 'Record a sale' })]);
    await fireEvent.press(screen.getByRole('button', { name: 'Record a sale' }));
    await fireEvent.press(screen.getByRole('button', { name: 'See sales' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Close shift' }));
    expect(calls).toEqual(['sell', 'sales:shift-1', 'close:shift-1']);
    expectTouchTargets();
  });

  it('NFR-16 SHF-07 a totals shift has no Record a sale and no See sales', async () => {
    await home({
      permissions: ['shift.open', 'shift.close'],
      sync: { ...SYNC, shifts: [shift({ mode: 'totals' })], nozzles: NOZZLES },
    });
    expect(screen.queryByRole('button', { name: 'Record a sale' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'See sales' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close shift' })).toBeTruthy();
  });

  it('NFR-16 SHF-01 without an open shift an attendant is offered Open a shift, and told about the last one', async () => {
    const mine = { ...waiting, attendantId: USER };
    const calls = await home({
      permissions: ['shift.open', 'shift.close'],
      sync: { ...SYNC, shifts: [mine] },
    });
    expect(screen.getByText('You have no open shift')).toBeTruthy();
    expect(
      screen.getByText('Your last shift is closed and waits for a manager’s approval.'),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Open a shift' }));
    expect(calls).toEqual(['open']);
  });

  it('NFR-16 NFR-03 a manager sees the day so far and the open shifts, not a shift of their own', async () => {
    const today: TodaySoFar = {
      salesKobo: 4_250_000n,
      fuels: [],
      cashDifferenceKobo: -15_000n,
      countedShifts: 1,
      waitingShifts: 1,
      openShifts: 1,
      reportAtClose: 0,
      paid: { cashKobo: 0n, cardKobo: 0n, transferKobo: 0n },
      litresMilli: 400_000n,
    };
    const other = shift({ id: 'shift-3', attendantId: 'x', attendantName: 'Musa Bello' });
    const calls = await home({
      manages: true,
      today,
      sync: { ...SYNC, connected: false, shifts: [other], nozzles: NOZZLES },
    });
    expect(screen.getByTestId('today')).toBeTruthy();
    expect(screen.getByLabelText('Sales value ₦42,500.00')).toBeTruthy();
    expect(screen.getByLabelText('Litres sold 400.0 L')).toBeTruthy();
    expect(screen.getByLabelText('Open shifts 1')).toBeTruthy();
    expect(screen.getByText('1 counted shift, 1 waiting for a decision.')).toBeTruthy();
    expect(screen.getByText(/^As of the last sync, /)).toBeTruthy();
    expect(screen.queryByText('You have no open shift')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Musa Bello' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Open a shift' }));
    expect(calls).toEqual(['shift', 'open']);
    expectTouchTargets();
  });

  it('NFR-16 the cash difference says Not counted yet before any count', async () => {
    const today: TodaySoFar = {
      salesKobo: 0n,
      fuels: [],
      cashDifferenceKobo: 0n,
      countedShifts: 0,
      waitingShifts: 0,
      openShifts: 0,
      reportAtClose: 2,
      paid: { cashKobo: 0n, cardKobo: 0n, transferKobo: 0n },
      litresMilli: 0n,
    };
    await home({ manages: true, today });
    expect(screen.getByText('Not counted yet')).toBeTruthy();
    expect(screen.getByText('2 open shifts report at close.')).toBeTruthy();
  });

  it('NFR-16 S005 the staff number and lock time moved off Home to Settings', async () => {
    await home();
    expect(screen.queryByText(/Your staff number is/)).toBeNull();
    expect(screen.queryByText(/This device locks after/)).toBeNull();
  });
});

describe('NFR-16 bottom bar', () => {
  const keys = (items: BarItem[]) => items.map((item) => item.key);
  const base = {
    synced: true,
    sells: false,
    mayShifts: true,
    mayReports: false,
    deciding: 0,
    unread: 0,
    go: noop,
  };

  it('NFR-16 an attendant: Home, Shifts, Alerts, and Sell only with a selling shift', () => {
    expect(keys(barItems(base))).toEqual(['home', 'shifts', 'alerts']);
    expect(keys(barItems({ ...base, sells: true }))).toEqual(['home', 'sell', 'shifts', 'alerts']);
  });

  it('NFR-16 SHF-15 a manager: Home, Shifts, Reports, Alerts', () => {
    expect(keys(barItems({ ...base, mayReports: true }))).toEqual([
      'home',
      'shifts',
      'reports',
      'alerts',
    ]);
  });

  it('NFR-16 without shift.open: Home and Alerts; before the first sync: Home only', () => {
    expect(keys(barItems({ ...base, mayShifts: false }))).toEqual(['home', 'alerts']);
    expect(keys(barItems({ ...base, synced: false, sells: true }))).toEqual(['home']);
  });

  it('NFR-16 NOT-01 Shifts counts the differences waiting for you, Alerts the new ones', () => {
    const items = barItems({ ...base, deciding: 2, unread: 3 });
    expect(items.find((item) => item.key === 'shifts')?.count).toBe(2);
    const alerts = items.find((item) => item.key === 'alerts')!;
    expect(alerts.count).toBe(3);
    expect(alerts.label).toBe('Alerts (3 new)');
  });

  it('NFR-16 the bar marks where you are, is 48 dp a control, and each item goes to its place', async () => {
    const went: string[] = [];
    const items = barItems({
      ...base,
      sells: true,
      mayReports: true,
      unread: 2,
      go: (key) => void went.push(key),
    });
    await render(<BottomBar items={items} current="shifts" onHome={noop} />);
    expectTouchTargets();
    expect(screen.getByRole('button', { name: 'Shifts' }).props.accessibilityState).toMatchObject({
      selected: true,
    });
    expect(screen.getByRole('button', { name: 'Home' }).props.accessibilityState).toMatchObject({
      selected: false,
    });
    for (const name of ['Home', 'Sell', 'Shifts', 'Shift reports', 'Alerts (2 new)'])
      await fireEvent.press(screen.getByRole('button', { name }));
    expect(went).toEqual(['home', 'sell', 'shifts', 'reports', 'alerts']);
  });
});

describe('NFR-16 logo', () => {
  it('NFR-16 the lockup is 200 px or wider with clear space of half its tile', () => {
    const wide = lockupLayout(412);
    expect(wide.kind).toBe('lockup');
    expect(wide.width).toBeGreaterThanOrEqual(LOCKUP_MIN_WIDTH);
    expect(wide.clearSpace).toBeGreaterThanOrEqual(
      Math.round(((wide.width * 256) / 871) * (240 / 256) * 0.5),
    );
  });

  it('NFR-16 on a small screen the clear space shrinks first, then the plain logo takes over', () => {
    const narrow = lockupLayout(280);
    expect(narrow).toMatchObject({ kind: 'lockup', width: LOCKUP_MIN_WIDTH });
    expect(narrow.clearSpace).toBeLessThan(28);
    expect(lockupLayout(240)).toMatchObject({ kind: 'logo', clearSpace: 0 });
  });

  it('NFR-16 PLT-05 on a short 360 dp screen the lockup is 200 px with little space, so every key shows', () => {
    expect(lockupLayout(360, true)).toEqual({
      kind: 'lockup',
      width: LOCKUP_MIN_WIDTH,
      clearSpace: 8,
    });
    // Logo and space: 200 / (871 / 256) + 2 × 8 = 75 dp, against 136 dp before.
    expect(lockupLayout(360).clearSpace).toBeGreaterThan(30);
    expect(lockupLayout(240, true)).toMatchObject({ kind: 'logo', clearSpace: 0 });
  });
});
