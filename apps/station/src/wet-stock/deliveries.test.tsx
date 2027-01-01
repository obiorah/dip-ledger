import { fireEvent, render, screen } from '@testing-library/react-native';
import { deliveryUpload } from '@dip-ledger/contracts';
import { MessageHost } from '../ui';
import { confirmDelivery, startDelivery } from './delivery-saves';
import { DeliveryScreen, type AfterTank, type NewDelivery, type StartTank } from './DeliveryScreen';
import {
  EMPTY_WET_STOCK,
  memoryWetStockStore,
  type DeliveryDraft,
  type TankState,
  type WetStockSnapshot,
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
const PRODUCT = uuid(20);
const NOZZLE_A = uuid(30);
const NOZZLE_B = uuid(31);

// 10 L a millimetre, 30,000 L in all: 1,000 mm is 10,000 L.
const tank: TankState = {
  id: TANK,
  name: 'Tank 1',
  productId: PRODUCT,
  productName: 'PMS (petrol)',
  unit: 'litre',
  capacityMilli: 30_000_000n,
  archived: false,
  chart: [
    { dipMm: 0, volumeMilli: 0n },
    { dipMm: 3000, volumeMilli: 30_000_000n },
  ],
};

const snapshotWith = (draft: DeliveryDraft | null = null): WetStockSnapshot => ({
  ...EMPTY_WET_STOCK,
  stationId: STATION,
  tanks: [tank],
  nozzles: [
    { id: NOZZLE_A, name: 'A', pumpName: 'Pump 1', tankId: TANK, archived: false },
    { id: NOZZLE_B, name: 'B', pumpName: 'Pump 1', tankId: TANK, archived: false },
  ],
  draft,
});

const draft: DeliveryDraft = {
  productId: PRODUCT,
  depot: 'Apapa',
  supplier: 'Lekki Oil',
  waybillNo: 'WB-001',
  truckNo: 'LAG-123-XY',
  driverName: 'Musa',
  sealNumbers: '',
  waybillMilli: '20000000',
  startedAt: '2026-12-28T09:00:00.000Z',
  tanks: [
    {
      tankId: TANK,
      beforeDipId: uuid(40),
      beforeMm: 1000,
      beforeMilli: '10000000',
      nothingSold: false,
      meters: [
        { nozzleId: NOZZLE_A, before: '1000.00' },
        { nozzleId: NOZZLE_B, before: '2000.00' },
      ],
    },
  ],
};

async function deliveryScreen(snapshot: WetStockSnapshot) {
  const started: { tanks: StartTank[]; waybillMilli: string }[] = [];
  const confirmed: { delivery: Omit<NewDelivery, 'tanks'>; after: AfterTank[] }[] = [];
  await render(
    <>
      <DeliveryScreen
        snapshot={snapshot}
        onStart={async (draftOf, tanks) =>
          void started.push({ tanks, waybillMilli: draftOf.waybillMilli })
        }
        onConfirm={async (delivery, after) => void confirmed.push({ delivery, after })}
        onCancel={async () => undefined}
        onBack={() => undefined}
      />
      <MessageHost />
    </>,
  );
  return { started, confirmed };
}

async function afterDischarge(mm: string, meterA = '1100.00') {
  await fireEvent.changeText(screen.getByLabelText('Dip after (mm)'), mm);
  await fireEvent.changeText(
    screen.getByLabelText('Pump 1 A meter after (before: 1000.00)'),
    meterA,
  );
  await fireEvent.changeText(
    screen.getByLabelText('Pump 1 B meter after (before: 2000.00)'),
    '2000.00',
  );
}

describe('receiving a delivery', () => {
  it('SET-14 an archived tank is not offered for a delivery', async () => {
    const snapshot = snapshotWith();
    await deliveryScreen({
      ...snapshot,
      tanks: [tank, { ...tank, id: uuid(11), name: 'Old tank', archived: true }],
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Receive a delivery' }));
    expect(screen.getByRole('checkbox', { name: 'Tank 1' })).toBeTruthy();
    expect(screen.queryByText('Old tank')).toBeNull();
  });

  it('WET-03 BR-WET-04 takes the waybill, then the dips and meters before the discharge', async () => {
    const { started } = await deliveryScreen(snapshotWith());
    await tap(screen.getByRole('button', { name: 'Receive a delivery' }));
    const next = () => screen.getByRole('button', { name: 'Next' });
    expect(next()).toBeDisabled();
    for (const [label, value] of [
      ['Depot', 'Apapa'],
      ['Supplier', 'Lekki Oil'],
      ['Waybill number', 'WB-001'],
      ['Truck number', 'LAG-123-XY'],
      ['Driver', 'Musa'],
      ['Quantity on the waybill (L)', '20000'],
    ])
      await fireEvent.changeText(screen.getByLabelText(label!), value!);
    await tap(screen.getByRole('checkbox', { name: 'Tank 1' }));
    const waybillStep = screen.getByTestId('screen-scroll');
    await tap(next());
    // Walk finding 2: the next step is a new scroll view, so it opens at the top.
    expect(screen.getByTestId('screen-scroll')).not.toBe(waybillStep);

    const start = () => screen.getByRole('button', { name: 'Start the discharge' });
    await fireEvent.changeText(screen.getByLabelText('Dip before (mm)'), '1000');
    expect(screen.getByText('10,000.0 L')).toBeTruthy();
    // BR-WET-04: every nozzle of the tank is read, or nothing is sold from it.
    await fireEvent.changeText(screen.getByLabelText('Pump 1 A meter before'), '1000.00');
    expect(start()).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Pump 1 B meter before'), '2000.00');
    await tap(start());
    expect(started).toEqual([
      {
        waybillMilli: '20000000',
        tanks: [
          {
            tankId: TANK,
            dipMm: 1000,
            volumeMilli: 10_000_000n,
            nothingSold: false,
            meters: [
              { nozzleId: NOZZLE_A, before: '1000.00' },
              { nozzleId: NOZZLE_B, before: '2000.00' },
            ],
          },
        ],
      },
    ]);
  });

  it('WET-03 after the delivery is confirmed the list shows, the new delivery on top', async () => {
    // Walk finding 3: the start form opened again after "Confirm the delivery".
    const screenWith = (snapshot: WetStockSnapshot) => (
      <>
        <DeliveryScreen
          snapshot={snapshot}
          onStart={async () => undefined}
          onConfirm={async () => undefined}
          onCancel={async () => undefined}
          onBack={() => undefined}
        />
        <MessageHost />
      </>
    );
    const { rerender } = await render(screenWith(snapshotWith()));
    await tap(screen.getByRole('button', { name: 'Receive a delivery' }));
    expect(screen.getByLabelText('Depot')).toBeTruthy();
    // The discharge started: the draft is on the device.
    await rerender(screenWith(snapshotWith(draft)));
    expect(screen.getByLabelText('Dip after (mm)')).toBeTruthy();
    // Confirmed: the draft goes and the delivery is in the list.
    await rerender(
      screenWith({
        ...snapshotWith(null),
        deliveries: [
          {
            id: uuid(90),
            productId: PRODUCT,
            waybillNo: 'WB-001',
            supplier: 'Lekki Oil',
            waybillMilli: 20_000_000n,
            receivedMilli: 20_100_000n,
            shortMilli: -100_000n,
            endedAt: '2026-12-28T10:00:00.000Z',
            tradingDay: '2026-12-28',
            pending: true,
          },
        ],
      }),
    );
    expect(screen.queryByLabelText('Depot')).toBeNull();
    expect(screen.getByRole('button', { name: 'Receive a delivery' })).toBeTruthy();
    expect(screen.getByText(/waybill WB-001/)).toBeTruthy();
  });

  it('WET-04 the list says Over for an over delivery and Short for a short one, never a minus (walk, 30 Dec)', async () => {
    const delivery = (id: number, shortMilli: bigint) => ({
      id: uuid(id),
      productId: PRODUCT,
      waybillNo: `WB-${id}`,
      supplier: 'Lekki Oil',
      waybillMilli: 20_000_000n,
      receivedMilli: 20_000_000n - shortMilli,
      shortMilli,
      endedAt: '2026-12-28T10:00:00.000Z',
      tradingDay: '2026-12-28',
      pending: false,
    });
    await render(
      <DeliveryScreen
        snapshot={{
          ...snapshotWith(null),
          deliveries: [delivery(91, -3_200n), delivery(92, 5_000n)],
        }}
        onStart={async () => undefined}
        onConfirm={async () => undefined}
        onCancel={async () => undefined}
        onBack={() => undefined}
      />,
    );
    expect(screen.getByText('Over')).toBeTruthy();
    expect(screen.getByText('3.2 L')).toBeTruthy();
    expect(screen.getByText('Short')).toBeTruthy();
    expect(screen.getByText('5.0 L')).toBeTruthy();
    expect(screen.queryByText(/−/)).toBeNull();
  });

  it('WET-03 a tank with nothing sold during the discharge needs no meters', async () => {
    const { started } = await deliveryScreen(snapshotWith());
    await tap(screen.getByRole('button', { name: 'Receive a delivery' }));
    for (const [label, value] of [
      ['Depot', 'Apapa'],
      ['Supplier', 'Lekki Oil'],
      ['Waybill number', 'WB-001'],
      ['Truck number', 'LAG-123-XY'],
      ['Driver', 'Musa'],
      ['Quantity on the waybill (L)', '20000'],
    ])
      await fireEvent.changeText(screen.getByLabelText(label!), value!);
    await tap(screen.getByRole('checkbox', { name: 'Tank 1' }));
    await tap(screen.getByRole('button', { name: 'Next' }));
    await fireEvent.changeText(screen.getByLabelText('Dip before (mm)'), '1000');
    await tap(screen.getByRole('radio', { name: 'Nothing will be sold' }));
    expect(screen.queryByLabelText('Pump 1 A meter before')).toBeNull();
    await tap(screen.getByRole('button', { name: 'Start the discharge' }));
    expect(started[0]!.tanks[0]).toMatchObject({ nothingSold: true, meters: [] });
  });

  it('WET-03 BR-WET-04 counts the litres sold during the discharge into what was received', async () => {
    const { confirmed } = await deliveryScreen(snapshotWith(draft));
    // 29,900 L after − 10,000 L before + 100 L sold from nozzle A = 20,000 L: none short.
    await afterDischarge('2990');
    expect(screen.getAllByText('20,000.0 L').length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Claim note: what happened, and who agreed it')).toBeNull();
    await tap(screen.getByRole('button', { name: 'Confirm the delivery' }));
    expect(confirmed[0]!.delivery).toMatchObject({
      receivedMilli: 20_000_000n,
      shortMilli: 0n,
      claimNote: null,
    });
    expect(confirmed[0]!.after).toEqual([
      {
        tankId: TANK,
        dipMm: 2990,
        volumeMilli: 29_900_000n,
        meters: [
          { nozzleId: NOZZLE_A, before: '1000.00', after: '1100.00' },
          { nozzleId: NOZZLE_B, before: '2000.00', after: '2000.00' },
        ],
      },
    ]);
    expect(screen.getByText('Delivery saved: 20,000.0 L received.')).toBeTruthy();
  });

  it('WET-04 a shortage above the tolerance needs a claim note before confirming', async () => {
    const { confirmed } = await deliveryScreen(snapshotWith(draft));
    // 19,900 L received of 20,000 L: 100 L short is above 0.3 % (60 L).
    await afterDischarge('2980');
    const confirm = () => screen.getByRole('button', { name: 'Confirm the delivery' });
    expect(screen.getByText('100.0 L')).toBeTruthy();
    expect(confirm()).toBeDisabled();
    await fireEvent.changeText(
      screen.getByLabelText('Claim note: what happened, and who agreed it'),
      'Seal 2 broken; driver agreed',
    );
    await tap(confirm());
    expect(confirmed[0]!.delivery).toMatchObject({
      shortMilli: 100_000n,
      claimNote: 'Seal 2 broken; driver agreed',
    });
  });

  it('WET-05 fuel sold during the discharge makes room: full to capacity with 100 L sold is accepted', async () => {
    await deliveryScreen(snapshotWith(draft));
    // 30,000 L after + 100 L sold − 10,000 L = 20,100 L, and the room was 20,000 L + the 100 L sold.
    await afterDischarge('3000');
    expect(screen.queryByText(/had room for/)).toBeNull();
  });

  it('WET-05 refuses a dip after above the capacity, with the room the discharge had', async () => {
    const { confirmed } = await deliveryScreen({
      ...snapshotWith(draft),
      tanks: [{ ...tank, capacityMilli: 29_950_000n }],
    });
    // A 29,950 L tank: 30,000 L after is above it. Room = 29,950 − 10,000 + 100 sold = 20,050 L.
    await afterDischarge('3000');
    expect(
      screen.getByText('This tank had room for 20,050.0 L only. Dip again and check the readings.'),
    ).toBeTruthy();
    await tap(screen.getByRole('button', { name: 'Confirm the delivery' }));
    expect(confirmed).toEqual([]);
  });

  it('BR-WET-04 refuses a meter that reads less after the discharge', async () => {
    await deliveryScreen(snapshotWith(draft));
    await afterDischarge('2990', '900.00');
    expect(
      screen.getByText('A meter reads less after the discharge than before. Check the readings.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm the delivery' })).toBeDisabled();
  });

  it('WET-06 freight without the product cost is refused; costs are optional', async () => {
    await deliveryScreen(snapshotWith(draft));
    await afterDischarge('2990');
    await fireEvent.changeText(screen.getByLabelText('Freight (₦)'), '15000');
    expect(screen.getByRole('button', { name: 'Confirm the delivery' })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Product cost per L (₦)'), '850.50');
    expect(screen.getByRole('button', { name: 'Confirm the delivery' })).not.toBeDisabled();
  });
});

describe('saving a delivery on the device', () => {
  it('WET-03 saves the dips before as records and keeps the waybill as a draft', async () => {
    const store = memoryWetStockStore(snapshotWith());
    const rows: { table: string; values: Record<string, unknown> }[] = [];
    let next = 50;
    await startDelivery({
      save: async (table, values) => {
        rows.push({ table, values: values(new Date('2026-12-28T09:00:00Z')) });
        return uuid(next++);
      },
      store,
      tradingDayStart: '06:00',
      startedAt: new Date('2026-12-28T09:00:00Z'),
      draft: {
        productId: PRODUCT,
        depot: 'Apapa',
        supplier: 'Lekki Oil',
        waybillNo: 'WB-001',
        truckNo: 'LAG-123-XY',
        driverName: 'Musa',
        sealNumbers: '',
        waybillMilli: '20000000',
      },
      tanks: [
        {
          tankId: TANK,
          dipMm: 1000,
          volumeMilli: 10_000_000n,
          nothingSold: false,
          meters: [{ nozzleId: NOZZLE_A, before: '1000.00' }],
        },
      ],
    });
    expect(rows).toEqual([
      {
        table: 'dips',
        values: expect.objectContaining({
          tank_id: TANK,
          purpose: 'delivery_before',
          dip_mm: 1000,
          trading_day: '2026-12-28',
        }),
      },
    ]);
    expect(store.snapshot.draft).toMatchObject({
      waybillNo: 'WB-001',
      startedAt: '2026-12-28T09:00:00.000Z',
      tanks: [{ tankId: TANK, beforeDipId: uuid(50), beforeMilli: '10000000' }],
    });
  });

  it('WET-03 WET-04 the delivery row is one the server takes, and the draft goes', async () => {
    const store = memoryWetStockStore(snapshotWith(draft));
    const rows: { table: string; values: Record<string, unknown> }[] = [];
    let next = 60;
    await confirmDelivery({
      save: async (table, values) => {
        rows.push({ table, values: values(new Date('2026-12-28T09:40:00Z')) });
        return uuid(next++);
      },
      store,
      tradingDayStart: '06:00',
      delivery: {
        draft,
        claimNote: 'Seal 2 broken',
        productCostPerUnitKobo: 85_050n,
        freightKobo: 1_500_000n,
        otherCostsKobo: null,
        receivedMilli: 19_900_000n,
        shortMilli: 100_000n,
      },
      after: [
        {
          tankId: TANK,
          dipMm: 2980,
          volumeMilli: 29_800_000n,
          meters: [
            { nozzleId: NOZZLE_A, before: '1000.00', after: '1100.00' },
            { nozzleId: NOZZLE_B, before: '2000.00', after: '2000.00' },
          ],
        },
      ],
    });
    expect(rows.map(({ table }) => table)).toEqual(['dips', 'deliveries']);
    expect(rows[0]!.values).toMatchObject({ purpose: 'delivery_after', dip_mm: 2980 });
    const delivery = rows[1]!.values;
    const parsed = deliveryUpload.safeParse(delivery);
    expect(parsed.error?.issues ?? []).toEqual([]);
    expect(parsed.data?.tanks).toEqual([
      {
        tank_id: TANK,
        before_dip_id: uuid(40),
        after_dip_id: uuid(60),
        nothing_sold: false,
        meters: [
          { nozzle_id: NOZZLE_A, before_meter: '1000.00', after_meter: '1100.00' },
          { nozzle_id: NOZZLE_B, before_meter: '2000.00', after_meter: '2000.00' },
        ],
      },
    ]);
    expect(delivery).toMatchObject({
      discharge_started_at: '2026-12-28T09:00:00.000Z',
      discharge_ended_at: '2026-12-28T09:40:00.000Z',
      received_milli: '19900000',
      short_milli: '100000',
      trading_day: '2026-12-28',
    });
    expect(store.snapshot.draft).toBeNull();
  });
});
