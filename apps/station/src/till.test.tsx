import { useEffect } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { DEFAULT_VAT_RATE_BP, type PriceRecord } from '@dip-ledger/domain';
import type { StaffSession } from './api';
import type { SaveValues } from './sync/local-sync';
import { expectTouchTargets } from './testing/touch';
import { addItem, addPayment, cartTotals, EMPTY_CART, saleColumns, setQuantity } from './till/cart';
import { buildCatalogue, shelfPriceKobo, type ProductRow } from './till/catalogue';
import { BurstDetector, scannedCode } from './till/scanner';
import { memoryTillStore, type TillSnapshot, type TillState } from './till/till-store';
import { pageCount, pageOf, TillApp, type BarcodeCamera } from './till/TillApp';
import { MessageHost } from './ui';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(1);
const DEVICE = uuid(2);
const CASHIER = uuid(3);
const NOW = Date.parse('2026-12-28T09:00:00Z');

const device: RegisteredDevice = {
  tenantId: uuid(9),
  tenantName: 'Ebuka Energy',
  deviceId: DEVICE,
  deviceName: 'Till 1',
  stationId: STATION,
  stationName: 'Ikeja',
  credential: 'secret',
};

const cashier = (permissions: string[] = ['till.open', 'mart.sale.record']): StaffSession => ({
  token: 'token',
  expiresAt: '2026-12-28T17:00:00Z',
  userId: CASHIER,
  staffNumber: '0042',
  name: 'Ada Cashier',
  mustChangePin: false,
  idleMinutes: 5,
  permissions,
});

const WATER = uuid(10);
const BREAD = uuid(11);
const CRATE = uuid(12);
const products: ProductRow[] = [
  {
    id: WATER,
    name: 'Eva water 75cl',
    sku: 'EVA75',
    unit: 'bottle',
    vat_status: 'standard',
    forecourt: 0,
    archived_at: null,
  },
  {
    id: BREAD,
    name: 'Agege bread',
    sku: null,
    unit: 'loaf',
    vat_status: 'zero_rated',
    forecourt: 0,
    archived_at: null,
  },
];
const catalogue = buildCatalogue(
  products,
  [{ id: CRATE, product_id: WATER, name: 'pack of 12', factor_milli: 12_000, archived_at: null }],
  [
    { product_id: WATER, code: '6151100000011' },
    { product_id: BREAD, code: '6151100000028' },
  ],
);
const price = (
  productId: string,
  priceKobo: bigint,
  unitId: string | null = null,
): PriceRecord => ({
  productId,
  unitId,
  stationId: null,
  priceKobo,
  effectiveAt: new Date('2026-01-01T00:00:00Z'),
});
const prices = [price(WATER, 350_00n), price(BREAD, 1_200_00n)];

const openTill: TillState = {
  id: uuid(20),
  cashierId: CASHIER,
  cashierName: 'Ada Cashier',
  openingFloatKobo: 5_000_00n,
  status: 'open',
  openedAt: '2026-12-28T08:00:00Z',
  deviceId: DEVICE,
};

const snapshot = (more: Partial<TillSnapshot> = {}): Partial<TillSnapshot> => ({
  stationId: STATION,
  stationCode: 'IKJ',
  deviceCode: 3,
  vatRates: [],
  catalogue,
  prices,
  ...more,
});

function setUp({
  till = snapshot({ tills: [openTill] }),
  session = cashier(),
  lastSeq = 0,
  Camera,
}: {
  till?: Partial<TillSnapshot>;
  session?: StaffSession;
  lastSeq?: number;
  Camera?: BarcodeCamera;
} = {}) {
  const store = memoryTillStore(till, lastSeq);
  const saved: { table: string; values: Record<string, unknown> }[] = [];
  const save = async (table: string, values: SaveValues) => {
    const row = typeof values === 'function' ? values(new Date(NOW)) : values;
    saved.push({ table, values: row as Record<string, unknown> });
    return uuid(100 + saved.length);
  };
  return { store, saved, save, session, Camera };
}

async function show(props: ReturnType<typeof setUp>, onBack = () => {}) {
  await render(
    <>
      <TillApp
        store={props.store}
        save={props.save}
        device={device}
        session={props.session}
        clockOffsetMs={0}
        now={() => NOW}
        onBack={onBack}
        Camera={props.Camera}
      />
      <MessageHost />
    </>,
  );
}

/** A hardware scanner: the code in one quick burst, then Enter, into the hidden field. */
async function scan(code: string) {
  const field = screen.getByTestId('till-scanner', { includeHiddenElements: true });
  await act(() => fireEvent(field, 'change', { nativeEvent: { text: code } }));
  await act(() => fireEvent(field, 'submitEditing'));
}

async function press(name: string | RegExp) {
  expectTouchTargets();
  await act(() => fireEvent.press(screen.getByRole('button', { name })));
}

describe('till maths and parts', () => {
  it('POS-03 BR-MRT-02 a pack with no price of its own sells at the base price times its factor', () => {
    const crate = catalogue.item(WATER, CRATE)!;
    expect(shelfPriceKobo(prices, crate, STATION, new Date(NOW))).toBe(4_200_00n);
    expect(
      shelfPriceKobo([...prices, price(WATER, 4_000_00n, CRATE)], crate, STATION, new Date(NOW)),
    ).toBe(4_000_00n);
    expect(shelfPriceKobo([], crate, STATION, new Date(NOW))).toBeNull();
  });

  it('BR-MRT-06 VAT is inside the price, per line, and none on a zero-rated item', () => {
    let cart = addItem(EMPTY_CART, catalogue.item(WATER, null)!, 1_075_00n, () => uuid(30));
    cart = addItem(cart, catalogue.item(BREAD, null)!, 1_200_00n, () => uuid(31));
    const totals = cartTotals(cart, DEFAULT_VAT_RATE_BP);
    expect(totals.totalKobo).toBe(2_275_00n);
    // 1,075.00 × 7.5 ÷ 107.5 = 75.00; the bread is zero-rated.
    expect(totals.vatKobo).toBe(75_00n);
  });

  it('POS-03 the same item twice is one line; a quantity off the step is refused', () => {
    const water = catalogue.item(WATER, null)!;
    let cart = addItem(EMPTY_CART, water, 350_00n, () => uuid(30));
    cart = addItem(cart, water, 350_00n, () => uuid(31));
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0]!.quantityMilli).toBe(2_000n);
    expect(setQuantity(cart, cart.lines[0]!.id, 1_500n)).toBe(cart);
  });

  it('POS-05 change is given only on cash; a card never pays more than is due', () => {
    let cart = addItem(EMPTY_CART, catalogue.item(WATER, null)!, 350_00n, () => uuid(30));
    const card = addPayment(cart, 750, {
      id: uuid(40),
      method: 'card',
      givenKobo: 400_00n,
      reference: null,
    });
    expect(card).toEqual({ error: 'tooMuch' });
    const paid = addPayment(cart, 750, {
      id: uuid(41),
      method: 'cash',
      givenKobo: 500_00n,
      reference: null,
    });
    if ('error' in paid) throw new Error(paid.error);
    cart = paid;
    expect(saleColumns(cart).payments).toEqual([
      expect.objectContaining({ method: 'cash', amount_kobo: '35000', tendered_kobo: '50000' }),
    ]);
  });

  it('POS-02 a scanner types a burst; a person does not', () => {
    let clock = 0;
    const person = new BurstDetector(() => (clock += 200));
    let text = '';
    for (const ch of '6151100') {
      expect(person.isBurst(text, text + ch)).toBe(false);
      text += ch;
    }
    const scanner = new BurstDetector(() => (clock += 5));
    text = '';
    const seen = [...'6151100000011'].map((ch) => {
      const burst = scanner.isBurst(text, text + ch);
      text += ch;
      return burst;
    });
    expect(seen.slice(0, 5)).toEqual([false, false, false, false, false]);
    expect(seen[5]).toBe(true);
    expect(scannedCode('6151100000011\n')).toBe('6151100000011');
  });

  it('POS-02 quick keys go in pages of twelve, by position', () => {
    const keys = Array.from({ length: 14 }, (_, i) => ({
      page: i < 12 ? 1 : 2,
      position: 12 - (i % 12),
      productId: WATER,
      unitId: null,
    }));
    expect(pageCount(keys)).toBe(2);
    expect(pageOf(keys, 0).map((key) => key.position)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect(pageOf(keys, 1)).toHaveLength(2);
  });

  it('POS-02 finds a barcode among 3,000 items quickly', () => {
    const many: ProductRow[] = Array.from({ length: 3_000 }, (_, i) => ({
      id: uuid(10_000 + i),
      name: `Item ${i}`,
      sku: `SKU${i}`,
      unit: 'piece',
      vat_status: 'standard',
      forecourt: 0,
      archived_at: null,
    }));
    const codes = many.map((row, i) => ({
      product_id: row.id,
      code: String(6_150_000_000_000 + i),
    }));
    const built = Date.now();
    const big = buildCatalogue(many, [], codes);
    const indexMs = Date.now() - built;
    const looked = Date.now();
    for (let i = 0; i < 1_000; i++)
      expect(big.byBarcode(String(6_150_000_000_000 + ((i * 7) % 3_000)))).not.toBeNull();
    const lookMs = (Date.now() - looked) / 1_000;
    // Printed for the task report: what it took on this machine (not a 2 GB phone).
    console.log(`POS-02 3,000 items: index ${indexMs} ms, one look-up ${lookMs.toFixed(4)} ms`);
    expect(indexMs).toBeLessThan(300);
    expect(lookMs).toBeLessThan(1);
  });
});

describe('the till screen', () => {
  it('POS-01 a cashier opens a till with the cash in the drawer', async () => {
    const props = setUp({ till: snapshot({ tills: [] }) });
    await show(props);
    expect(screen.getByText('Open the till')).toBeTruthy();
    await act(() => fireEvent.changeText(screen.getByLabelText('Opening float (₦)'), '5000'));
    await press('Open till');
    expect(props.saved).toEqual([
      {
        table: 'till_sessions',
        values: expect.objectContaining({
          cashier_id: CASHIER,
          opening_float_kobo: '500000',
          station_id: STATION,
          status: 'open',
          device_id: DEVICE,
        }),
      },
    ]);
  });

  it('POS-02 POS-05 POS-08 POS-14 a scanned item, paid in cash and card, is saved on the device with its receipt number', async () => {
    const props = setUp({ lastSeq: 41 });
    await show(props);
    await scan('6151100000011');
    await scan('6151100000011');
    expect(screen.getByText('Eva water 75cl')).toBeTruthy();
    await press(/Charge ₦700\.00/);
    await act(() => fireEvent.press(screen.getByRole('radio', { name: 'Card' })));
    await act(() => fireEvent.changeText(screen.getByLabelText('Amount (₦)'), '200'));
    await press('Add payment');
    await act(() => fireEvent.press(screen.getByRole('radio', { name: 'Cash' })));
    await act(() => fireEvent.changeText(screen.getByLabelText('Cash handed over (₦)'), '1000'));
    await press('Add payment');
    expect(screen.getByText('Change to give ₦500.00')).toBeTruthy();
    await press('Finish sale');
    const sale = props.saved.find((each) => each.table === 'mart_sales')!.values;
    expect(sale).toMatchObject({
      till_session_id: openTill.id,
      receipt_no: 'IKJ-3-42',
      receipt_seq: 42,
      total_kobo: '70000',
      sold_at: new Date(NOW).toISOString(),
      device_id: DEVICE,
    });
    expect(JSON.parse(sale.lines as string)).toEqual([
      expect.objectContaining({
        product_id: WATER,
        quantity_milli: '2000',
        unit_price_kobo: '35000',
      }),
    ]);
    expect(JSON.parse(sale.payments as string)).toEqual([
      expect.objectContaining({ method: 'card', amount_kobo: '20000' }),
      expect.objectContaining({ method: 'cash', amount_kobo: '50000', tendered_kobo: '100000' }),
    ]);
    expect(screen.getByText('Sale IKJ-3-42 saved. Change ₦500.00.')).toBeTruthy();
    expect(screen.getByText('Scan an item, search, or tap a quick key.')).toBeTruthy();
  });

  it('POS-08 two phones at one station never make the same receipt number', async () => {
    const one = memoryTillStore(snapshot({ deviceCode: 3 }), 7);
    const two = memoryTillStore(snapshot({ deviceCode: 4 }), 7);
    const numbers = await Promise.all([
      one.takeReceiptNumber('IKJ'),
      two.takeReceiptNumber('IKJ'),
      one.takeReceiptNumber('IKJ'),
      two.takeReceiptNumber('IKJ'),
    ]);
    const all = numbers.map((each) => each!.receiptNo);
    expect(new Set(all).size).toBe(4);
    expect(all).toEqual(['IKJ-3-8', 'IKJ-4-8', 'IKJ-3-9', 'IKJ-4-9']);
  });

  it('POS-02 a search by name rings up the pack the cashier picks', async () => {
    const props = setUp();
    await show(props);
    await act(() => fireEvent.changeText(screen.getByLabelText('Search by name or SKU'), 'eva'));
    await press('pack of 12');
    expect(screen.getByRole('button', { name: 'Charge ₦4,200.00' })).toBeTruthy();
  });

  it('POS-04 an unknown code: a cashier is told to call a manager', async () => {
    const props = setUp();
    await show(props);
    await scan('9999999999999');
    expect(screen.getByText(/9999999999999.*manager/)).toBeTruthy();
    expect(props.saved).toEqual([]);
  });

  it('POS-04 an unknown code: one who may change the catalogue picks the item and links the code', async () => {
    const props = setUp({
      session: cashier(['till.open', 'mart.sale.record', 'product.catalogue.manage']),
    });
    await show(props);
    await scan('9999999999999');
    expect(screen.getByText('Unknown barcode')).toBeTruthy();
    await act(() => fireEvent.changeText(screen.getByLabelText('Search by name or SKU'), 'agege'));
    await press('loaf');
    expect(props.saved).toEqual([
      { table: 'barcode_links', values: { product_id: BREAD, code: '9999999999999' } },
    ]);
    expect(screen.getByText('Agege bread')).toBeTruthy();
  });

  it('POS-10 parks up to five sales and resumes one', async () => {
    const props = setUp();
    await show(props);
    for (let i = 0; i < 5; i++) {
      await scan('6151100000028');
      await press('Park');
    }
    expect(props.store.snapshot.parked).toHaveLength(5);
    await scan('6151100000028');
    await press('Park');
    expect(screen.getByText('Five sales are parked. Finish or resume one first.')).toBeTruthy();
    expect(props.store.snapshot.parked).toHaveLength(5);
  });

  it('POS-10 a parked sale comes back whole', async () => {
    const props = setUp();
    await show(props);
    await scan('6151100000028');
    await press('Park');
    await press('Parked sales (1)');
    await press('Resume');
    expect(screen.getByText('Agege bread')).toBeTruthy();
    expect(props.store.snapshot.parked).toHaveLength(0);
  });

  it('POS-02 a scan never types into an amount', async () => {
    const props = setUp();
    await show(props);
    await scan('6151100000028');
    await press(/Charge/);
    const field = screen.getByLabelText('Cash handed over (₦)');
    await act(() => fireEvent.changeText(field, '1,200.00'));
    await act(() => fireEvent.changeText(field, '1,200.006151100000011'));
    expect(screen.getByLabelText('Cash handed over (₦)').props.value).toBe('1,200.00');
    expect(
      screen.getByText('That looked like a scan, so it was not typed into the amount.'),
    ).toBeTruthy();
  });

  it('POS-02 the camera reads a barcode into the sale', async () => {
    const Camera: BarcodeCamera = ({ onScanned }) => {
      useEffect(() => onScanned('6151100000011'), [onScanned]);
      return null;
    };
    const props = setUp({ Camera });
    await show(props);
    await press('Scan');
    expect(screen.getByText('Eva water 75cl')).toBeTruthy();
  });
});
