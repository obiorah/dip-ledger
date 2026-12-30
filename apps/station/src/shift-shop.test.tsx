import { render, screen } from '@testing-library/react-native';
import { ShiftScreen } from './screens/ShiftScreen';
import type { NozzleState, ShiftState } from './sync/shifts';

const NOZZLE: NozzleState = {
  id: 'nozzle-1',
  label: 'Pump 1 A',
  pumpName: 'Pump 1',
  productId: 'pms',
  productName: 'PMS',
  unit: 'litre',
  meterReading: '1000.00',
  outOfService: false,
};

const shift: ShiftState = {
  id: 'shift-1',
  status: 'open',
  attendantId: 'attendant-1',
  attendantName: 'Musa Bello',
  attendantRole: 'attendant',
  mode: 'per_transaction',
  openedAt: new Date('2026-12-28T07:00:00Z'),
  nozzleIds: [NOZZLE.id],
  openingMeters: { [NOZZLE.id]: '1000.00' },
  counts: [],
  sales: [1, 2, 3, 4].map((n) => ({
    id: `sale-${n}`,
    nozzleId: NOZZLE.id,
    productId: 'pms',
    quantityMilli: 10_000n,
    amountKobo: 9_500_00n,
    method: 'cash' as const,
    reference: null,
    soldAt: new Date(`2026-12-28T0${7 + n}:00:00Z`),
    voided: null,
  })),
  readings: [],
  tests: [],
  resets: [],
};

const noop = () => undefined;

async function showShift(onShop?: () => void) {
  await render(
    <ShiftScreen
      shift={shift}
      nozzles={[NOZZLE]}
      step="someone_else"
      mayClose
      repriced
      onSales={noop}
      onReadings={noop}
      onShop={onShop}
      onClose={noop}
      onDecide={async () => undefined}
      onRecount={noop}
      onBack={noop}
    />,
  );
}

/** The screen's words in the order they are drawn. */
const order = () =>
  screen
    .getAllByText(/./)
    .map((node) => node.props.children)
    .filter((text): text is string => typeof text === 'string');

describe('POS-12 the open shift screen', () => {
  it('POS-12 "Sell shop items" comes right under the shift’s takings, before its sales and meters', async () => {
    await showShift(noop);
    const words = order();
    const shop = words.indexOf('Sell shop items');
    expect(shop).toBeGreaterThan(-1);
    expect(shop).toBeLessThan(words.indexOf('Last sales'));
    expect(shop).toBeLessThan(words.findIndex((each) => /^See all|^See sales/.test(each)));
    expect(shop).toBeLessThan(words.indexOf('Meters'));
  });

  it('POS-12 no other button is lost when the shop button moves', async () => {
    await showShift(noop);
    for (const name of [
      'Sell shop items',
      'See all 4 sales',
      'Meters at the price change',
      'Close shift',
    ])
      expect(screen.getByRole('button', { name })).toBeTruthy();
  });

  it('POS-12 someone else’s shift has no shop button', async () => {
    await showShift(undefined);
    expect(screen.queryByText('Sell shop items')).toBeNull();
  });
});
