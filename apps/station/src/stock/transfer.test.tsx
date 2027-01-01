import { fireEvent, render, screen } from '@testing-library/react-native';
import { stockTransferArrivalUpload, stockTransferUpload } from '@dip-ledger/contracts';
import { checkWritable, SHOWN_UNTIL_SYNCED } from '../sync/writable';
import { expectTouchTargets } from '../testing/touch';
import { MessageHost } from '../ui';
import {
  EMPTY_STOCK,
  readStock,
  STOCK_WATCHED,
  type StockDb,
  type StockSnapshot,
  type TransferState,
} from './stock-store';
import {
  StockTransferScreen,
  stockArrivalRow,
  stockTransferRow,
  transfersArriving,
  type NewStockArrival,
  type NewStockTransfer,
} from './StockTransferScreen';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(3);
const ME = uuid(4);
const IKEJA = uuid(6);
const WATER = uuid(10);
const BREAD = uuid(11);
const INCOMING = uuid(40);
const LINE = uuid(41);

const incoming: TransferState = {
  id: INCOMING,
  direction: 'in',
  otherStation: 'Ikeja',
  note: 'For the weekend',
  sentAt: '2026-12-30T08:00:00.000Z',
  lines: [
    {
      id: LINE,
      productId: WATER,
      productName: 'Eva water 75cl',
      unit: 'bottle',
      quantityMilli: 24_000n,
    },
  ],
  arrived: false,
  pending: false,
};

const snapshot = (more: Partial<StockSnapshot> = {}): StockSnapshot => ({
  ...EMPTY_STOCK,
  stationId: STATION,
  destinations: [{ id: IKEJA, name: 'Ikeja' }],
  items: [
    {
      id: BREAD,
      name: 'Agege bread',
      unit: 'loaf',
      trackExpiry: false,
      sku: null,
      barcodes: [],
      units: [{ id: null, name: 'loaf', factorMilli: 1000n }],
    },
    {
      id: WATER,
      name: 'Eva water 75cl',
      unit: 'bottle',
      trackExpiry: false,
      sku: null,
      barcodes: [],
      units: [{ id: null, name: 'bottle', factorMilli: 1000n }],
    },
  ],
  ...more,
});

async function transferScreen(given: StockSnapshot) {
  const sent: NewStockTransfer[] = [];
  const arrived: NewStockArrival[] = [];
  await render(
    <>
      <StockTransferScreen
        snapshot={given}
        onSend={async (each) => {
          sent.push(each);
        }}
        onArrive={async (each) => {
          arrived.push(each);
        }}
        onBack={() => undefined}
      />
      <MessageHost />
    </>,
  );
  return { sent, arrived };
}
/** NFR-16: before each press, every control on the screen is 48 dp or more. */
const press = (name: string) => {
  expectTouchTargets();
  return fireEvent.press(screen.getByRole('button', { name }));
};

describe('shop stock between stations on the phone', () => {
  it('INV-10 sends stock to another station offline, item by item in base units', async () => {
    const { sent } = await transferScreen(snapshot());
    expect(screen.getByText('Nothing is on the way to this station.')).toBeTruthy();
    await press('Send stock to another station');
    await fireEvent.changeText(screen.getByLabelText('Find an item to send'), 'bread');
    await press('Agege bread');
    await fireEvent.changeText(screen.getByLabelText('How many loaves?'), '12');
    await fireEvent.changeText(screen.getByLabelText('Note (optional)'), 'Ikeja ran out');
    await press('Send the stock');
    // The only other station is chosen for the storekeeper.
    expect(sent).toEqual([
      {
        toStationId: IKEJA,
        note: 'Ikeja ran out',
        lines: [{ productId: BREAD, quantityMilli: 12_000n }],
      },
    ]);
  });

  it('INV-10 finds an item to send by its SKU or barcode, and shows the SKU', async () => {
    const { sent } = await transferScreen(
      snapshot({
        items: snapshot().items.map((item) =>
          item.id === BREAD ? { ...item, sku: 'AGG-1', barcodes: ['6150000000017'] } : item,
        ),
      }),
    );
    await press('Send stock to another station');
    await fireEvent.changeText(screen.getByLabelText('Find an item to send'), 'agg');
    expect(screen.queryByRole('button', { name: 'Eva water 75cl' })).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Find an item to send'), '6150000000017');
    await press('Agege bread · AGG-1');
    await fireEvent.changeText(screen.getByLabelText('How many loaves?'), '3');
    await press('Send the stock');
    expect(sent).toEqual([
      { toStationId: IKEJA, note: '', lines: [{ productId: BREAD, quantityMilli: 3_000n }] },
    ]);
  });

  it('INV-10 does not send a quantity that is not a positive number', async () => {
    const { sent } = await transferScreen(snapshot());
    await press('Send stock to another station');
    await fireEvent.changeText(screen.getByLabelText('Find an item to send'), 'water');
    await press('Eva water 75cl');
    await fireEvent.changeText(screen.getByLabelText('How many bottles?'), '0');
    expect(screen.getByText('Type how many, such as 12 or 1.5.')).toBeTruthy();
    await press('Send the stock');
    expect(sent).toEqual([]);
  });

  it('INV-10 records what arrived, and warns that a difference tells both managers', async () => {
    const { arrived } = await transferScreen(snapshot({ transfers: [incoming] }));
    expect(screen.getByText('From Ikeja')).toBeTruthy();
    await press('Record what arrived');
    expect(screen.getByText('Sent 24 bottles')).toBeTruthy();
    const field = screen.getByLabelText('How many bottles arrived?');
    expect(field.props.value).toBe('24');
    expect(
      screen.queryByText(
        'What arrived is not what was sent. The managers of both stations are told.',
      ),
    ).toBeNull();
    await fireEvent.changeText(field, '22');
    expect(
      screen.getByText(
        'What arrived is not what was sent. The managers of both stations are told.',
      ),
    ).toBeTruthy();
    await press('Save what arrived');
    expect(arrived).toEqual([
      { transferId: INCOMING, note: '', lines: [{ lineId: LINE, receivedMilli: 22_000n }] },
    ]);
  });

  it('INV-10 an arrival of more than was sent, or of nothing, is asked about once, then recorded', async () => {
    const { arrived } = await transferScreen(snapshot({ transfers: [incoming] }));
    await press('Record what arrived');
    await fireEvent.changeText(screen.getByLabelText('How many bottles arrived?'), '900');
    await press('Save what arrived');
    expect(arrived).toEqual([]);
    expect(screen.getByText('24 bottles was sent. Record 900 as arrived?')).toBeTruthy();
    await press('Change the figures');
    await fireEvent.changeText(screen.getByLabelText('How many bottles arrived?'), '0');
    await press('Save what arrived');
    expect(screen.getByText('24 bottles was sent. Record 0 as arrived?')).toBeTruthy();
    expect(arrived).toEqual([]);
    await press('Yes, record what arrived');
    expect(arrived).toEqual([
      { transferId: INCOMING, note: '', lines: [{ lineId: LINE, receivedMilli: 0n }] },
    ]);
  });

  it('INV-10 offers no arrival for goods already recorded, or sent from here', () => {
    const outgoing: TransferState = { ...incoming, id: uuid(42), direction: 'out' };
    expect(transfersArriving(snapshot({ transfers: [incoming, outgoing] }))).toEqual([incoming]);
    expect(transfersArriving(snapshot({ transfers: [{ ...incoming, arrived: true }] }))).toEqual(
      [],
    );
  });

  it('INV-10 saves the rows the server takes, with when they were made', () => {
    const row = stockTransferRow(
      { toStationId: IKEJA, note: '', lines: [{ productId: WATER, quantityMilli: 1_500n }] },
      ME,
    )(new Date('2026-12-30T09:15:00Z'));
    checkWritable('stock_transfers', row);
    const shown = SHOWN_UNTIL_SYNCED.stock_transfers ?? [];
    const sent = Object.fromEntries(Object.entries(row).filter(([key]) => !shown.includes(key)));
    expect(stockTransferUpload.parse(sent)).toEqual({
      to_station_id: IKEJA,
      note: null,
      lines: [{ productId: WATER, quantityMilli: '1500' }],
    });

    const arrival = stockArrivalRow({
      transferId: INCOMING,
      note: 'Two broke',
      lines: [{ lineId: LINE, receivedMilli: 22_000n }],
    })(new Date('2026-12-30T10:00:00Z'));
    checkWritable('stock_transfer_arrivals', arrival);
    const arrivalShown = SHOWN_UNTIL_SYNCED.stock_transfer_arrivals ?? [];
    const sentArrival = Object.fromEntries(
      Object.entries(arrival).filter(([key]) => !arrivalShown.includes(key)),
    );
    expect(stockTransferArrivalUpload.parse(sentArrival)).toEqual({
      transfer_id: INCOMING,
      note: 'Two broke',
      lines: [{ lineId: LINE, receivedMilli: '22000' }],
    });
  });

  it('INV-10 reads goods on the way here and the phone’s own sending, and counts them as on the way', async () => {
    const db: StockDb = {
      getAll: async <T,>(sql: string) => {
        const from = [...sql.matchAll(/FROM (\w+)/g)]
          .map((match) => match[1]!)
          .find((name) => name !== 'ps_crud')!;
        const tables: Record<string, unknown[]> = {
          stations: [{ id: STATION }],
          products: [
            { id: WATER, name: 'Eva water 75cl', unit: 'bottle' },
            { id: BREAD, name: 'Agege bread', unit: 'loaf' },
          ],
          stock_transfers: [
            {
              id: INCOMING,
              station_id: IKEJA,
              to_station_id: STATION,
              from_name: 'Ikeja',
              to_name: 'Here',
              note: '',
              sent_at: '2026-12-30T08:00:00.000Z',
              lines: null,
              pending: 0,
            },
            {
              // This phone's own, not synced: no station yet, its lines in the row.
              id: uuid(43),
              station_id: null,
              to_station_id: IKEJA,
              from_name: null,
              to_name: 'Ikeja',
              note: '',
              sent_at: '2026-12-30T09:00:00.000Z',
              lines: JSON.stringify([{ productId: BREAD, quantityMilli: '5000' }]),
              pending: 1,
            },
          ],
          stock_transfer_lines: [
            { id: LINE, transfer_id: INCOMING, product_id: WATER, quantity_milli: '24000' },
          ],
        };
        return (tables[from] ?? []) as T[];
      },
      onChangeWithCallback: () => undefined,
    };
    const read = await readStock(db);
    expect(read.transfers).toEqual([
      expect.objectContaining({
        id: INCOMING,
        direction: 'in',
        otherStation: 'Ikeja',
        arrived: false,
        lines: [
          expect.objectContaining({
            id: LINE,
            productName: 'Eva water 75cl',
            quantityMilli: 24_000n,
          }),
        ],
      }),
      expect.objectContaining({
        id: uuid(43),
        direction: 'out',
        otherStation: 'Ikeja',
        pending: true,
        lines: [
          expect.objectContaining({ id: null, productName: 'Agege bread', quantityMilli: 5_000n }),
        ],
      }),
    ]);
    for (const table of ['stock_transfers', 'stock_transfer_lines', 'stock_transfer_arrivals'])
      expect(STOCK_WATCHED).toContain(table);
  });
});
