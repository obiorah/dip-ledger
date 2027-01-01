import { useEffect } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { stockCountEntryUpload } from '@dip-ledger/contracts';
import { checkWritable, SHOWN_UNTIL_SYNCED } from '../sync/writable';
import type { BarcodeCamera } from '../till/TillApp';
import { expectTouchTargets } from '../testing/touch';
import { MessageHost } from '../ui';
import { CountScreen, type NewCountEntry } from './CountScreen';
import { saveCountEntry } from './count-saves';
import {
  EMPTY_STOCK,
  readStock,
  type CountItemState,
  type CountState,
  type StockDb,
  type StockSnapshot,
} from './stock-store';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(3);
const ME = uuid(4);
const SOMEONE_ELSE = uuid(5);
const WATER = uuid(10);
const BREAD = uuid(11);
const SOAP = uuid(12);
const COUNT = uuid(30);
const OPENING = uuid(31);

const item = (
  productId: string,
  name: string,
  unit: string,
  more: Partial<CountItemState> = {},
) => ({
  productId,
  name,
  unit,
  barcodes: [],
  entries: [],
  waitingMilli: 0n,
  onTheWayMilli: 0n,
  ...more,
});
const entry = (countedBy: string, countedMilli: bigint, pending = false) => ({
  id: uuid(Number(countedMilli % 1000n) + 50),
  round: 1,
  countedMilli,
  countedAt: '2026-12-29T09:00:00.000Z',
  countedBy,
  unitCostKobo: null,
  pending,
});
const shelfCount: CountState = {
  id: COUNT,
  kind: 'cycle',
  opening: false,
  doubleCount: true,
  categoryName: 'Drinks',
  note: 'Shelf A',
  startedAt: '2026-12-29T08:00:00.000Z',
  items: [
    item(WATER, 'Water 75cl', 'bottle', {
      barcodes: ['6151100010012'],
      // The other counter's figure never reaches a phone; were it there, it is still not shown.
      entries: [entry(SOMEONE_ELSE, 30_000n), entry(ME, 22_000n, true)],
    }),
    item(BREAD, 'Bread', 'loaf', { entries: [entry(SOMEONE_ELSE, 8_000n)] }),
  ],
};
const openingCount: CountState = {
  id: OPENING,
  kind: 'full',
  opening: true,
  doubleCount: false,
  categoryName: null,
  note: null,
  startedAt: '2026-12-29T08:00:00.000Z',
  items: [item(SOAP, 'Soap', 'bar')],
};
const snapshotWith = (counts: CountState[]): StockSnapshot => ({
  ...EMPTY_STOCK,
  stationId: STATION,
  counts,
});

/** A camera that reads the code it is given at once. */
const cameraReading =
  (code: string): BarcodeCamera =>
  ({ onScanned }) => {
    useEffect(() => onScanned(code), [onScanned]);
    return null;
  };

async function countScreen(snapshot: StockSnapshot, Camera?: BarcodeCamera) {
  const saved: NewCountEntry[] = [];
  await render(
    <>
      <CountScreen
        snapshot={snapshot}
        userId={ME}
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
const press = (name: string, index = 0) => {
  expectTouchTargets();
  return fireEvent.press(screen.getAllByRole('button', { name })[index]!);
};

describe('counting the shop’s stock on the phone', () => {
  it('INV-05 INV-06 lists the open counts with the counter’s own progress, never another counter’s', async () => {
    await countScreen(snapshotWith([shelfCount, openingCount]));
    expect(screen.getByText('Count of Drinks')).toBeTruthy();
    expect(screen.getByText('Shelf A')).toBeTruthy();
    expect(screen.getByText('Two counters')).toBeTruthy();
    // Bread was counted by someone else only: it is still to count for this counter.
    expect(screen.getByText('1 of 2 items counted by you')).toBeTruthy();
    expect(screen.getByText('Full count')).toBeTruthy();
    expect(screen.getByText('Opening stock')).toBeTruthy();

    await press('Count');
    expect(screen.getByText(/You do not see what the books say/)).toBeTruthy();
    expect(screen.getByText('You counted 22 bottles')).toBeTruthy();
    expect(screen.getByText('Not sent yet')).toBeTruthy();
    expect(screen.getByText('Not counted yet')).toBeTruthy();
    expect(screen.queryByText(/30/)).toBeNull();
    expect(screen.queryByText(/\b8 loaf/)).toBeNull();
  });

  it('INV-06 a scanner’s code opens the item; what is typed is saved in its base unit', async () => {
    const saved = await countScreen(snapshotWith([shelfCount]));
    await press('Count');
    const find = screen.getByLabelText('Find an item by name or barcode');
    await fireEvent.changeText(find, '6151100010012');
    await fireEvent(find, 'submitEditing');
    expect(screen.getByText('You counted 22 bottles. What you type now replaces it.')).toBeTruthy();
    // No cost on a count that is not an opening one.
    expect(screen.queryByText(/Cost of one/)).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('How many bottles are there?'), '24');
    await act(async () => press('Save what I counted'));
    expect(saved).toEqual([
      { countId: COUNT, productId: WATER, countedMilli: 24_000n, unitCostKobo: null },
    ]);
    expect(screen.getByText('Saved: 24 bottles of Water 75cl.')).toBeTruthy();
  });

  it('INV-06 finds by name, counts none, and the camera says when an item is not in the count', async () => {
    const saved = await countScreen(snapshotWith([shelfCount]), cameraReading('0000000000000'));
    await press('Count');
    await press('Scan a barcode');
    expect(screen.getByText('That item is not in this count.')).toBeTruthy();

    await press('Show only items not counted yet');
    expect(screen.queryByText('Water 75cl')).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Find an item by name or barcode'), 'bre');
    await press('Count');
    const field = screen.getByLabelText('How many loaves are there?');
    await fireEvent.changeText(field, 'two');
    expect(screen.getByText('Type what you counted, such as 12 or 0.')).toBeTruthy();
    await fireEvent.changeText(field, '0');
    await act(async () => press('Save what I counted'));
    expect(saved[0]).toMatchObject({ productId: BREAD, countedMilli: 0n });
  });

  it('INV-05 an opening count asks the cost with VAT, which may be left empty (“Cost missing”)', async () => {
    const saved = await countScreen(snapshotWith([openingCount]));
    await press('Count');
    await press('Count');
    expect(screen.getByText(/Type the cost with VAT/)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('How many bars are there?'), '30');
    const cost = screen.getByLabelText('Cost of one bar with VAT (₦), if you know it');
    await fireEvent.changeText(cost, 'cheap');
    expect(
      screen.getByText('Type the cost in naira, such as 2400, or leave it empty.'),
    ).toBeTruthy();
    await fireEvent.changeText(cost, '450');
    await act(async () => press('Save what I counted'));
    expect(saved[0]).toEqual({
      countId: OPENING,
      productId: SOAP,
      countedMilli: 30_000n,
      unitCostKobo: 45_000n,
    });
  });

  it('INV-06 saves the row the server takes, with when it was typed', async () => {
    const rows: Record<string, unknown>[] = [];
    await saveCountEntry({
      save: async (table, values) => {
        const row = values(new Date('2026-12-29T09:15:00Z'));
        checkWritable(table, row);
        rows.push(row);
        return uuid(99);
      },
      entry: { countId: COUNT, productId: WATER, countedMilli: 24_000n, unitCostKobo: null },
      userId: ME,
    });
    expect(rows[0]).toEqual({
      count_id: COUNT,
      product_id: WATER,
      round: 1,
      counted_milli: '24000',
      counted_at: '2026-12-29T09:15:00.000Z',
      unit_cost_kobo: null,
      counted_by: ME,
    });
    const shown = SHOWN_UNTIL_SYNCED.stock_count_entries ?? [];
    const sent = Object.fromEntries(
      Object.entries(rows[0]!).filter(([key]) => !shown.includes(key)),
    );
    expect(stockCountEntryUpload.parse(sent)).toMatchObject({ counted_milli: '24000', round: 1 });
  });
});

function fakeDb(tables: Record<string, unknown[]>): StockDb {
  return {
    getAll: async <T,>(sql: string) => {
      const from = [...sql.matchAll(/FROM (\w+)/g)]
        .map((match) => match[1]!)
        .find((name) => name !== 'ps_crud')!;
      return (tables[from] ?? []) as T[];
    },
    onChangeWithCallback: () => undefined,
  };
}

describe('goods waiting for approval during a count', () => {
  it('INV-10 tells the counter what is on the way from another station and not to count it', async () => {
    const coming: CountState = {
      ...shelfCount,
      items: [item(WATER, 'Water 75cl', 'bottle', { onTheWayMilli: 24_000n })],
    };
    await countScreen(snapshotWith([coming]));
    await press('Count');
    const warning =
      '24 bottles are on the way from another station. Do not count them: if they are here, record their arrival first.';
    expect(screen.getByText(warning)).toBeTruthy();
    await press('Count', 0);
    expect(screen.getByText(warning)).toBeTruthy();
  });

  it('INV-04 INV-05 tells the counter how many are waiting for approval and not to count them', async () => {
    const waiting: CountState = {
      ...shelfCount,
      items: [item(BREAD, 'Bread', 'loaf', { waitingMilli: 120_000n })],
    };
    await countScreen(snapshotWith([waiting]));
    await press('Count');
    // On the list, and on the item itself; the count stays blind.
    expect(
      screen.getByText('120 loaves are waiting for approval. Do not count them.'),
    ).toBeTruthy();
    await press('Count', 0);
    expect(
      screen.getByText('120 loaves are waiting for approval. Do not count them.'),
    ).toBeTruthy();
    expect(screen.getByLabelText('How many loaves are there?')).toBeTruthy();
  });

  it('INV-04 INV-05 reads what waits from the server’s lines, and from this phone’s receipt not yet synced', async () => {
    const snapshot = await readStock(
      fakeDb({
        stations: [{ id: STATION }],
        stock_counts: [
          {
            id: COUNT,
            kind: 'cycle',
            opening: 0,
            double_count: 0,
            category_name: null,
            note: null,
            started_at: '2026-12-29T08:00:00.000Z',
          },
        ],
        stock_count_items: [
          { count_id: COUNT, product_id: BREAD, name: 'Bread', unit: 'loaf' },
          { count_id: COUNT, product_id: WATER, name: 'Water 75cl', unit: 'bottle' },
        ],
        goods_receipts: [
          { id: uuid(70), lines: null },
          {
            id: uuid(71),
            lines: JSON.stringify([
              {
                orderLineId: null,
                productId: BREAD,
                unitId: null,
                quantityMilli: '20000',
                unitCostKobo: '90000',
                batchNo: null,
                expiresOn: null,
              },
            ]),
          },
        ],
        goods_receipt_lines: [
          { receipt_id: uuid(70), product_id: BREAD, base_quantity_milli: '100000' },
        ],
      }),
    );
    const [count] = snapshot.counts;
    expect(count!.items.map((each) => [each.name, each.waitingMilli])).toEqual([
      ['Bread', 120_000n],
      ['Water 75cl', 0n],
    ]);
  });
});

describe('the counts read from the device', () => {
  it('INV-05 INV-06 reads the open counts, their items with barcodes and the counter’s figures', async () => {
    const snapshot = await readStock(
      fakeDb({
        stations: [{ id: STATION }],
        stock_counts: [
          {
            id: COUNT,
            kind: 'cycle',
            opening: 0,
            double_count: 1,
            category_name: 'Drinks',
            note: 'Shelf A',
            started_at: '2026-12-29T08:00:00.000Z',
          },
        ],
        stock_count_items: [
          { count_id: COUNT, product_id: WATER, name: 'Water 75cl', unit: 'bottle' },
          { count_id: COUNT, product_id: BREAD, name: 'Bread', unit: 'loaf' },
        ],
        stock_count_entries: [
          {
            id: uuid(60),
            count_id: COUNT,
            product_id: WATER,
            round: 1,
            counted_milli: '22000',
            counted_at: '2026-12-29T09:00:00.000Z',
            counted_by: ME,
            unit_cost_kobo: null,
            pending: 1,
          },
        ],
        barcodes: [{ product_id: WATER, code: '6151100010012' }],
      }),
    );
    expect(snapshot.counts).toHaveLength(1);
    const [count] = snapshot.counts;
    expect(count).toMatchObject({ kind: 'cycle', doubleCount: true, categoryName: 'Drinks' });
    expect(count!.items.map((each) => [each.name, each.barcodes, each.entries.length])).toEqual([
      ['Water 75cl', ['6151100010012'], 1],
      ['Bread', [], 0],
    ]);
    expect(count!.items[0]!.entries[0]).toMatchObject({
      countedMilli: 22_000n,
      countedBy: ME,
      pending: true,
    });
  });
});
