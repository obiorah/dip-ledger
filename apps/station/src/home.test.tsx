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
import type { PriceChangeState, ShiftState } from './sync/shifts';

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
async function home({
  permissions = MANAGER,
  sync = SYNC,
  notice,
  unread = 0,
  mayReports = permissions.includes('shift.variance.approve.tier1'),
}: {
  permissions?: readonly string[];
  sync?: SyncSnapshot;
  notice?: ReactNode;
  unread?: number;
  mayReports?: boolean;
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
      onShifts={call('shifts')}
      onSell={call('sell')}
      onPumpTests={call('tests')}
      mayReports={mayReports}
      onReports={call('reports')}
      onSettings={call('settings')}
      unread={unread}
      onNotifications={call('alerts')}
      notice={notice}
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
const REFUSED = [{ id: 'a1' }, { id: 'a2' }] as unknown as SyncSnapshot['attention'];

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
  it('NFR-16 greets the person by first name, with the station, device and settings', async () => {
    const calls = await home();
    expect(screen.getByText('Hello, Bisi')).toBeTruthy();
    expect(screen.getByText('Ikeja · Pump tablet')).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Settings' }));
    expect(calls).toEqual(['settings']);
  });

  it('NFR-16 Do-now is hidden when nothing blocks work', async () => {
    await home();
    expect(screen.queryByTestId('do-now')).toBeNull();
    expect(screen.queryByText('Do now')).toBeNull();
  });

  it('NFR-16 Do-now shows refused work as a card with its count and a secondary button', async () => {
    const calls = await home({ sync: { ...SYNC, attention: REFUSED } });
    expect(screen.getByTestId('do-now')).toBeTruthy();
    expect(
      screen.getByText('2 changes not applied. Nothing is lost: a manager sees them too.'),
    ).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: 'Needs attention (2)' }));
    expect(calls).toEqual(['attention']);
    expect(amberButtons()).toHaveLength(0);
  });

  it('NFR-16 the price-change card is the only amber primary on the home', async () => {
    await home({ notice: PRICE_DUE, sync: { ...SYNC, attention: REFUSED }, unread: 3 });
    const amber = amberButtons();
    expect(amber).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Enter meters: Pump 1 A' })).toBe(amber[0]);
  });

  it('NFR-16 work tiles follow the permissions: an attendant without an open shift sees Shifts and Alerts', async () => {
    await home({ permissions: ['shift.open', 'shift.close'] });
    expect(tiles()).toEqual(['shifts', 'alerts']);
  });

  it('NFR-16 work tiles follow the permissions: a manager sees every tile but Sell', async () => {
    await home();
    expect(tiles()).toEqual(['shifts', 'pumps', 'tests', 'reports', 'alerts']);
  });

  it('NFR-16 the Sell tile shows only while this person has a shift open for sales', async () => {
    const shift = {
      id: 'shift-1',
      status: 'open',
      attendantId: USER,
      mode: 'per_transaction',
    } as ShiftState;
    const calls = await home({
      permissions: ['shift.open'],
      sync: { ...SYNC, shifts: [shift] },
    });
    expect(tiles()).toEqual(['shifts', 'sell', 'alerts']);
    fireEvent.press(screen.getByRole('button', { name: 'Sell' }));
    expect(calls).toEqual(['sell']);
  });

  it('NFR-16 the Alerts tile names how many are new', async () => {
    await home({ unread: 2 });
    expect(screen.getByRole('button', { name: 'Alerts (2 new)' })).toBeTruthy();
  });

  it('NFR-16 locking and switching user are text buttons in the footer, with the lock time', async () => {
    const calls = await home();
    fireEvent.press(screen.getByRole('button', { name: 'Lock now' }));
    fireEvent.press(screen.getByRole('button', { name: 'Switch user' }));
    expect(calls).toEqual(['lock', 'switch']);
    expect(screen.getByText('Your staff number is 0003.')).toBeTruthy();
    expect(screen.getByText('This device locks after 5 minutes without a touch.')).toBeTruthy();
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
});
