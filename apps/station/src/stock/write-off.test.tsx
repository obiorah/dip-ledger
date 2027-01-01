import { Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { stockWriteOffUpload } from '@dip-ledger/contracts';
import type { PhotoCameraComponent } from '../photos/PhotoCamera';
import { checkWritable, SHOWN_UNTIL_SYNCED } from '../sync/writable';
import { expectTouchTargets } from '../testing/touch';
import { MessageHost } from '../ui';
import {
  EMPTY_STOCK,
  readStock,
  STOCK_WATCHED,
  type StockDb,
  type StockSnapshot,
} from './stock-store';
import { WriteOffScreen, writeOffRow, type NewWriteOff } from './WriteOffScreen';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(3);
const ME = uuid(4);
const WATER = uuid(10);
const BREAD = uuid(11);

const snapshot = (more: Partial<StockSnapshot> = {}): StockSnapshot => ({
  ...EMPTY_STOCK,
  stationId: STATION,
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

async function writeOffScreen(given: StockSnapshot, Camera?: PhotoCameraComponent) {
  const saved: NewWriteOff[] = [];
  await render(
    <>
      <WriteOffScreen
        snapshot={given}
        Camera={Camera}
        onSave={async (each) => {
          saved.push(each);
        }}
        onBack={() => undefined}
      />
      <MessageHost />
    </>,
  );
  return saved;
}
/** NFR-16: before each press, every control on the screen is 48 dp or more. */
const press = (name: string) => {
  expectTouchTargets();
  return fireEvent.press(screen.getByRole('button', { name }));
};

describe('writing off shop stock on the phone', () => {
  it('INV-07 lists what waits for approval or to be sent, without its value', async () => {
    await writeOffScreen(
      snapshot({
        writeOffs: [
          {
            id: uuid(40),
            productName: 'Eva water 75cl',
            unit: 'bottle',
            quantityMilli: 2_500n,
            reason: 'damaged',
            note: 'Dropped',
            status: 'pending_approval',
            requestedAt: '2026-12-30T08:00:00.000Z',
            requestedBy: ME,
            pending: false,
          },
          {
            id: uuid(41),
            productName: 'Agege bread',
            unit: 'loaf',
            quantityMilli: 3_000n,
            reason: 'internal_use',
            note: '',
            status: null,
            requestedAt: '2026-12-30T09:00:00.000Z',
            requestedBy: ME,
            pending: true,
          },
        ],
      }),
    );
    expect(screen.getByText('2.5 bottles · Damaged')).toBeTruthy();
    expect(screen.getByText('Waits for approval')).toBeTruthy();
    expect(screen.getByText('3 loaves · Used at the station')).toBeTruthy();
    expect(screen.getByText('Not sent yet')).toBeTruthy();
    expect(screen.queryByText(/₦/)).toBeNull();
  });

  it('INV-07 asks the item, how many in its base unit and the reason; “Other” needs a note', async () => {
    const saved = await writeOffScreen(snapshot());
    await press('Write off stock');
    await fireEvent.changeText(screen.getByLabelText('Find the item'), 'eva');
    expect(screen.queryByRole('button', { name: 'Agege bread' })).toBeNull();
    await press('Eva water 75cl');
    await fireEvent.changeText(screen.getByLabelText('How many bottles?'), '0');
    expect(screen.getByText('Type how many, such as 2 or 0.5.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('How many bottles?'), '2');
    await fireEvent.press(screen.getByText('Other'));
    await press('Save the write-off');
    expect(saved).toEqual([]);
    await fireEvent.changeText(screen.getByLabelText('Say what happened'), 'Rats in the store');
    await press('Save the write-off');
    expect(saved).toEqual([
      {
        productId: WATER,
        quantityMilli: 2_000n,
        reason: 'other',
        note: 'Rats in the store',
        photo: null,
      },
    ]);
    expect(screen.getByText('Write-off saved. It is sent when the phone is online.')).toBeTruthy();
  });

  it('INV-07 takes an optional photo of the goods and saves it with the write-off', async () => {
    const taken = { content: '/9j/4AAQSkZJRg==', sizeBytes: 10 };
    const Camera: PhotoCameraComponent = ({ title, onTaken }) => (
      <>
        <Text>{title}</Text>
        <Text onPress={() => onTaken(taken)}>Snap</Text>
      </>
    );
    const saved = await writeOffScreen(snapshot(), Camera);
    await press('Write off stock');
    await press('Agege bread');
    await fireEvent.changeText(screen.getByLabelText('How many loaves?'), '4');
    await fireEvent.press(screen.getByText('Expired'));
    await press('Add a photo of the goods');
    await fireEvent.press(screen.getByText('Snap'));
    await press('Save the write-off');
    expect(saved).toEqual([
      expect.objectContaining({ productId: BREAD, reason: 'expired', photo: taken }),
    ]);
  });

  it('INV-07 saves the row the server takes, with when it was made', () => {
    const row = writeOffRow(
      { productId: WATER, quantityMilli: 1_500n, reason: 'damaged', note: '', photo: null },
      ME,
    )(new Date('2026-12-30T09:15:00Z'));
    checkWritable('stock_write_offs', row);
    expect(row).toEqual({
      product_id: WATER,
      quantity_milli: '1500',
      reason: 'damaged',
      note: '',
      requested_at: '2026-12-30T09:15:00.000Z',
      requested_by: ME,
    });
    const shown = SHOWN_UNTIL_SYNCED.stock_write_offs ?? [];
    const sent = Object.fromEntries(Object.entries(row).filter(([key]) => !shown.includes(key)));
    expect(stockWriteOffUpload.parse(sent)).toEqual({
      product_id: WATER,
      quantity_milli: '1500',
      reason: 'damaged',
      note: '',
    });
  });

  it('INV-07 reads the write-offs on the phone, the server’s and its own', async () => {
    const db: StockDb = {
      getAll: async <T,>(sql: string) => {
        const from = [...sql.matchAll(/FROM (\w+)/g)]
          .map((match) => match[1]!)
          .find((name) => name !== 'ps_crud')!;
        const tables: Record<string, unknown[]> = {
          stations: [{ id: STATION }],
          stock_write_offs: [
            {
              id: uuid(40),
              product_name: 'Eva water 75cl',
              unit: 'bottle',
              quantity_milli: '2000',
              reason: 'theft',
              note: '',
              status: 'pending_approval',
              requested_at: '2026-12-30T08:00:00.000Z',
              requested_by: ME,
              pending: 0,
            },
          ],
        };
        return (tables[from] ?? []) as T[];
      },
      onChangeWithCallback: () => undefined,
    };
    const read = await readStock(db);
    expect(read.writeOffs).toEqual([
      expect.objectContaining({
        id: uuid(40),
        quantityMilli: 2_000n,
        reason: 'theft',
        status: 'pending_approval',
        pending: false,
      }),
    ]);
    expect(STOCK_WATCHED).toContain('stock_write_offs');
  });

  // Many items can share a name, as in the demo shop: the till finds them by SKU, so the write-off does too.
  const twins = (): StockSnapshot['items'] =>
    [uuid(20), uuid(21)].map((id, at) => ({
      id,
      name: 'Biscuits size 1',
      unit: 'piece',
      trackExpiry: false,
      units: [{ id: null, name: 'piece', factorMilli: 1000n }],
      sku: `DEMO-000${at + 4}`,
      barcodes: [`20000000000${at + 4}`],
    }));

  it('INV-07 finds one of several items of one name by its SKU or barcode, and shows the SKU', async () => {
    const saved = await writeOffScreen(snapshot({ items: twins() }));
    await press('Write off stock');
    await fireEvent.changeText(screen.getByLabelText('Find the item'), 'Biscuits');
    expect(screen.getByRole('button', { name: 'Biscuits size 1 · DEMO-0004' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Biscuits size 1 · DEMO-0005' })).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Find the item'), 'demo-0005');
    expect(screen.queryByRole('button', { name: 'Biscuits size 1 · DEMO-0004' })).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Find the item'), '200000000005');
    expect(screen.queryByRole('button', { name: 'Biscuits size 1 · DEMO-0004' })).toBeNull();
    await press('Biscuits size 1 · DEMO-0005');
    await fireEvent.changeText(screen.getByLabelText('How many pieces?'), '1');
    await fireEvent.press(screen.getByText('Damaged'));
    await press('Save the write-off');
    expect(saved).toEqual([
      { productId: uuid(21), quantityMilli: 1_000n, reason: 'damaged', note: '', photo: null },
    ]);
  });

  it('INV-07 reads each item’s SKU and barcodes on the phone', async () => {
    const db: StockDb = {
      getAll: async <T,>(sql: string) => {
        const from = [...sql.matchAll(/FROM (\w+)/g)]
          .map((match) => match[1]!)
          .find((name) => name !== 'ps_crud')!;
        const tables: Record<string, unknown[]> = {
          stations: [{ id: STATION }],
          products: [
            { id: BREAD, name: 'Agege bread', unit: 'loaf', sku: null, track_expiry: 0 },
            { id: WATER, name: 'Eva water 75cl', unit: 'bottle', sku: 'EVA-75', track_expiry: 0 },
          ],
          barcodes: [
            { product_id: WATER, code: '6151100000011' },
            { product_id: WATER, code: '6151100000028' },
          ],
        };
        return (tables[from] ?? []) as T[];
      },
      onChangeWithCallback: () => undefined,
    };
    const read = await readStock(db);
    expect(read.items).toEqual([
      expect.objectContaining({ id: BREAD, sku: null, barcodes: [] }),
      expect.objectContaining({
        id: WATER,
        sku: 'EVA-75',
        barcodes: ['6151100000011', '6151100000028'],
      }),
    ]);
  });
});
