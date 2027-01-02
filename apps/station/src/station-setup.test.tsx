import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { PriceRecord } from '@dip-ledger/domain';
import { FuelPriceBoard } from './FuelPriceBoard';
import { PumpsScreen } from './screens/PumpsScreen';
import { SecureRandomUnavailableError } from './sync/ids';
import type { FuelPrices, PumpState } from './sync/local-sync';
import { fuelPrices, pumpStates, syncedTime } from './sync/station-setup';
import { expectTouchTargets } from './testing/touch';

/** NFR-16: before each press, every control on the screen is 48 dp or more. */
const tap = (control: Parameters<typeof fireEvent.press>[0]) => {
  expectTouchTargets();
  return fireEvent.press(control);
};

const NOW = Date.parse('2026-12-19T09:00:00.000Z');
const HOUR = 3_600_000;
const price = (kobo: bigint, stationId: string | null, hours: number, endsIn?: number) =>
  ({
    productId: 'pms',
    stationId,
    priceKobo: kobo,
    effectiveAt: new Date(NOW + hours * HOUR),
    endsAt: endsIn === undefined ? null : new Date(NOW + endsIn * HOUR),
  }) satisfies PriceRecord;
const pms = (...prices: PriceRecord[]): FuelPrices[] => [
  { productId: 'pms', name: 'PMS (petrol)', unit: 'litre', prices },
];

describe('SET-11 prices on the device', () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => jest.useRealTimers());

  it('SET-11 shows a banner for a pending price and switches at its time, without a connection', async () => {
    const fuel = pms(price(95_000n, null, -24), price(99_050n, null, 2));
    await render(<FuelPriceBoard fuel={fuel} stationId="s-1" clockOffsetMs={0} />);
    expect(screen.getByLabelText('PMS (petrol) ₦950.00 / litre')).toBeTruthy();
    expect(screen.getByText(/^PMS \(petrol\) changes to ₦990\.50 at /)).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(2 * HOUR);
    });
    expect(screen.getByLabelText('PMS (petrol) ₦990.50 / litre')).toBeTruthy();
    expect(screen.queryByText(/changes to/)).toBeNull();
  });

  it('SET-11 the switch follows server time, not a wrong device clock', async () => {
    // The device is an hour behind the server, so the price is already due.
    const fuel = pms(price(95_000n, null, -24), price(99_000n, null, 0.5));
    await render(<FuelPriceBoard fuel={fuel} stationId="s-1" clockOffsetMs={HOUR} />);
    expect(screen.getByLabelText('PMS (petrol) ₦990.00 / litre')).toBeTruthy();
  });

  it('SET-10 returns to the company price when the station price ends', async () => {
    const fuel = pms(price(95_000n, null, -24), price(97_000n, 's-1', -1, 1));
    await render(<FuelPriceBoard fuel={fuel} stationId="s-1" clockOffsetMs={null} />);
    expect(screen.getByLabelText('PMS (petrol) ₦970.00 / litre')).toBeTruthy();
    expect(screen.getByText(/changes to ₦950\.00/)).toBeTruthy();
    await act(async () => {
      jest.advanceTimersByTime(HOUR);
    });
    expect(screen.getByLabelText('PMS (petrol) ₦950.00 / litre')).toBeTruthy();
  });

  it('SET-10 shows nothing before any price is set', async () => {
    const fuel = pms();
    await render(<FuelPriceBoard fuel={fuel} stationId="s-1" clockOffsetMs={0} />);
    expect(screen.queryByText('Fuel prices now')).toBeNull();
  });
});

describe('SET-S4 pumps on the device', () => {
  const pump: PumpState = {
    id: 'p-1',
    name: 'Pump 1',
    nozzles: ['A', 'B'],
    outOfService: false,
    reason: null,
  };

  it('SET-S4 a manager takes a pump out of service, only with a reason', async () => {
    const onChange = jest.fn(async () => undefined);
    await render(<PumpsScreen pumps={[pump]} mayChange onChange={onChange} onBack={jest.fn()} />);
    await tap(screen.getByRole('button', { name: 'Take Pump 1 out of service' }));
    await tap(screen.getByRole('button', { name: 'Take out of service' }));
    expect(onChange).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('Reason'), ' Leaking hose ');
    await tap(screen.getByRole('button', { name: 'Take out of service' }));
    expect(onChange).toHaveBeenCalledWith(pump, true, 'Leaking hose');
  });

  it('SET-06 SET-S4 puts a pump back, only with a reason, and shows why when nothing could be saved', async () => {
    const out = { ...pump, outOfService: true, reason: 'Leaking hose' };
    const failure = new SecureRandomUnavailableError();
    const onChange = jest.fn(async () => {
      throw failure;
    });
    await render(<PumpsScreen pumps={[out]} mayChange onChange={onChange} onBack={jest.fn()} />);
    expect(screen.getByText('Out of service: Leaking hose')).toBeTruthy();
    await tap(screen.getByRole('button', { name: 'Put Pump 1 back in service' }));
    await tap(screen.getByRole('button', { name: 'Put back in service' }));
    expect(onChange).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Hose replaced');
    await tap(screen.getByRole('button', { name: 'Put back in service' }));
    expect(onChange).toHaveBeenCalledWith(out, false, 'Hose replaced');
    expect(await screen.findByText(failure.message)).toBeTruthy();
  });

  it('SET-S4 someone without the permission only sees the state', async () => {
    await render(
      <PumpsScreen pumps={[pump]} mayChange={false} onChange={jest.fn()} onBack={jest.fn()} />,
    );
    expect(screen.getByText('Working')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take Pump 1 out of service' })).toBeNull();
  });
});

describe('synced rows', () => {
  it('SET-06 a change still waiting to upload already shows, the newest one winning', () => {
    const row = { id: 'p', name: 'Pump 1', out_of_service_at: null, out_of_service_reason: null };
    const event = (out: number, reason: string | null) => ({
      pump_id: 'p',
      out_of_service: out,
      reason,
    });
    expect(pumpStates([row], [{ pump_id: 'p', name: 'A' }], [event(1, 'Broken')])).toEqual([
      { id: 'p', name: 'Pump 1', nozzles: ['A'], outOfService: true, reason: 'Broken' },
    ]);
    expect(pumpStates([row], [], [event(1, 'Broken'), event(0, null)])[0]).toMatchObject({
      outOfService: false,
      reason: null,
    });
  });

  it('BR-NUM-01 reads amounts as whole kobo and times as the server sent them', () => {
    const [fuel] = fuelPrices(
      [{ id: 'pms', name: 'PMS', unit: 'litre' }],
      [
        {
          product_id: 'pms',
          station_id: null,
          price_kobo: '9007199254740993',
          effective_at: '2026-12-19 09:00:00.123Z',
          ends_at: null,
        },
      ],
    );
    expect(fuel!.prices[0]!.priceKobo).toBe(9007199254740993n);
    expect(fuel!.prices[0]!.effectiveAt.toISOString()).toBe('2026-12-19T09:00:00.123Z');
    expect(syncedTime('2026-12-19T09:00:00Z').getTime()).toBe(NOW);
  });
});
