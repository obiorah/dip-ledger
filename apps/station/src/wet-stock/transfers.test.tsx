import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { transferArrivalUpload, transferUpload } from '@dip-ledger/contracts';
import { expectTouchTargets } from '../testing/touch';
import { MessageHost } from '../ui';
import { recordArrival, sendTransfer, type NewArrival, type NewTransfer } from './transfer-saves';
import { TransferScreen, transfersToReceive } from './TransferScreen';
import {
  EMPTY_WET_STOCK,
  type TankState,
  type TransferState,
  type TransferTarget,
  type WetStockSnapshot,
} from './wet-stock-store';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(3);
const OTHER_STATION = uuid(4);
const TANK_1 = uuid(10);
const TANK_2 = uuid(11);
const FAR_TANK = uuid(12);
const AGO_TANK = uuid(13);
const PMS = uuid(20);
const AGO = uuid(21);

// 10 L a millimetre, 30,000 L in all: 1,000 mm is 10,000 L.
const chart = [
  { dipMm: 0, volumeMilli: 0n },
  { dipMm: 3000, volumeMilli: 30_000_000n },
];
const tankOf = (id: string, name: string, productId = PMS): TankState => ({
  id,
  name,
  productId,
  productName: productId === PMS ? 'PMS (petrol)' : 'AGO (diesel)',
  unit: 'litre',
  capacityMilli: 30_000_000n,
  archived: false,
  chart,
});

const incoming: TransferState = {
  id: uuid(50),
  outgoing: false,
  incoming: true,
  fromStationId: OTHER_STATION,
  toStationId: STATION,
  // Another station's names are not on the device: they come with the targets read from the server.
  fromStationName: '',
  fromTankId: FAR_TANK,
  fromTankName: '',
  toStationName: 'Ikeja',
  toTankId: TANK_2,
  toTankName: 'Tank 2',
  productId: PMS,
  sentMilli: 2_000_000n,
  truckNo: 'LAG-777-KJ',
  driverName: 'Musa',
  sentAt: '2026-12-28T08:00:00.000Z',
  pending: false,
  arrival: null,
};

const snapshotWith = (transfers: TransferState[] = []): WetStockSnapshot => ({
  ...EMPTY_WET_STOCK,
  stationId: STATION,
  tanks: [tankOf(TANK_1, 'Tank 1'), tankOf(TANK_2, 'Tank 2'), tankOf(AGO_TANK, 'Tank 3', AGO)],
  transfers,
});

const FAR_TARGETS: TransferTarget[] = [
  {
    tankId: FAR_TANK,
    tankName: 'Far tank',
    stationId: OTHER_STATION,
    stationName: 'Lekki',
    productId: PMS,
  },
];

/** The screen, with the other stations' tanks read by `loadTargets` (none given: signed in offline). */
async function transferScreen(
  snapshot: WetStockSnapshot,
  // null: no internet, so no loader at all.
  loadTargets: (() => Promise<TransferTarget[]>) | null = async () => FAR_TARGETS,
) {
  const sent: NewTransfer[] = [];
  const arrived: NewArrival[] = [];
  await render(
    <>
      <TransferScreen
        snapshot={snapshot}
        loadTargets={loadTargets ?? undefined}
        onSend={async (transfer) => void sent.push(transfer)}
        onArrive={async (arrival) => void arrived.push(arrival)}
        onBack={() => undefined}
      />
      <MessageHost />
    </>,
  );
  // The read from the server answers.
  await act(async () => undefined);
  return { sent, arrived };
}

/** NFR-16: before each press, every control on the screen is 48 dp or more. */
const press = (name: string) => {
  expectTouchTargets();
  return fireEvent.press(screen.getByRole('button', { name }));
};
const choose = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));

describe('transfers between tanks', () => {
  it('WET-13 sends fuel to another tank of the same product here, from its dips before and after', async () => {
    const { sent } = await transferScreen(snapshotWith());
    await press('Send fuel to another tank');
    await choose('Tank 1');
    // To a tank of the same product only: the diesel tank is a choice to send from, not to.
    expect(screen.getAllByRole('radio', { name: 'Tank 3' })).toHaveLength(1);
    const [, toTank2] = screen.getAllByRole('radio', { name: 'Tank 2' });
    await fireEvent.press(toTank2!);
    // Within the station there is no truck.
    expect(screen.queryByLabelText('Truck number')).toBeNull();
    const tanksStep = screen.getByTestId('screen-scroll');
    await press('Next');
    // Walk finding 2: the next step is a new scroll view, so it opens at the top.
    expect(screen.getByTestId('screen-scroll')).not.toBe(tanksStep);

    await fireEvent.changeText(screen.getByLabelText('Dip before (mm)'), '1000');
    await fireEvent.changeText(screen.getByLabelText('Dip after (mm)'), '1200');
    expect(screen.getByText('The dip after must be lower than the dip before.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send the transfer' })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Dip after (mm)'), '800');
    expect(screen.getByText('2,000.0 L')).toBeTruthy();
    await press('Send the transfer');
    expect(sent).toEqual([
      {
        fromTankId: TANK_1,
        toStationId: STATION,
        toTankId: TANK_2,
        productId: PMS,
        truckNo: null,
        driverName: null,
        before: { dipMm: 1000, volumeMilli: 10_000_000n },
        after: { dipMm: 800, volumeMilli: 8_000_000n },
      },
    ]);
    expect(
      await screen.findByText(
        'Transfer saved: 2,000.0 L left Tank 1. Now record its arrival in Tank 2.',
      ),
    ).toBeTruthy();
  });

  it('SET-14 an archived tank is offered neither to send from nor to send to', async () => {
    const snapshot = snapshotWith();
    await transferScreen({
      ...snapshot,
      tanks: [...snapshot.tanks, { ...tankOf(uuid(14), 'Old tank'), archived: true }],
    });
    await press('Send fuel to another tank');
    await choose('Tank 1');
    expect(screen.getAllByRole('radio', { name: 'Tank 2' })).toHaveLength(2);
    expect(screen.queryByText('Old tank')).toBeNull();
  });

  it("WET-13 a transfer to another station's tank needs the truck and the driver", async () => {
    const { sent } = await transferScreen(snapshotWith());
    await press('Send fuel to another tank');
    await choose('Tank 1');
    await choose('Far tank');
    expect(screen.getByText('Lekki')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Truck number'), 'LAG-777-KJ');
    await fireEvent.changeText(screen.getByLabelText('Driver’s name'), 'Musa');
    await press('Next');
    await fireEvent.changeText(screen.getByLabelText('Dip before (mm)'), '1000');
    await fireEvent.changeText(screen.getByLabelText('Dip after (mm)'), '800');
    await press('Send the transfer');
    expect(sent).toMatchObject([
      {
        toStationId: OTHER_STATION,
        toTankId: FAR_TANK,
        truckNo: 'LAG-777-KJ',
        driverName: 'Musa',
      },
    ]);
  });

  it('WET-13 records the arrival of a transfer with the receiving tank’s dips, and shows what was lost', async () => {
    const { arrived } = await transferScreen(snapshotWith([incoming]));
    expect(screen.getByText('On their way here')).toBeTruthy();
    expect(screen.getByText('Lekki · Far tank to Ikeja · Tank 2')).toBeTruthy();
    await press('Record its arrival');

    await fireEvent.changeText(screen.getByLabelText('Dip before (mm)'), '500');
    await fireEvent.changeText(screen.getByLabelText('Dip after (mm)'), '699');
    expect(screen.getByText('1,990.0 L')).toBeTruthy();
    expect(screen.getByText('Lost on the way')).toBeTruthy();
    expect(screen.getByText('10.0 L')).toBeTruthy();
    await press('Record the arrival');
    expect(arrived).toEqual([
      {
        transferId: incoming.id,
        toTankId: TANK_2,
        before: { dipMm: 500, volumeMilli: 5_000_000n },
        after: { dipMm: 699, volumeMilli: 6_990_000n },
      },
    ]);
  });

  it("WET-13 DEV-08 without the internet a transfer goes only to this station's tanks", async () => {
    await transferScreen(snapshotWith([incoming]), null);
    // Another station's names were never on the device.
    expect(screen.getByText('Another station to Ikeja · Tank 2')).toBeTruthy();
    await press('Send fuel to another tank');
    await choose('Tank 1');
    expect(
      screen.getByText(
        'Tanks of other stations are listed only with the internet. Only this station’s tanks are shown.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Far tank' })).toBeNull();
    expect(screen.getAllByRole('radio', { name: 'Tank 2' })).toHaveLength(2);
  });

  it('WET-13 says so when the other stations cannot be read', async () => {
    await transferScreen(snapshotWith(), async () => {
      throw new Error('offline');
    });
    await press('Send fuel to another tank');
    await choose('Tank 1');
    expect(
      screen.getByText(
        'Tanks of other stations are listed only with the internet. Only this station’s tanks are shown.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Far tank' })).toBeNull();
  });

  it('WET-13 WET-05 an arrival is refused above the room the tank had', async () => {
    // A 29,500 L tank whose chart reads on to 30,000 L.
    const snapshot = snapshotWith([incoming]);
    await transferScreen({
      ...snapshot,
      tanks: snapshot.tanks.map((tank) =>
        tank.id === TANK_2 ? { ...tank, capacityMilli: 29_500_000n } : tank,
      ),
    });
    await press('Record its arrival');
    // 29,000 L before leaves room for 500 L.
    await fireEvent.changeText(screen.getByLabelText('Dip before (mm)'), '2900');
    await fireEvent.changeText(screen.getByLabelText('Dip after (mm)'), '2950');
    expect(screen.getByRole('button', { name: 'Record the arrival' })).not.toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Dip after (mm)'), '3000');
    expect(screen.getByText(/had room for 500\.0 L only/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Record the arrival' })).toBeDisabled();
  });

  it('WET-13 counts only transfers still to arrive here', () => {
    const done: TransferState = {
      ...incoming,
      id: uuid(51),
      arrival: { receivedMilli: 2_000_000n, arrivedAt: '2026-12-28T09:00:00.000Z', pending: false },
    };
    const outgoing: TransferState = { ...incoming, id: uuid(52), incoming: false, outgoing: true };
    expect(transfersToReceive(snapshotWith([incoming, done, outgoing]))).toEqual([incoming]);
  });
});

describe('saving a transfer on the device', () => {
  const saver = () => {
    const rows: { table: string; values: Record<string, unknown> }[] = [];
    let next = 60;
    return {
      rows,
      save: async (table: string, values: (at: Date) => Record<string, unknown>) => {
        rows.push({ table, values: values(new Date('2026-12-28T09:00:00Z')) });
        return uuid(next++);
      },
    };
  };

  it('WET-13 saves the sending tank’s dips, then a transfer row the server takes', async () => {
    const { rows, save } = saver();
    await sendTransfer({
      save,
      tradingDayStart: '06:00',
      transfer: {
        fromTankId: TANK_1,
        toStationId: OTHER_STATION,
        toTankId: FAR_TANK,
        productId: PMS,
        truckNo: 'LAG-777-KJ',
        driverName: 'Musa',
        before: { dipMm: 1000, volumeMilli: 10_000_000n },
        after: { dipMm: 800, volumeMilli: 8_000_000n },
      },
    });
    expect(rows.map(({ table, values }) => [table, values.purpose ?? null])).toEqual([
      ['dips', 'transfer_before'],
      ['dips', 'transfer_after'],
      ['tank_transfers', null],
    ]);
    const row = rows[2]!.values;
    expect(row).toMatchObject({
      before_dip_id: uuid(60),
      after_dip_id: uuid(61),
      sent_milli: '2000000',
      trading_day: '2026-12-28',
    });
    expect(transferUpload.safeParse(row).success).toBe(true);
  });

  it('WET-13 saves the receiving tank’s dips, then an arrival row the server takes', async () => {
    const { rows, save } = saver();
    await recordArrival({
      save,
      tradingDayStart: '06:00',
      arrival: {
        transferId: incoming.id,
        toTankId: TANK_2,
        before: { dipMm: 500, volumeMilli: 5_000_000n },
        after: { dipMm: 699, volumeMilli: 6_990_000n },
      },
    });
    expect(rows.map(({ table }) => table)).toEqual(['dips', 'dips', 'tank_transfer_arrivals']);
    const row = rows[2]!.values;
    expect(row).toMatchObject({ transfer_id: incoming.id, received_milli: '1990000' });
    expect(transferArrivalUpload.safeParse(row).success).toBe(true);
  });
});
