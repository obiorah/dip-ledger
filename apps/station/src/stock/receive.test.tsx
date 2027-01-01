import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { goodsReceiptUpload, type RecentGoodsReceipts } from '@dip-ledger/contracts';
import { expectTouchTargets } from '../testing/touch';
import { MessageHost } from '../ui';
import { ReceiveScreen } from './ReceiveScreen';
import { leftToReceiveMilli, saveReceipt } from './receive-saves';
import {
  EMPTY_STOCK,
  readStock,
  type OrderLineState,
  type OrderState,
  type StockDb,
  type StockSnapshot,
} from './stock-store';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(3);
const SUPPLIER = uuid(5);
const OTHER_SUPPLIER = uuid(6);
const BREAD = uuid(10);
const WATER = uuid(11);
const YOGHURT = uuid(12);
const CRATE = uuid(20);
const ORDER = uuid(30);
const BREAD_LINE = uuid(31);
const WATER_LINE = uuid(32);

const breadLine: OrderLineState = {
  id: BREAD_LINE,
  productId: BREAD,
  productName: 'Bread',
  unitId: null,
  unitName: 'loaf',
  factorMilli: 1000n,
  quantityMilli: 100_000n,
  unitCostKobo: 25_000n,
  receivedBaseMilli: 0n,
};
const waterLine: OrderLineState = {
  id: WATER_LINE,
  productId: WATER,
  productName: 'Water 75cl',
  unitId: CRATE,
  unitName: 'pack of 12',
  factorMilli: 12_000n,
  quantityMilli: 10_000n,
  unitCostKobo: 240_000n,
  receivedBaseMilli: 0n,
};
const orderWith = (lines: OrderLineState[]): OrderState => ({
  id: ORDER,
  number: 'PO-00007',
  supplierId: SUPPLIER,
  supplierName: 'Chivita',
  status: 'sent',
  expectedOn: '2026-12-30',
  lines,
});

const snapshotWith = (
  orders: OrderState[] = [orderWith([breadLine, waterLine])],
): StockSnapshot => ({
  ...EMPTY_STOCK,
  stationId: STATION,
  suppliers: [
    { id: SUPPLIER, name: 'Chivita' },
    { id: OTHER_SUPPLIER, name: 'Dangote' },
  ],
  items: [
    {
      id: BREAD,
      name: 'Bread',
      unit: 'loaf',
      trackExpiry: false,
      sku: null,
      barcodes: [],
      units: [{ id: null, name: 'loaf', factorMilli: 1000n }],
    },
    {
      id: WATER,
      name: 'Water 75cl',
      unit: 'bottle',
      trackExpiry: false,
      sku: null,
      barcodes: [],
      units: [
        { id: null, name: 'bottle', factorMilli: 1000n },
        { id: CRATE, name: 'pack of 12', factorMilli: 12_000n },
      ],
    },
    {
      id: YOGHURT,
      name: 'Yoghurt',
      unit: 'cup',
      trackExpiry: true,
      sku: null,
      barcodes: [],
      units: [{ id: null, name: 'cup', factorMilli: 1000n }],
    },
  ],
  orders,
});

/** The screen, saving each receipt as the device's outbox would: the row as it goes up. */
async function receiveScreen(
  snapshot: StockSnapshot,
  serverReceipts?: () => Promise<RecentGoodsReceipts>,
) {
  const rows: Record<string, unknown>[] = [];
  await render(
    <>
      <ReceiveScreen
        snapshot={snapshot}
        onSave={async (receipt, orderLines) => {
          await saveReceipt({
            save: async (_table, values) => {
              rows.push(values(new Date('2026-12-29T09:00:00Z')));
              return uuid(99);
            },
            receipt,
            orderLines,
          });
          return rows.at(-1)!.status === 'pending_approval';
        }}
        serverReceipts={serverReceipts}
        onBack={() => undefined}
      />
      <MessageHost />
    </>,
  );
  return rows;
}

/** NFR-16: before each press, every control on the screen is 48 dp or more. */
const press = (name: string) => {
  expectTouchTargets();
  return fireEvent.press(screen.getByRole('button', { name }));
};
const linesOf = (row: Record<string, unknown>) => JSON.parse(row.lines as string) as unknown[];

describe('receiving the shop’s goods', () => {
  it('INV-03 receives an order as ordered, at the order’s price, with the cost said to include VAT', async () => {
    const rows = await receiveScreen(snapshotWith());
    expect(screen.getByText('PO-00007 · Chivita')).toBeTruthy();
    await press('Receive');
    expect(screen.getByText('Type the cost with VAT, as on the supplier’s invoice.')).toBeTruthy();
    // What is left defaults to the whole order, at its price.
    expect(screen.getByLabelText('Quantity received (loaf)').props.value).toBe('100');
    expect(screen.getByLabelText('Cost of one pack of 12 with VAT (₦)').props.value).toBe(
      '2400.00',
    );
    await fireEvent.changeText(
      screen.getByLabelText('Supplier invoice or delivery note number (optional)'),
      'INV-889',
    );
    await act(async () => press('Save the goods received'));

    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row).toMatchObject({
      supplier_id: SUPPLIER,
      order_id: ORDER,
      supplier_invoice_no: 'INV-889',
      status: 'posted',
      received_at: '2026-12-29T09:00:00.000Z',
    });
    expect(linesOf(row)).toEqual([
      {
        orderLineId: BREAD_LINE,
        productId: BREAD,
        unitId: null,
        quantityMilli: '100000',
        unitCostKobo: '25000',
        batchNo: null,
        expiresOn: null,
      },
      {
        orderLineId: WATER_LINE,
        productId: WATER,
        unitId: CRATE,
        quantityMilli: '10000',
        unitCostKobo: '240000',
        batchNo: null,
        expiresOn: null,
      },
    ]);
    // The server takes it as it is.
    // The phone's own columns (status, received_at) are not sent.
    const sent = Object.fromEntries(
      Object.entries(row).filter(([key]) => key !== 'status' && key !== 'received_at'),
    );
    expect(goodsReceiptUpload.safeParse(sent).success).toBe(true);
    expect(screen.getByText('Goods received saved.')).toBeTruthy();
  });

  it('INV-03 an order card counts its items: 1 item, 2 items', async () => {
    await receiveScreen(
      snapshotWith([
        orderWith([breadLine, waterLine]),
        { ...orderWith([breadLine]), id: uuid(40) },
      ]),
    );
    expect(screen.getByText('2 items')).toBeTruthy();
    expect(screen.getByText('1 item')).toBeTruthy();
    expect(screen.queryByText('1 items')).toBeNull();
  });

  it('INV-03 a part delivery leaves the rest to receive; an emptied line is not received', async () => {
    const rows = await receiveScreen(
      snapshotWith([orderWith([{ ...breadLine, receivedBaseMilli: 55_000n }, waterLine])]),
    );
    await press('Receive');
    expect(screen.getByText('Received so far')).toBeTruthy();
    expect(screen.getByLabelText('Quantity received (loaf)').props.value).toBe('45');
    await fireEvent.changeText(screen.getByLabelText('Quantity received (pack of 12)'), '');
    await act(async () => press('Save the goods received'));
    expect(linesOf(rows[0]!)).toHaveLength(1);
  });

  it('INV-04 BR-MRT-01 more than 10% above the order, with what came before, waits on the premises', async () => {
    const rows = await receiveScreen(
      snapshotWith([orderWith([{ ...breadLine, receivedBaseMilli: 55_000n }])]),
    );
    await press('Receive');
    // 55 + 55 = 110 of 100: exactly 10% needs no approval.
    await fireEvent.changeText(screen.getByLabelText('Quantity received (loaf)'), '55');
    expect(screen.queryByText(/stay on the premises/)).toBeNull();
    // 55 + 56 is above it.
    await fireEvent.changeText(screen.getByLabelText('Quantity received (loaf)'), '56');
    expect(
      screen.getByText(
        'This delivery is more than 10% above the order. The goods stay on the premises, not in stock, until a manager approves them.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText('More than 10% above the order: this item waits for approval.'),
    ).toBeTruthy();
    await act(async () => press('Save the goods received'));
    expect(rows[0]).toMatchObject({ status: 'pending_approval' });
    expect(
      screen.getByText('Goods received saved. They wait for a manager’s approval.'),
    ).toBeTruthy();
  });

  it('INV-04 INV-09 one delivery with two expiry dates: another part of the line, checked on their sum', async () => {
    const yoghurtLine: OrderLineState = {
      ...breadLine,
      id: uuid(33),
      productId: YOGHURT,
      productName: 'Yoghurt',
      unitName: 'cup',
      unitCostKobo: 30_000n,
    };
    const rows = await receiveScreen(snapshotWith([orderWith([yoghurtLine])]));
    await press('Receive');
    await fireEvent.changeText(screen.getByLabelText('Quantity received (cup)'), '60');
    await fireEvent.changeText(screen.getByLabelText('Expiry date (YYYY-MM-DD)'), '2027-01-04');
    await press('Add another expiry date');
    const quantities = screen.getAllByLabelText('Quantity received (cup)');
    expect(quantities).toHaveLength(2);
    await fireEvent.changeText(quantities[1]!, '51');
    await fireEvent.changeText(
      screen.getAllByLabelText('Expiry date (YYYY-MM-DD)')[1]!,
      '2027-01-06',
    );
    // 60 + 51 = 111 of 100: the second part takes the line above 10%.
    expect(screen.getByText(/stay on the premises/)).toBeTruthy();
    await fireEvent.changeText(screen.getAllByLabelText('Quantity received (cup)')[1]!, '50');
    expect(screen.queryByText(/stay on the premises/)).toBeNull();
    await act(async () => press('Save the goods received'));
    expect(rows[0]).toMatchObject({ status: 'posted' });
    expect(linesOf(rows[0]!)).toMatchObject([
      { orderLineId: uuid(33), quantityMilli: '60000', expiresOn: '2027-01-04' },
      { orderLineId: uuid(33), quantityMilli: '50000', expiresOn: '2027-01-06' },
    ]);
  });

  it('INV-04 the second expiry card shows what is left after the other cards of the same order line', async () => {
    const yoghurtLine: OrderLineState = {
      ...breadLine,
      id: uuid(33),
      productId: YOGHURT,
      productName: 'Yoghurt',
      unitName: 'cup',
      unitCostKobo: 30_000n,
      receivedBaseMilli: 10_000n,
    };
    await receiveScreen(snapshotWith([orderWith([yoghurtLine])]));
    await press('Receive');
    // 100 ordered, 10 came before: the first card offers the 90 left.
    await fireEvent.changeText(screen.getByLabelText('Quantity received (cup)'), '60');
    await press('Add another expiry date');
    expect(screen.getByText('90 cups')).toBeTruthy();
    expect(screen.getByText('30 cups')).toBeTruthy();
    await fireEvent.changeText(screen.getAllByLabelText('Quantity received (cup)')[1]!, '29');
    expect(screen.getByText('61 cups')).toBeTruthy();
    expect(screen.getByText('30 cups')).toBeTruthy();
    // More than is left on the others: never below zero.
    await fireEvent.changeText(screen.getAllByLabelText('Quantity received (cup)')[1]!, '95');
    expect(screen.getByText('0 cups')).toBeTruthy();
  });

  it('INV-03 received lately: online, the station’s receipts from the server with this phone’s unsent ones', async () => {
    const snapshot: StockSnapshot = {
      ...snapshotWith([]),
      receipts: [
        {
          id: uuid(70),
          supplierName: 'Chivita',
          orderNumber: null,
          status: 'posted',
          receivedAt: '2026-12-31T10:00:00.000Z',
          lineCount: 1,
          pending: true,
        },
      ],
    };
    await receiveScreen(snapshot, async () => ({
      receipts: [
        {
          id: uuid(71),
          supplierName: 'Dangote',
          orderNumber: 'PO-00003',
          status: 'posted',
          receivedAt: '2026-12-30T08:00:00.000Z',
          lineCount: 2,
        },
      ],
    }));
    expect(await screen.findByText('Dangote · PO-00003')).toBeTruthy();
    expect(screen.getByText('Chivita · No order')).toBeTruthy();
    expect(screen.getByText('Not sent yet')).toBeTruthy();
    expect(screen.queryByText('Older receipts need a connection.')).toBeNull();
  });

  it('INV-03 received lately: offline, what is on the device, and older receipts need a connection', async () => {
    await receiveScreen(snapshotWith([]));
    expect(screen.getByText('Nothing received yet.')).toBeTruthy();
    expect(screen.getByText('Older receipts need a connection.')).toBeTruthy();
  });

  it('INV-04 a cost more than 10% above the order’s price waits too; exactly 10% does not', async () => {
    await receiveScreen(snapshotWith([orderWith([breadLine])]));
    await press('Receive');
    await fireEvent.changeText(screen.getByLabelText('Cost of one loaf with VAT (₦)'), '275');
    expect(screen.queryByText(/stay on the premises/)).toBeNull();
    await fireEvent.changeText(screen.getByLabelText('Cost of one loaf with VAT (₦)'), '275.01');
    expect(screen.getByText(/stay on the premises/)).toBeTruthy();
  });

  it('INV-03 INV-09 goods without an order: a supplier, items found by name, a pack, and an expiry date', async () => {
    const rows = await receiveScreen(snapshotWith([]));
    expect(screen.getByText('No order is waiting for goods at this station.')).toBeTruthy();
    await press('Goods without an order');
    expect(screen.getByRole('button', { name: 'Save the goods received' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('radio', { name: 'Dangote' }));
    await fireEvent.changeText(screen.getByLabelText('Find an item'), 'wat');
    await press('Add Water 75cl');
    await fireEvent.press(screen.getByRole('radio', { name: 'pack of 12' }));
    await fireEvent.changeText(screen.getByLabelText('Quantity received (pack of 12)'), '2');
    await fireEvent.changeText(
      screen.getByLabelText('Cost of one pack of 12 with VAT (₦)'),
      '2,350',
    );
    await fireEvent.changeText(screen.getByLabelText('Find an item'), 'yog');
    await press('Add Yoghurt');
    await fireEvent.changeText(screen.getByLabelText('Quantity received (cup)'), '24');
    await fireEvent.changeText(screen.getByLabelText('Cost of one cup with VAT (₦)'), '300');
    // INV-09: an item that tracks expiry needs its date.
    expect(
      screen.getByText('Type the expiry date as YYYY-MM-DD, such as 2027-03-31.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save the goods received' })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Batch number (optional)'), 'B-12');
    await fireEvent.changeText(screen.getByLabelText('Expiry date (YYYY-MM-DD)'), '2027-01-15');
    await act(async () => press('Save the goods received'));

    expect(rows[0]).toMatchObject({
      supplier_id: OTHER_SUPPLIER,
      order_id: null,
      status: 'posted',
    });
    expect(linesOf(rows[0]!)).toEqual([
      {
        orderLineId: null,
        productId: WATER,
        unitId: CRATE,
        quantityMilli: '2000',
        unitCostKobo: '235000',
        batchNo: null,
        expiresOn: null,
      },
      {
        orderLineId: null,
        productId: YOGHURT,
        unitId: null,
        quantityMilli: '24000',
        unitCostKobo: '30000',
        batchNo: 'B-12',
        expiresOn: '2027-01-15',
      },
    ]);
  });

  it('INV-03 goods without an order: an item is found by its SKU or barcode too, and shows its SKU', async () => {
    const base = snapshotWith([]);
    await receiveScreen({
      ...base,
      items: base.items.map((item) =>
        item.name === 'Water 75cl' ? { ...item, sku: 'WAT-75', barcodes: ['6151000000010'] } : item,
      ),
    });
    await press('Goods without an order');
    await fireEvent.changeText(screen.getByLabelText('Find an item'), 'wat-7');
    expect(screen.getByRole('button', { name: 'Add Water 75cl · WAT-75' })).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Find an item'), '6151000000010');
    expect(screen.getByRole('button', { name: 'Add Water 75cl · WAT-75' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add Yoghurt' })).toBeNull();
  });

  it('INV-03 left to receive is in the line’s unit, rounded down, and never below zero', () => {
    expect(leftToReceiveMilli({ ...waterLine, receivedBaseMilli: 18_000n })).toBe(8_500n);
    expect(leftToReceiveMilli({ ...waterLine, receivedBaseMilli: 130_000n })).toBe(0n);
  });
});

/** Answers each query by the table it reads, as the device's SQLite would. */
function fakeDb(tables: Record<string, unknown[]>): StockDb {
  return {
    getAll: async <T,>(sql: string) => {
      // The first table read that is not the outbox (ps_crud only tells what is unsent).
      const from = [...sql.matchAll(/FROM (\w+)/g)]
        .map((match) => match[1]!)
        .find((name) => name !== 'ps_crud')!;
      return (tables[from] ?? []) as T[];
    },
    onChangeWithCallback: () => undefined,
  };
}

describe('the stock read from the device', () => {
  it('INV-04 counts the server’s lines and this phone’s unsent ones against the order, not rejected ones', async () => {
    const receipt = (id: number, status: string, lines: unknown[] | null) => ({
      id: uuid(id),
      supplier_name: 'Chivita',
      order_id: ORDER,
      order_no: 7,
      status,
      received_at: '2026-12-29T08:00:00.000Z',
      lines: lines ? JSON.stringify(lines) : null,
      pending: lines ? 1 : 0,
    });
    const snapshot = await readStock(
      fakeDb({
        stations: [{ id: STATION }],
        mart_suppliers: [{ id: SUPPLIER, name: 'Chivita' }],
        products: [{ id: WATER, name: 'Water 75cl', unit: 'bottle', track_expiry: 0 }],
        product_units: [
          { id: CRATE, product_id: WATER, name: 'pack of 12', factor_milli: '12000' },
        ],
        purchase_orders: [
          {
            id: ORDER,
            order_no: 7,
            supplier_id: SUPPLIER,
            supplier_name: 'Chivita',
            status: 'partly_received',
            expected_on: null,
          },
        ],
        purchase_order_lines: [
          {
            id: WATER_LINE,
            order_id: ORDER,
            product_id: WATER,
            product_name: 'Water 75cl',
            unit_id: CRATE,
            unit_name: 'pack of 12',
            factor_milli: '12000',
            quantity_milli: '10000',
            unit_cost_kobo: '240000',
          },
        ],
        goods_receipts: [
          receipt(40, 'posted', null),
          receipt(41, 'rejected', null),
          // This phone's, not yet sent: 2 packs.
          receipt(42, 'pending_approval', [
            {
              orderLineId: WATER_LINE,
              productId: WATER,
              unitId: CRATE,
              quantityMilli: '2000',
              unitCostKobo: '1',
              batchNo: null,
              expiresOn: null,
            },
          ]),
        ],
        goods_receipt_lines: [
          { receipt_id: uuid(40), order_line_id: WATER_LINE, base_quantity_milli: '60000' },
          { receipt_id: uuid(41), order_line_id: WATER_LINE, base_quantity_milli: '500000' },
        ],
      }),
    );
    expect(snapshot.stationId).toBe(STATION);
    expect(snapshot.orders[0]).toMatchObject({ number: 'PO-00007', supplierName: 'Chivita' });
    // 60 bottles posted + 24 waiting; the rejected 500 do not count.
    expect(snapshot.orders[0]!.lines[0]!.receivedBaseMilli).toBe(84_000n);
    expect(snapshot.items[0]!.units.map((unit) => unit.name)).toEqual(['bottle', 'pack of 12']);
    expect(snapshot.receipts.map((each) => [each.status, each.pending, each.lineCount])).toEqual([
      ['posted', false, 1],
      ['rejected', false, 1],
      ['pending_approval', true, 1],
    ]);
  });
});
