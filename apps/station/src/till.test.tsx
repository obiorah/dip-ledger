import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import type { RegisteredDevice } from '@dip-ledger/contracts';
import { DEFAULT_VAT_RATE_BP, type PriceRecord, type ReceiptData } from '@dip-ledger/domain';
import { NetworkError, type StaffSession } from './api';
import type { SaveValues } from './sync/local-sync';
import { expectTouchTargets } from './testing/touch';
import { enterPin } from './testing/pin';
import {
  addFuelFreeItem,
  addItem,
  addPayment,
  applyPromotions,
  approveDiscounts,
  cartTotals,
  discountsNeedManager,
  EMPTY_CART,
  fuelSalesFor,
  parseDiscount,
  saleColumns,
  setLineDiscount,
  setQuantity,
  setSaleDiscount,
  type FreeItemOf,
  type StationPromotion,
} from './till/cart';
import { buildCatalogue, shelfPriceKobo, type ProductRow } from './till/catalogue';
import { BurstDetector, scannedCode } from './till/scanner';
import {
  EMPTY_TILL,
  memoryTillStore,
  NO_TAKINGS,
  takingsByTill,
  tillPhase,
  type ReceiptForReturn,
  type ServerReceipt,
  type TillCount,
  type TillSaleState,
  type TillSnapshot,
  type TillState,
} from './till/till-store';
import { freeItemsToAsk, returnTotals, type CheckManager } from './till/TillReturns';
import { pageCount, pageOf, TillApp, type BarcodeCamera } from './till/TillApp';
import { forecourtCashOf } from './till/forecourt';
import type { PrinterChoice, ReceiptPrinter } from './till/printer';
import { Button, MessageHost } from './ui';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(1);
const DEVICE = uuid(2);
const CASHIER = uuid(3);
const MANAGER = uuid(4);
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
  shiftId: null,
  counts: [],
  takings: NO_TAKINGS,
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
  receipts = [],
  printer = null,
  savedReceipts = {},
  fetchLogo = async () => null,
  serverReceipt,
  forecourtShiftId,
}: {
  till?: Partial<TillSnapshot>;
  session?: StaffSession;
  lastSeq?: number;
  Camera?: BarcodeCamera;
  receipts?: ReceiptForReturn[];
  printer?: ReceiptPrinter | null;
  savedReceipts?: Record<string, ReceiptData>;
  fetchLogo?: (token: string) => Promise<string | null>;
  serverReceipt?: ServerReceipt;
  forecourtShiftId?: string;
} = {}) {
  const store = memoryTillStore(till, lastSeq, receipts, savedReceipts);
  const saved: { table: string; values: Record<string, unknown> }[] = [];
  const save = async (table: string, values: SaveValues) => {
    const row = typeof values === 'function' ? values(new Date(NOW)) : values;
    saved.push({ table, values: row as Record<string, unknown> });
    return uuid(100 + saved.length);
  };
  /** POS-06, POS-09: staff number 0002 with PIN 2468 is a manager of this station on this phone. */
  const checkManager: CheckManager = async (staffNumber, pin) => {
    if (staffNumber === '0002' && pin === '2468') return MANAGER;
    throw new Error('Wrong staff number or PIN.');
  };
  return {
    store,
    saved,
    save,
    session,
    Camera,
    checkManager,
    printer,
    fetchLogo,
    serverReceipt,
    forecourtShiftId,
  };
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
        checkManager={props.checkManager}
        printer={props.printer}
        fetchLogo={props.fetchLogo}
        serverReceipt={props.serverReceipt}
        forecourtShiftId={props.forecourtShiftId}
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

type Found = ReturnType<typeof screen.getByText>;

/** NFR-16: inside the screen's scrolling part, or (false) in the footer that stays in view. */
function inScroll(node: Found | null): boolean {
  return node
    ? String(node.type).includes('ScrollView') || inScroll(node.parent as Found | null)
    : false;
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

  it.each([
    ['₦0 when the business set none', 0n, '0.00', '0'],
    ['the business’s setting', 5_000_00n, '5,000.00', '500000'],
  ])('POS-01 the opening float starts at %s', async (_what, openingFloatKobo, shown, savedKobo) => {
    const settings = { ...EMPTY_TILL.settings, openingFloatKobo };
    const props = setUp({ till: snapshot({ tills: [], settings }) });
    await show(props);
    expect(screen.getByLabelText('Opening float (₦)').props.value).toBe(shown);
    await press('Open till');
    expect(props.saved[0]!.values).toMatchObject({ opening_float_kobo: savedKobo });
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

  it('NFR-01 a shop sale with the network lost is saved like any other, and no error is shown', async () => {
    const noNetwork = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    try {
      const props = setUp({ lastSeq: 41, fetchLogo: () => Promise.reject(new NetworkError()) });
      await show(props);
      await scan('6151100000011');
      await press(/Charge ₦350\.00/);
      await act(() => fireEvent.press(screen.getByRole('radio', { name: 'Cash' })));
      await act(() => fireEvent.changeText(screen.getByLabelText('Cash handed over (₦)'), '500'));
      await press('Add payment');
      await press('Finish sale');
      expect(props.saved.map(({ table }) => table)).toEqual(['mart_sales']);
      expect(screen.getByText('Sale IKJ-3-42 saved. Change ₦150.00.')).toBeTruthy();
      expect(screen.queryAllByRole('alert')).toEqual([]);
    } finally {
      noNetwork.mockRestore();
    }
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
    await press('pack of 12 · ₦4,200.00');
    expect(screen.getByRole('button', { name: 'Charge ₦4,200.00' })).toBeTruthy();
  });

  it('POS-02 a search by SKU finds the item and rings it up', async () => {
    const props = setUp();
    await show(props);
    await act(() => fireEvent.changeText(screen.getByLabelText('Search by name or SKU'), 'va75'));
    expect(screen.queryByText('Agege bread')).toBeNull();
    await press('bottle · ₦350.00');
    expect(screen.getByRole('button', { name: 'Charge ₦350.00' })).toBeTruthy();
  });

  it('POS-02 a quick key adds its item or its pack to the sale', async () => {
    const quickKeys = [
      { page: 1, position: 1, productId: BREAD, unitId: null },
      { page: 1, position: 2, productId: WATER, unitId: CRATE },
    ];
    await show(setUp({ till: snapshot({ tills: [openTill], quickKeys }) }));
    await press('Agege bread');
    expect(screen.getByRole('button', { name: 'Charge ₦1,200.00' })).toBeTruthy();
    await press('Eva water 75cl, pack of 12');
    expect(screen.getByRole('button', { name: 'Charge ₦5,400.00' })).toBeTruthy();
  });

  it('POS-02 the search results show each unit with its price, and "No price" for one without', async () => {
    const props = setUp({ till: snapshot({ tills: [openTill], prices: [price(WATER, 350_00n)] }) });
    await show(props);
    await act(() => fireEvent.changeText(screen.getByLabelText('Search by name or SKU'), 'eva'));
    expect(screen.getByRole('button', { name: 'bottle · ₦350.00' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'pack of 12 · ₦4,200.00' })).toBeTruthy();
    await act(() => fireEvent.changeText(screen.getByLabelText('Search by name or SKU'), 'agege'));
    await press('loaf · No price');
    expect(screen.getByText(/Agege bread has no price yet/)).toBeTruthy();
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
    await press('loaf · ₦1,200.00');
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

const SALE = uuid(30);
const WATER_LINE = uuid(31);
const BREAD_LINE = uuid(32);
const soldToday: TillSaleState = {
  id: SALE,
  tillId: openTill.id,
  receiptNo: 'IKJ-3-1',
  totalKobo: 1_900_00n,
  soldAt: '2026-12-28T08:30:00Z',
  pending: false,
  voided: false,
  returned: false,
};
/** Two waters at ₦350 and a loaf at ₦1,200, paid in cash. */
const receipt = (more: Partial<ReceiptForReturn> = {}): ReceiptForReturn => ({
  saleId: SALE,
  receiptNo: 'IKJ-3-1',
  totalKobo: 1_900_00n,
  soldAt: soldToday.soldAt,
  pending: false,
  voided: false,
  methods: ['cash'],
  lines: [
    {
      id: WATER_LINE,
      productId: WATER,
      name: 'Eva water 75cl',
      unitName: 'bottle',
      quantityMilli: 2000n,
      netKobo: 700_00n,
      vatKobo: 48_84n,
      returnedMilli: 0n,
      factorMilli: 1000n,
      promotionId: null,
      withFuel: false,
    },
    {
      id: BREAD_LINE,
      productId: BREAD,
      name: 'Agege bread',
      unitName: 'loaf',
      quantityMilli: 1000n,
      netKobo: 1_200_00n,
      vatKobo: 0n,
      returnedMilli: 0n,
      factorMilli: 1000n,
      promotionId: null,
      withFuel: false,
    },
  ],
  ...more,
});
const manager = () => cashier(['till.open', 'mart.sale.record', 'mart.discount.override']);

describe('discounts, voids and returns', () => {
  it('POS-06 a discount is naira or a percentage, and never more than what it comes off', () => {
    expect(parseDiscount('10%', 350_00n)).toBe(35_00n);
    expect(parseDiscount('12.5%', 1_000_00n)).toBe(125_00n);
    expect(parseDiscount('50', 350_00n)).toBe(50_00n);
    expect(parseDiscount('351', 350_00n)).toBeNull();
    expect(parseDiscount('101%', 350_00n)).toBeNull();
    expect(parseDiscount('ten', 350_00n)).toBeNull();
  });

  it('POS-06 line and sale discounts lower the total; one above the limit waits for a manager, and a change undoes the approval', () => {
    const item = catalogue.byBarcode('6151100000011')!;
    let cart = addItem(EMPTY_CART, item, 350_00n, () => uuid(50));
    cart = addItem(cart, catalogue.byBarcode('6151100000028')!, 1_200_00n, () => uuid(51));
    cart = setLineDiscount(cart, uuid(50), 50_00n)!;
    cart = setSaleDiscount(cart, 100_00n)!;
    expect(cartTotals(cart, DEFAULT_VAT_RATE_BP)).toMatchObject({
      grossKobo: 1_550_00n,
      discountKobo: 150_00n,
      totalKobo: 1_400_00n,
    });
    expect(setLineDiscount(cart, uuid(50), 350_01n)).toBeNull();
    expect(saleColumns(cart).lines[0]).toMatchObject({ line_discount_kobo: '5000' });
    // ₦50 off ₦350 is 14%: above a 10% limit, within a 15% one.
    expect(discountsNeedManager(cart, 1500)).toBe(false);
    expect(discountsNeedManager(cart, 1000)).toBe(true);
    const approved = approveDiscounts(cart, MANAGER);
    expect(discountsNeedManager(approved, 1000)).toBe(false);
    const changed = setQuantity(approved, uuid(51), 2000n);
    expect(changed.approvedBy).toBeNull();
    expect(discountsNeedManager(changed, 1000)).toBe(true);
  });

  it("POS-06 a cashier's discount above the limit waits for a manager's PIN, and the sale says who approved it", async () => {
    const props = setUp();
    await show(props);
    await scan('6151100000011');
    await press('Eva water 75cl, 1 bottle');
    await press('Discount, Eva water 75cl');
    await act(() =>
      fireEvent.changeText(screen.getByLabelText('Discount (₦, or % such as 10%)'), '10%'),
    );
    await press('Apply discount');
    expect(screen.getAllByText(/Discount −₦35\.00/).length).toBeGreaterThan(0);
    await press(/Charge ₦315\.00/);
    expect(
      screen.getByText('A discount is above your limit. A manager approves it before payment.'),
    ).toBeTruthy();
    await act(() => fireEvent.changeText(screen.getByLabelText("Manager's staff number"), '0002'));
    await enterPin("Manager's PIN", '1111');
    await press('Approve');
    expect(screen.getByText('Wrong staff number or PIN.')).toBeTruthy();
    await enterPin("Manager's PIN", '2468');
    await press('Approve');
    await act(() => fireEvent.changeText(screen.getByLabelText('Cash handed over (₦)'), '315'));
    await press('Add payment');
    await press('Finish sale');
    const sale = props.saved.find((each) => each.table === 'mart_sales')!.values;
    expect(sale).toMatchObject({
      total_kobo: '31500',
      discount_kobo: '3500',
      sale_discount_kobo: '0',
      approved_by: MANAGER,
    });
    expect(JSON.parse(sale.lines as string)).toEqual([
      expect.objectContaining({ line_discount_kobo: '3500' }),
    ]);
  });

  it('POS-06 a manager at the till gives a discount on the sale without a PIN', async () => {
    const props = setUp({ session: manager() });
    await show(props);
    await scan('6151100000028');
    await press('Discount the sale');
    await act(() =>
      fireEvent.changeText(screen.getByLabelText('Discount (₦, or % such as 10%)'), '200'),
    );
    await press('Apply discount');
    await press(/Charge ₦1,000\.00/);
    expect(screen.getByText('Payment')).toBeTruthy();
  });

  it("POS-09 a cashier voids a sale of this till with a reason and a manager's PIN", async () => {
    const props = setUp({ till: snapshot({ tills: [openTill], sales: [soldToday] }) });
    await show(props);
    await press('Sales and returns');
    await press('Void IKJ-3-1');
    await act(() => fireEvent.press(screen.getByRole('radio', { name: 'Customer left' })));
    await act(() => fireEvent.changeText(screen.getByLabelText("Manager's staff number"), '0002'));
    await enterPin("Manager's PIN", '2468');
    await press('Void sale');
    expect(props.saved).toEqual([
      {
        table: 'mart_sale_voids',
        values: expect.objectContaining({
          till_session_id: openTill.id,
          sale_id: SALE,
          reason: 'customer_left',
          note: null,
          approved_by: MANAGER,
          created_by: CASHIER,
        }),
      },
    ]);
    expect(screen.getByText('Sale IKJ-3-1 voided. Its items are back in stock.')).toBeTruthy();
  });

  it('POS-09 a voided or returned sale offers no void', async () => {
    const props = setUp({
      till: snapshot({
        tills: [openTill],
        sales: [
          { ...soldToday, voided: true },
          { ...soldToday, id: uuid(33), receiptNo: 'IKJ-3-2', returned: true },
        ],
      }),
    });
    await show(props);
    await press('Sales and returns');
    expect(screen.getByText('Voided')).toBeTruthy();
    expect(screen.getByText('Some came back')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Void/ })).toBeNull();
  });

  it('POS-09 a refund is worked out line by line, as the server does', () => {
    expect(returnTotals(receipt(), { [WATER_LINE]: 1000n, [BREAD_LINE]: 1000n })).toEqual({
      refundKobo: 1_550_00n,
      vatKobo: 24_42n,
    });
  });

  it("POS-09 part of a receipt comes back damaged, refunded in cash with a manager's PIN", async () => {
    const props = setUp({ receipts: [receipt()] });
    await show(props);
    await press('Sales and returns');
    await press('Take a return');
    await act(() => fireEvent.changeText(screen.getByLabelText('Receipt number'), 'ikj-3-1'));
    await press('Find receipt');
    await press('One more, Eva water 75cl');
    await act(() => fireEvent.press(screen.getByRole('radio', { name: 'Damaged' })));
    await act(() => fireEvent.press(screen.getByRole('radio', { name: 'Faulty' })));
    expect(screen.queryByRole('radio', { name: 'Card' })).toBeNull();
    await act(() => fireEvent.changeText(screen.getByLabelText("Manager's staff number"), '0002'));
    await enterPin("Manager's PIN", '2468');
    await press('Refund ₦350.00');
    const saved = props.saved.find((each) => each.table === 'mart_returns')!.values;
    expect(saved).toMatchObject({
      till_session_id: openTill.id,
      sale_id: SALE,
      reason: 'faulty',
      refund_method: 'cash',
      refund_kobo: '35000',
      vat_kobo: '2442',
      approved_by: MANAGER,
    });
    expect(JSON.parse(saved.lines as string)).toEqual([
      expect.objectContaining({
        sale_line_id: WATER_LINE,
        quantity_milli: '1000',
        condition: 'damaged',
      }),
    ]);
  });

  it('POS-09 scanning the QR code of a receipt finds it on the phone, offline too; another code says so', async () => {
    const codes = ['https://example.com/menu', 'IKJ-3-1'];
    const Camera: BarcodeCamera = ({ onScanned, receipt: forReceipt }) => (
      <Button title="Camera" onPress={() => onScanned(forReceipt ? codes.shift()! : 'a product')} />
    );
    await show(setUp({ receipts: [receipt()], Camera }));
    await press('Sales and returns');
    await press('Take a return');
    await press('Scan the receipt');
    await press('Camera');
    expect(screen.getByText(/^That code is not from a receipt/)).toBeTruthy();
    // Typing is still there.
    expect(screen.getByLabelText('Receipt number')).toBeTruthy();
    await press('Scan the receipt');
    await press('Camera');
    expect(await screen.findByText('IKJ-3-1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'One more, Eva water 75cl' })).toBeTruthy();
  });

  it('POS-09 a return within the limit, or by a manager, needs no PIN; nothing comes back twice', async () => {
    const props = setUp({
      session: manager(),
      receipts: [
        receipt({
          lines: receipt().lines.map((line) => ({
            ...line,
            returnedMilli: line.quantityMilli - 1000n,
          })),
        }),
      ],
    });
    await show(props);
    await press('Sales and returns');
    await press('Take a return');
    await act(() => fireEvent.changeText(screen.getByLabelText('Receipt number'), 'IKJ-3-1'));
    await press('Find receipt');
    await press('One more, Eva water 75cl');
    expect(screen.getByRole('button', { name: 'One more, Eva water 75cl' })).toBeDisabled();
    await act(() => fireEvent.press(screen.getByRole('radio', { name: 'Changed their mind' })));
    await press('Refund ₦350.00');
    expect(props.saved.map((each) => each.table)).toEqual(['mart_returns']);
  });

  it('POS-09 NFR-16 a return scrolls on a small phone, and its main button stays in view', async () => {
    await show(setUp({ session: manager(), receipts: [receipt()] }));
    await press('Sales and returns');
    await press('Take a return');
    await act(() => fireEvent.changeText(screen.getByLabelText('Receipt number'), 'IKJ-3-1'));
    await press('Find receipt');
    await press('One more, Eva water 75cl');
    expect(inScroll(screen.getByRole('radio', { name: 'Other' }))).toBe(true);
    expect(inScroll(screen.getByRole('button', { name: /^Refund ₦/ }))).toBe(false);
  });

  it('POS-09 a receipt not yet on the server, or not on this phone, cannot come back yet', async () => {
    const props = setUp({ receipts: [receipt({ pending: true })] });
    await show(props);
    await press('Sales and returns');
    await press('Take a return');
    await act(() => fireEvent.changeText(screen.getByLabelText('Receipt number'), 'IKJ-3-1'));
    await press('Find receipt');
    expect(
      screen.getByText(
        'Sale IKJ-3-1 has not reached the server yet. Void it, or wait until it uploads.',
      ),
    ).toBeTruthy();
    await act(() => fireEvent.changeText(screen.getByLabelText('Receipt number'), 'IKJ-9-9'));
    await press('Find receipt');
    expect(screen.getByText(/Receipt IKJ-9-9 is not on this phone/)).toBeTruthy();
  });

  it('POS-09 an older receipt is looked up on the server online; with no connection the phone says so', async () => {
    const older = {
      saleId: SALE,
      receiptNo: 'IKJ-1-5',
      totalKobo: '190000',
      soldAt: soldToday.soldAt,
      voided: false,
      methods: ['cash'],
      lines: [
        {
          id: WATER_LINE,
          productId: WATER,
          name: 'Eva water 75cl',
          unitName: 'bottle',
          quantityMilli: '2000',
          netKobo: '70000',
          vatKobo: '4884',
          returnedMilli: '1000',
          factorMilli: '1000',
          promotionId: null,
          withFuel: false,
        },
      ],
    };
    const serverReceipt = jest.fn(async (no: string) => {
      if (no === 'IKJ-0-0') throw new Error('Network request failed');
      return no === 'IKJ-1-5' ? older : null;
    });
    const props = setUp({ serverReceipt });
    await show(props);
    await press('Sales and returns');
    await press('Take a return');
    const find = async (no: string) => {
      await act(() => fireEvent.changeText(screen.getByLabelText('Receipt number'), no));
      await press('Find receipt');
    };
    await find('IKJ-0-0');
    expect(
      screen.getByText(/Receipt IKJ-0-0 is not on this phone\. An older receipt/),
    ).toBeTruthy();
    await find('IKJ-9-9');
    expect(screen.getByText('There is no receipt IKJ-9-9 at this station.')).toBeTruthy();
    await find('IKJ-1-5');
    expect(serverReceipt).toHaveBeenLastCalledWith('IKJ-1-5');
    // One of the two came back already: one more may.
    await press('One more, Eva water 75cl');
    expect(screen.getByRole('button', { name: 'One more, Eva water 75cl' })).toBeDisabled();
  });
});

const TIER1 = 'shift.variance.approve.tier1';
const TIER2 = 'shift.variance.approve.tier2';

const decider = (
  permissions: string[] = ['till.open', 'mart.sale.record', TIER1],
): StaffSession => ({
  ...cashier(permissions),
  userId: MANAGER,
  staffNumber: '0002',
  name: 'Bayo Manager',
});

const counted = (more: Partial<TillCount> = {}): TillCount => ({
  id: uuid(40),
  attempt: 1,
  band: 'manager',
  expectedKobo: 8_350_00n,
  declaredKobo: 6_350_00n,
  varianceKobo: -2_000_00n,
  createdBy: CASHIER,
  decision: null,
  comment: null,
  decidedByName: null,
  ...more,
});

/** Float ₦5,000, cash sales ₦3,850 less a ₦500 cash refund: ₦8,350 expected. */
const soldTill: TillState = {
  ...openTill,
  takings: { cashKobo: 3_850_00n, cashRefundsKobo: 500_00n, cardKobo: 1_075_00n, transferKobo: 0n },
};

describe('closing the till', () => {
  it('POS-11 a till is open, waiting, sent back to count or closed by its last count', () => {
    expect(tillPhase({ status: 'open', counts: [] })).toBe('open');
    expect(tillPhase({ status: 'open', counts: [counted({ band: 'automatic' })] })).toBe('closed');
    expect(tillPhase({ status: 'open', counts: [counted()] })).toBe('waiting');
    expect(tillPhase({ status: 'pending_approval', counts: [] })).toBe('waiting');
    expect(tillPhase({ status: 'open', counts: [counted({ decision: 'recount' })] })).toBe(
      'recount',
    );
    expect(
      tillPhase({
        status: 'pending_approval',
        counts: [counted({ decision: 'recount' }), counted({ attempt: 2 })],
      }),
    ).toBe('waiting');
    expect(tillPhase({ status: 'open', counts: [counted({ decision: 'accept' })] })).toBe('closed');
    expect(tillPhase({ status: 'closed', counts: [] })).toBe('closed');
  });

  it("BR-MRT-04 takings come from the server's payments, else the sale's own, net of refunds", () => {
    const takings = takingsByTill(
      [
        // On the server: its payment rows count, not the sale's copy.
        {
          till_session_id: 'a',
          payments: JSON.stringify([{ method: 'cash', amount_kobo: '1' }]),
          rows: JSON.stringify([
            { method: 'cash', amount_kobo: '300000' },
            { method: 'card', amount_kobo: '107500' },
          ]),
        },
        // Not yet uploaded: no rows come down for it (json_group_array gives one empty object).
        {
          till_session_id: 'a',
          payments: JSON.stringify([{ method: 'transfer', amount_kobo: '20000' }]),
          rows: JSON.stringify([{ method: null, amount_kobo: null }]),
        },
      ],
      [
        { till_session_id: 'a', refund_method: 'cash', refund_kobo: '50000' },
        { till_session_id: 'a', refund_method: 'card', refund_kobo: '7500' },
      ],
    );
    expect(takings.get('a')).toEqual({
      cashKobo: 300000n,
      cashRefundsKobo: 50000n,
      cardKobo: 100000n,
      transferKobo: 20000n,
    });
  });

  it('POS-11 BR-MRT-04 a cashier counts the drawer by notes and a count within the limit closes the till', async () => {
    const props = setUp({ till: snapshot({ tills: [soldTill] }) });
    await show(props);
    await press('Close the till');
    await act(() => fireEvent.press(screen.getByRole('radio', { name: 'By notes' })));
    await act(() => fireEvent.changeText(screen.getByLabelText('₦1,000 notes'), '8'));
    await act(() => fireEvent.changeText(screen.getByLabelText('₦200 notes'), '1'));
    await act(() => fireEvent.changeText(screen.getByLabelText('₦50 notes'), '3'));
    await act(() => fireEvent.changeText(screen.getByLabelText('Coins (₦)'), '0.50'));
    await press('Check the count');
    expect(screen.getByText('₦8,350.00')).toBeTruthy();
    expect(screen.getByText('Over by ₦0.50.')).toBeTruthy();
    expect(screen.getByText('Within the till’s limit. The till closes now.')).toBeTruthy();
    await noSlip();
    await press('Close the till');
    expect(props.saved).toEqual([
      {
        table: 'till_closings',
        values: expect.objectContaining({
          till_session_id: openTill.id,
          attempt: 1,
          declared_cash_kobo: '835050',
          expected_cash_kobo: '835000',
          variance_kobo: '50',
          band: 'automatic',
          created_by: CASHIER,
        }),
      },
    ]);
    expect(JSON.parse(String(props.saved[0]!.values.cash_count))).toEqual({
      notes: { '1000': 8, '200': 1, '50': 3 },
      coins_kobo: '50',
    });
    expect(screen.getByText('Till closed. Hand over ₦8,350.50.')).toBeTruthy();
  });

  const noSlip = () =>
    act(() => fireEvent.press(screen.getByRole('radio', { name: 'No slip to enter' })));
  const cardTill = (more: object = {}) => ({
    ...soldTill,
    takings: { ...soldTill.takings, cardKobo: 240_000n },
    ...more,
  });
  const sent = (values: Record<string, unknown>) =>
    values.terminals === null
      ? null
      : (JSON.parse(String(values.terminals)) as { label: string; total_kobo: string }[]);

  it('RPT-09 a cashier with card sales enters each terminal’s total, or says there is no slip (PRD-GAPS 112)', async () => {
    const props = setUp({
      till: snapshot({ tills: [cardTill()], terminalNames: ['POS 1', 'POS 3'] }),
    });
    await show(props);
    await press('Close the till');
    await act(() => fireEvent.changeText(screen.getByLabelText('Cash in the drawer (₦)'), '8350'));
    await press('Check the count');
    expect(screen.getByRole('button', { name: 'Close the till' })).toBeDisabled();
    // A name used before is one tap, so that it stays one name.
    await press('POS 3');
    await act(() => fireEvent.changeText(screen.getByLabelText('Total of terminal 1 (₦)'), '2400'));
    await press('Add a terminal');
    await act(() =>
      fireEvent.changeText(screen.getByLabelText('Terminal 2, such as POS 1'), 'pos 3'),
    );
    await act(() => fireEvent.changeText(screen.getByLabelText('Total of terminal 2 (₦)'), '0'));
    expect(screen.getByText('Each terminal once: pos 3 is there twice.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close the till' })).toBeDisabled();
    await act(() =>
      fireEvent.changeText(screen.getByLabelText('Terminal 2, such as POS 1'), 'POS 4'),
    );
    await press('Close the till');
    expect(sent(props.saved[0]!.values)).toEqual([
      { label: 'POS 3', total_kobo: '240000' },
      { label: 'POS 4', total_kobo: '0' },
    ]);
  });

  it('RPT-09 without a slip the till closes all the same and sends "not entered", never 0 (PRD-GAPS 112)', async () => {
    const props = setUp({ till: snapshot({ tills: [cardTill()] }) });
    await show(props);
    await press('Close the till');
    await act(() => fireEvent.changeText(screen.getByLabelText('Cash in the drawer (₦)'), '8350'));
    await press('Check the count');
    await act(() => fireEvent.press(screen.getByRole('radio', { name: 'No slip to enter' })));
    expect(
      screen.getByText('The report will say “not entered”. A manager can enter the total later.'),
    ).toBeTruthy();
    await press('Close the till');
    expect(sent(props.saved[0]!.values)).toBeNull();
  });

  it('RPT-09 a recount starts from the totals entered before; a till without card sales is not asked (PRD-GAPS 112)', async () => {
    const before = [{ label: 'POS 3', totalKobo: 240_000n, enteredAt: new Date(0) }];
    const props = setUp({
      till: snapshot({
        tills: [
          cardTill({
            terminals: before,
            counts: [
              {
                id: 'c1',
                attempt: 1,
                band: 'manager',
                expectedKobo: 835_000n,
                declaredKobo: 0n,
                varianceKobo: -835_000n,
                createdBy: CASHIER,
                decision: 'recount',
                comment: 'Again',
                decidedByName: 'Ngozi',
              },
            ],
          }),
        ],
      }),
    });
    await show(props);
    await act(() => fireEvent.changeText(screen.getByLabelText('Cash in the drawer (₦)'), '8350'));
    await press('Check the count');
    await press('Close the till');
    expect(sent(props.saved[0]!.values)).toEqual([{ label: 'POS 3', total_kobo: '240000' }]);
  });

  it('POS-11 NFR-16 the count by notes scrolls on a small phone, and its main button stays in view', async () => {
    await show(setUp({ till: snapshot({ tills: [soldTill] }) }));
    await press('Close the till');
    await act(() => fireEvent.press(screen.getByRole('radio', { name: 'By notes' })));
    expect(inScroll(screen.getByLabelText('Coins (₦)'))).toBe(true);
    expect(inScroll(screen.getByRole('button', { name: 'Check the count' }))).toBe(false);
  });

  it('POS-11 a difference above the limit waits for a manager, and the cashier is told so', async () => {
    const props = setUp({ till: snapshot({ tills: [soldTill] }) });
    await show(props);
    await press('Close the till');
    await act(() => fireEvent.changeText(screen.getByLabelText('Cash in the drawer (₦)'), '6350'));
    await press('Check the count');
    expect(screen.getByText('Short by ₦2,000.00.')).toBeTruthy();
    await noSlip();
    await press('Close the till');
    expect(props.saved[0]!.values).toEqual(
      expect.objectContaining({ band: 'manager', variance_kobo: '-200000', cash_count: null }),
    );
    await act(() => props.store.set({ tills: [{ ...soldTill, counts: [counted()] }] }));
    expect(screen.getByText('Waiting for a manager')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close the till' })).toBeNull();
  });

  it('POS-11 parked sales block the close', async () => {
    const props = setUp({ till: snapshot({ tills: [soldTill] }) });
    await show(props);
    await scan('6151100000028');
    await press('Park');
    await press('Close the till');
    expect(screen.getByText(/Parked sales \(1\) are still open/)).toBeTruthy();
    await act(() => fireEvent.changeText(screen.getByLabelText('Cash in the drawer (₦)'), '8350'));
    expect(screen.getByRole('button', { name: 'Check the count' })).toBeDisabled();
  });

  it('POS-11 a manager accepts a waiting till with a comment', async () => {
    const props = setUp({
      till: snapshot({ tills: [{ ...soldTill, counts: [counted()] }] }),
      session: decider(),
    });
    await show(props);
    await press('Tills waiting (1)');
    await press('Accept');
    expect(screen.getByText('Say why, in a few words.')).toBeTruthy();
    expect(props.saved).toEqual([]);
    await act(() =>
      fireEvent.changeText(screen.getByLabelText('Your comment to Ada Cashier'), 'Counted twice'),
    );
    await press('Accept');
    expect(props.saved).toEqual([
      {
        table: 'till_decisions',
        values: expect.objectContaining({
          till_session_id: openTill.id,
          closing_id: uuid(40),
          decision: 'accept',
          comment: 'Counted twice',
          decided_by_name: 'Bayo Manager',
        }),
      },
    ]);
    expect(screen.getByText('Difference accepted. Ada Cashier’s till is closed.')).toBeTruthy();
  });

  it('POS-11 a till sent back is counted again as the next attempt', async () => {
    const back = counted({
      decision: 'recount',
      comment: 'Count the coins',
      decidedByName: 'Bayo',
    });
    const props = setUp({ till: snapshot({ tills: [{ ...soldTill, counts: [back] }] }) });
    await show(props);
    expect(screen.getByText('Count the till again')).toBeTruthy();
    expect(
      screen.getByText('Bayo sent the count back: “Count the coins”. Count the drawer again.'),
    ).toBeTruthy();
    await act(() => fireEvent.changeText(screen.getByLabelText('Cash in the drawer (₦)'), '8350'));
    await press('Check the count');
    await noSlip();
    await press('Close the till');
    expect(props.saved[0]!.values).toEqual(
      expect.objectContaining({ attempt: 2, band: 'automatic', variance_kobo: '0' }),
    );
  });

  it('POS-11 POS-12 a till sent back is counted again with the takings the phone knows now, then shows the server’s figure', async () => {
    const back = counted({ decision: 'recount', comment: 'Count again', decidedByName: 'Bayo' });
    // A ₦1,000 cash sale made before the first count reached this phone after it.
    const later = { ...soldTill.takings, cashKobo: soldTill.takings.cashKobo + 1_000_00n };
    const props = setUp({
      till: snapshot({ tills: [{ ...soldTill, takings: later, counts: [back] }] }),
    });
    await show(props);
    await act(() => fireEvent.changeText(screen.getByLabelText('Cash in the drawer (₦)'), '9350'));
    await press('Check the count');
    expect(screen.getByText('No difference.')).toBeTruthy();
    await noSlip();
    await press('Close the till');
    expect(props.saved[0]!.values).toEqual(
      expect.objectContaining({ attempt: 2, expected_cash_kobo: '935000', variance_kobo: '0' }),
    );
    // The server knew of a sale this phone did not: its copy is ₦600 short, and the phone says so.
    const server = counted({
      id: uuid(41),
      attempt: 2,
      expectedKobo: 9_950_00n,
      declaredKobo: 9_350_00n,
      varianceKobo: -600_00n,
    });
    await act(() =>
      props.store.set({ tills: [{ ...soldTill, takings: later, counts: [back, server] }] }),
    );
    expect(screen.getByText('Waiting for a manager')).toBeTruthy();
    expect(screen.getByText('₦9,950.00')).toBeTruthy();
    expect(screen.getByText('Short by ₦600.00.')).toBeTruthy();
  });

  it("POS-11 ROLE-03 the owner's band needs the owner, and nobody decides their own till", async () => {
    const big = counted({ band: 'owner', varianceKobo: -20_000_00n });
    const own: TillState = {
      ...soldTill,
      id: uuid(21),
      cashierId: MANAGER,
      cashierName: 'Bayo Manager',
      deviceId: uuid(5),
      counts: [counted({ id: uuid(41), createdBy: MANAGER })],
    };
    const tills = [{ ...soldTill, counts: [big] }, own];
    const props = setUp({ till: snapshot({ tills }), session: decider() });
    await show(props);
    await press('Tills waiting (2)');
    expect(screen.getByText('Only the owner can accept a difference this large.')).toBeTruthy();
    expect(screen.getByText('This is your own till. Someone else must decide.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
  });

  it('POS-11 the owner may decide the owner band; a cashier sees no tills waiting', async () => {
    const big = counted({ band: 'owner', varianceKobo: -20_000_00n });
    const owner = setUp({
      till: snapshot({ tills: [{ ...soldTill, counts: [big] }] }),
      session: decider(['till.open', TIER1, TIER2]),
    });
    await show(owner);
    await press('Tills waiting (1)');
    expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy();
    await cleanup();

    const other = setUp({
      till: snapshot({
        tills: [{ ...soldTill, id: uuid(22), cashierId: MANAGER, counts: [big] }],
      }),
    });
    await show(other);
    expect(screen.getByText('Open the till')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Tills waiting/ })).toBeNull();
  });
});

/** POS-07: a printer that keeps what it was sent, or fails like a printer that is off. */
function fakePrinter(fail = false) {
  const sent: { address: string; text: string }[] = [];
  const printer: ReceiptPrinter = {
    paired: async () => [
      { name: 'XP-58', address: '00:11:22:33:44:55' },
      { name: 'XP-80', address: '66:77:88:99:AA:BB' },
    ],
    print: async (address, bytes) => {
      if (fail) throw new Error('not connected');
      sent.push({ address, text: String.fromCharCode(...bytes) });
    },
    rasterLogo: async (image, paper) => Uint8Array.from([paper, image.length]),
    openSettings: async () => {},
  };
  return { printer, sent };
}
const XP58: PrinterChoice = { address: '00:11:22:33:44:55', name: 'XP-58', paper: 58, logo: null };

async function sellOneWater(email?: string) {
  await scan('6151100000011');
  await press(/Charge ₦350\.00/);
  await act(() => fireEvent.changeText(screen.getByLabelText('Cash handed over (₦)'), '500'));
  await press('Add payment');
  if (email !== undefined)
    await act(() =>
      fireEvent.changeText(screen.getByLabelText('Email the receipt (optional)'), email),
    );
  await press('Finish sale');
}

describe('receipts', () => {
  it('POS-07 POS-08 a finished sale prints its receipt, in NGN, on the chosen printer', async () => {
    const { printer, sent } = fakePrinter();
    const props = setUp({ till: snapshot({ tills: [openTill], printer: XP58 }), printer });
    await show(props);
    await sellOneWater();
    expect(props.saved.map((each) => each.table)).toEqual(['mart_sales']);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.address).toBe(XP58.address);
    expect(sent[0]!.text).toContain('IKJ-3-1');
    expect(sent[0]!.text).toContain('Eva water 75cl');
    expect(sent[0]!.text).toContain('Ada Cashier');
    expect(sent[0]!.text).toMatch(/TOTAL +NGN 350\.00/);
    expect(sent[0]!.text).toMatch(/Change +NGN 150\.00/);
    expect(sent[0]!.text).not.toContain('REPRINT');
  });

  it('POS-07 a failed print never blocks the sale; it says to reprint', async () => {
    const { printer } = fakePrinter(true);
    const props = setUp({ till: snapshot({ tills: [openTill], printer: XP58 }), printer });
    await show(props);
    await sellOneWater();
    expect(props.saved.map((each) => each.table)).toEqual(['mart_sales']);
    expect(
      await screen.findByText(
        'The receipt did not print. The sale is saved: reprint it from Sales and returns.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Scan an item, search, or tap a quick key.')).toBeTruthy();
  });

  it('POS-07 with no printer chosen, or a build without the library, the sale still saves', async () => {
    const props = setUp();
    await show(props);
    await sellOneWater();
    expect(props.saved.map((each) => each.table)).toEqual(['mart_sales']);
    expect(screen.getByText('Sale IKJ-3-1 saved. Change ₦150.00.')).toBeTruthy();
    await press('Printer');
    expect(
      screen.getByText(
        'This needs the new app. Sales still save; email the receipt from Sales and returns.',
      ),
    ).toBeTruthy();
  });

  it('POS-07 the cashier picks a paired printer and its paper width; the logo is made ready once', async () => {
    const { printer, sent } = fakePrinter();
    const logos: string[] = [];
    const props = setUp({
      printer,
      fetchLogo: async (token) => {
        logos.push(token);
        return 'aGVsbG8=';
      },
    });
    await show(props);
    await press('Printer');
    expect(
      screen.getByText('No printer chosen. Sales still save without a printed receipt.'),
    ).toBeTruthy();
    await press('Find paired printers');
    await act(() => fireEvent.press(screen.getByRole('radio', { name: /XP-80/ })));
    await act(() => fireEvent.press(screen.getByRole('radio', { name: '80 mm' })));
    await press('Use this printer');
    expect(logos).toEqual(['token']);
    expect(props.store.snapshot.printer).toEqual({
      address: '66:77:88:99:AA:BB',
      name: 'XP-80',
      paper: 80,
      logo: 'UAg=',
    });
    expect(screen.getByText('XP-80 · 80 mm paper')).toBeTruthy();
    await press('Print a test receipt');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('TEST');
    await press('Stop printing');
    expect(props.store.snapshot.printer).toBeNull();
  });

  it('POS-13 an address typed at payment is queued with the sale, for that receipt only', async () => {
    const props = setUp();
    await show(props);
    await sellOneWater('  ada@example.com ');
    expect(props.saved.map((each) => each.table)).toEqual(['mart_sales', 'receipt_emails']);
    expect(props.saved[1]!.values).toEqual({ sale_id: uuid(101), email: 'ada@example.com' });
    expect(
      screen.getByText(
        'Sale IKJ-3-1 saved. Change ₦150.00. Receipt IKJ-3-1 will be emailed once the sale uploads.',
      ),
    ).toBeTruthy();
  });

  it('POS-13 a mistyped address stops the sale until it is fixed or cleared', async () => {
    const props = setUp();
    await show(props);
    await sellOneWater('ada@');
    expect(props.saved).toEqual([]);
    expect(
      screen.getByText('Type an email address, such as ada@example.com, or leave it empty.'),
    ).toBeTruthy();
    await act(() =>
      fireEvent.changeText(screen.getByLabelText('Email the receipt (optional)'), ''),
    );
    await press('Finish sale');
    expect(props.saved.map((each) => each.table)).toEqual(['mart_sales']);
  });

  it('POS-07 POS-13 a sale is reprinted, marked REPRINT, or emailed from Sales and returns', async () => {
    const { printer, sent } = fakePrinter();
    const stored: ReceiptData = {
      businessName: 'Ebuka Energy',
      stationName: 'Ikeja',
      receiptNo: 'IKJ-3-1',
      soldAt: new Date(soldToday.soldAt),
      cashierName: 'Ada Cashier',
      items: [],
      grossKobo: 1_900_00n,
      discountKobo: 0n,
      totalKobo: 1_900_00n,
      vatKobo: 0n,
      payments: [{ method: 'cash', amountKobo: 1_900_00n }],
      reprint: true,
    };
    const props = setUp({
      till: snapshot({ tills: [openTill], sales: [soldToday], printer: XP58 }),
      printer,
      savedReceipts: { [SALE]: stored },
    });
    await show(props);
    await press('Sales and returns');
    await press('Reprint IKJ-3-1');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('REPRINT');
    expect(sent[0]!.text).toContain('IKJ-3-1');
    await press('Email IKJ-3-1');
    await act(() =>
      fireEvent.changeText(screen.getByLabelText('Email the receipt (optional)'), 'nope'),
    );
    await press('Send receipt');
    expect(
      screen.getByText('Type an email address, such as ada@example.com, or leave it empty.'),
    ).toBeTruthy();
    await act(() =>
      fireEvent.changeText(
        screen.getByLabelText('Email the receipt (optional)'),
        'ada@example.com',
      ),
    );
    await press('Send receipt');
    expect(props.saved).toEqual([
      { table: 'receipt_emails', values: { sale_id: SALE, email: 'ada@example.com' } },
    ]);
    expect(screen.getByText('Receipt IKJ-3-1 will be emailed once the sale uploads.')).toBeTruthy();
  });

  it('POS-07 a reprint asks for a printer first, and says when the receipt is not on this phone', async () => {
    const { printer, sent } = fakePrinter();
    const props = setUp({ till: snapshot({ tills: [openTill], sales: [soldToday] }), printer });
    await show(props);
    await press('Sales and returns');
    await press('Reprint IKJ-3-1');
    expect(
      screen.getByText('Choose a printer first, from the Printer button on the till.'),
    ).toBeTruthy();
    await act(() => props.store.choosePrinter(XP58));
    await press('Reprint IKJ-3-1');
    expect(screen.getByText('This receipt is not on this phone.')).toBeTruthy();
    expect(sent).toEqual([]);
  });
});

describe('promotions at the till', () => {
  const WATER_WEEK = uuid(60);
  const FUEL_BREAD = uuid(61);
  const running = {
    startsAt: new Date('2026-12-01T00:00:00Z'),
    endsAt: new Date('2027-01-01T00:00:00Z'),
    cancelledAt: null,
  };
  const buy3: StationPromotion = {
    id: WATER_WEEK,
    name: 'Water week',
    kind: 'buy_x_get_y',
    productId: WATER,
    buyQuantityMilli: 3000n,
    freeProductId: BREAD,
    freeQuantityMilli: 1000n,
    minFuelKobo: null,
    ...running,
  };
  const withFuel: StationPromotion = {
    id: FUEL_BREAD,
    name: 'Bread with fuel',
    kind: 'fuel_free_item',
    productId: null,
    buyQuantityMilli: null,
    freeProductId: BREAD,
    freeQuantityMilli: 1000n,
    minFuelKobo: 5_000_00n,
    ...running,
  };
  const freeItemOf: FreeItemOf = (productId) => {
    const item = catalogue.item(productId, null);
    return item
      ? { item, priceKobo: shelfPriceKobo(prices, item, STATION, new Date(NOW)) ?? 0n }
      : null;
  };
  let n = 70;
  const ids = () => uuid(n++);
  const water = catalogue.byBarcode('6151100000011')!;

  it('POS-06 buy-X-get-Y puts the free item in for each whole lot bought, at nothing, and keeps it in step', () => {
    let cart = addItem(EMPTY_CART, water, 350_00n, () => uuid(50));
    cart = setQuantity(cart, uuid(50), 2000n);
    expect(applyPromotions(cart, [buy3], freeItemOf, ids)).toBe(cart);
    cart = applyPromotions(setQuantity(cart, uuid(50), 3000n), [buy3], freeItemOf, ids);
    expect(cart.lines).toHaveLength(2);
    const free = cart.lines[1]!;
    expect(free).toMatchObject({
      promotionId: WATER_WEEK,
      quantityMilli: 1000n,
      discountKobo: 1_200_00n,
    });
    expect(cartTotals(cart, DEFAULT_VAT_RATE_BP).totalKobo).toBe(1_050_00n);
    // Nothing more to change: the same sale comes back.
    expect(applyPromotions(cart, [buy3], freeItemOf, ids)).toBe(cart);
    // Seven bottles earn two loaves, on the same line.
    cart = applyPromotions(setQuantity(cart, uuid(50), 7000n), [buy3], freeItemOf, ids);
    expect(cart.lines[1]).toMatchObject({ id: free.id, quantityMilli: 2000n });
    // A pack of twelve is twelve bottles: four more loaves.
    cart = applyPromotions(
      addItem(cart, catalogue.item(WATER, CRATE)!, 4_000_00n, () => uuid(51)),
      [buy3],
      freeItemOf,
      ids,
    );
    expect(cart.lines.find((line) => line.promotionId)).toMatchObject({ quantityMilli: 6000n });
    // The free line is not the cashier's to change, and is no discount the cashier gave.
    expect(setQuantity(cart, free.id, 9000n)).toBe(cart);
    expect(setLineDiscount(cart, free.id, 0n)).toBeNull();
    expect(discountsNeedManager(cart, 0)).toBe(false);
    expect(saleColumns(cart).lines.find((line) => line.promotion_id)).toMatchObject({
      product_id: BREAD,
      unit_id: null,
      line_discount_kobo: '720000',
      fuel_sale_id: null,
    });
    // A promotion stopped before the sale is paid takes its free item away.
    expect(applyPromotions(cart, [], freeItemOf, ids).lines.some((line) => line.promotionId)).toBe(
      false,
    );
  });

  it('POS-06 a fuel sale above the amount earns the free item once; exactly the amount does not', () => {
    const offers = [
      { id: uuid(80), amountKobo: 5_000_00n, soldAt: '2026-12-28T08:30:00Z', used: false },
      { id: uuid(81), amountKobo: 5_000_01n, soldAt: '2026-12-28T08:40:00Z', used: false },
      { id: uuid(82), amountKobo: 9_000_00n, soldAt: '2026-12-28T08:50:00Z', used: true },
    ];
    expect(fuelSalesFor(EMPTY_CART, withFuel, offers).map((each) => each.id)).toEqual([uuid(81)]);
    const cart = addFuelFreeItem(EMPTY_CART, withFuel, offers[1]!, freeItemOf, ids)!;
    expect(saleColumns(cart).lines[0]).toMatchObject({
      promotion_id: FUEL_BREAD,
      fuel_sale_id: uuid(81),
      line_discount_kobo: '120000',
    });
    expect(cartTotals(cart, DEFAULT_VAT_RATE_BP).totalKobo).toBe(0n);
    expect(fuelSalesFor(cart, withFuel, offers)).toEqual([]);
    expect(addFuelFreeItem(cart, withFuel, offers[1]!, freeItemOf, ids)).toBeNull();
    expect(addFuelFreeItem(EMPTY_CART, withFuel, offers[0]!, freeItemOf, ids)).toBeNull();
  });

  it('POS-06 the till gives the free item by itself and saves it with its promotion', async () => {
    const props = setUp({ till: snapshot({ tills: [openTill], promotions: [buy3] }) });
    await show(props);
    await scan('6151100000011');
    await scan('6151100000011');
    await scan('6151100000011');
    expect(screen.getByText('Free')).toBeTruthy();
    expect(screen.getByText('1 loaf free · Water week')).toBeTruthy();
    await press(/Charge ₦1,050\.00/);
    await act(() => fireEvent.changeText(screen.getByLabelText('Cash handed over (₦)'), '1050'));
    await press('Add payment');
    await press('Finish sale');
    const sale = props.saved.find((each) => each.table === 'mart_sales')!.values;
    expect(sale).toMatchObject({ total_kobo: '105000', approved_by: null });
    expect(JSON.parse(sale.lines as string)).toEqual([
      expect.objectContaining({ product_id: WATER, quantity_milli: '3000', promotion_id: null }),
      expect.objectContaining({
        product_id: BREAD,
        quantity_milli: '1000',
        line_discount_kobo: '120000',
        promotion_id: WATER_WEEK,
      }),
    ]);
  });

  it("POS-06 a free item with fuel: the cashier picks one of today's fuel sales that earns it", async () => {
    const props = setUp({
      till: snapshot({
        tills: [openTill],
        promotions: [withFuel],
        fuelSales: [
          {
            id: uuid(81),
            amountKobo: 6_000_00n,
            soldAt: '2026-12-28T08:40:00Z',
            used: false,
            tradingDay: '2026-12-28',
          },
          // Yesterday's, and one too small, earn nothing.
          {
            id: uuid(83),
            amountKobo: 9_000_00n,
            soldAt: '2026-12-27T08:40:00Z',
            used: false,
            tradingDay: '2026-12-27',
          },
          {
            id: uuid(84),
            amountKobo: 4_000_00n,
            soldAt: '2026-12-28T08:45:00Z',
            used: false,
            tradingDay: '2026-12-28',
          },
        ],
      }),
    });
    await show(props);
    await scan('6151100000011');
    await press('Free with fuel');
    expect(screen.getAllByRole('button', { name: /Fuel sale/ })).toHaveLength(1);
    await press(/Fuel sale ₦6,000\.00/);
    expect(screen.getByText('1 loaf free · Bread with fuel')).toBeTruthy();
    await press(/Charge ₦350\.00/);
    await act(() => fireEvent.changeText(screen.getByLabelText('Cash handed over (₦)'), '350'));
    await press('Add payment');
    await press('Finish sale');
    const sale = props.saved.find((each) => each.table === 'mart_sales')!.values;
    expect(JSON.parse(sale.lines as string)[1]).toMatchObject({
      promotion_id: FUEL_BREAD,
      fuel_sale_id: uuid(81),
    });
  });

  it('POS-06 a free item with fuel on its own is a ₦0 sale: no payment, straight to Finish', async () => {
    const props = setUp({
      till: snapshot({
        tills: [openTill],
        promotions: [withFuel],
        fuelSales: [
          {
            id: uuid(85),
            amountKobo: 10_000_00n,
            soldAt: '2026-12-28T08:40:00Z',
            used: false,
            tradingDay: '2026-12-28',
          },
        ],
      }),
    });
    await show(props);
    await press('Free with fuel');
    await press(/Fuel sale ₦10,000\.00/);
    await press(/Charge ₦0\.00/);
    expect(screen.queryByText('Add payment')).toBeNull();
    await press('Finish sale');
    const sale = props.saved.find((each) => each.table === 'mart_sales')!.values;
    expect(sale).toMatchObject({ total_kobo: '0' });
    expect(JSON.parse(sale.payments as string)).toEqual([]);
    expect(JSON.parse(sale.lines as string)).toEqual([
      expect.objectContaining({
        product_id: BREAD,
        promotion_id: FUEL_BREAD,
        fuel_sale_id: uuid(85),
      }),
    ]);
  });
});

describe('a return of goods that earned a free item', () => {
  const BUY3 = uuid(90);
  const FREE_LINE = uuid(91);
  const buy3: StationPromotion = {
    id: BUY3,
    name: 'Water week',
    kind: 'buy_x_get_y',
    productId: WATER,
    buyQuantityMilli: 3000n,
    freeProductId: BREAD,
    freeQuantityMilli: 1000n,
    minFuelKobo: null,
    startsAt: new Date('2026-12-01T00:00:00Z'),
    endsAt: new Date('2027-01-01T00:00:00Z'),
    cancelledAt: null,
  };
  /** Three waters bought and a loaf free with them. */
  const earned = (): ReceiptForReturn =>
    receipt({
      lines: [
        { ...receipt().lines[0]!, quantityMilli: 3000n, netKobo: 1_050_00n },
        {
          ...receipt().lines[1]!,
          id: FREE_LINE,
          netKobo: 0n,
          promotionId: BUY3,
        },
      ],
    });

  it('POS-09 POS-06 goods back that un-earn a free item ask for it back; others do not', () => {
    const sale = earned();
    expect(freeItemsToAsk(sale, { [WATER_LINE]: 1000n }, [buy3])).toEqual([
      { lineId: FREE_LINE, name: 'Agege bread', unitName: 'loaf', quantityMilli: 1000n },
    ]);
    // Nothing bought comes back, or the free loaf comes back too: nothing to ask.
    expect(freeItemsToAsk(sale, {}, [buy3])).toEqual([]);
    expect(freeItemsToAsk(sale, { [WATER_LINE]: 1000n, [FREE_LINE]: 1000n }, [buy3])).toEqual([]);
    // Six bought earn two; one back leaves five, which still earn one of the two.
    const six = receipt({
      lines: [
        { ...sale.lines[0]!, quantityMilli: 6000n },
        { ...sale.lines[1]!, quantityMilli: 2000n },
      ],
    });
    expect(freeItemsToAsk(six, { [WATER_LINE]: 1000n }, [buy3])).toEqual([
      expect.objectContaining({ quantityMilli: 1000n }),
    ]);
    expect(freeItemsToAsk(six, { [WATER_LINE]: 0n }, [buy3])).toEqual([]);
    // A free item with fuel, or a promotion no longer on the phone, asks nothing.
    const fuel = receipt({ lines: [sale.lines[0]!, { ...sale.lines[1]!, withFuel: true }] });
    expect(freeItemsToAsk(fuel, { [WATER_LINE]: 1000n }, [buy3])).toEqual([]);
    expect(freeItemsToAsk(sale, { [WATER_LINE]: 1000n }, [])).toEqual([]);
  });

  it('POS-09 POS-06 the note does not stop the refund', async () => {
    const props = setUp({
      till: snapshot({ tills: [openTill], promotions: [buy3] }),
      session: manager(),
      receipts: [earned()],
    });
    await show(props);
    await press('Sales and returns');
    await press('Take a return');
    await act(() => fireEvent.changeText(screen.getByLabelText('Receipt number'), 'IKJ-3-1'));
    await press('Find receipt');
    await press('One more, Eva water 75cl');
    expect(screen.getByText(/got 1 loaf Agege bread free with these goods/)).toBeTruthy();
    await act(() => fireEvent.press(screen.getByRole('radio', { name: 'Changed their mind' })));
    await press('Refund ₦350.00');
    expect(props.saved.map((each) => each.table)).toEqual(['mart_returns']);
  });
});

describe('the forecourt till (POS-12)', () => {
  const SHIFT = uuid(70);
  const attendant = cashier(['shift.open', 'shift.close', 'fuel.sale.record']);
  const forecourtTill: TillState = {
    ...openTill,
    id: uuid(71),
    openingFloatKobo: 0n,
    shiftId: SHIFT,
  };
  // The water is marked for the forecourt; the bread is not.
  const atForecourt = buildCatalogue(
    products.map((row) => (row.id === WATER ? { ...row, forecourt: 1 } : row)),
    [],
    [
      { product_id: WATER, code: '6151100000011' },
      { product_id: BREAD, code: '6151100000028' },
    ],
  );

  it('POS-12 the till of a shift opens by itself, with no float, for that shift', async () => {
    const props = setUp({
      till: snapshot({ tills: [openTill], catalogue: atForecourt, openShiftIds: [SHIFT] }),
      session: attendant,
      forecourtShiftId: SHIFT,
    });
    await show(props);
    expect(props.saved).toEqual([
      {
        table: 'till_sessions',
        values: expect.objectContaining({
          cashier_id: CASHIER,
          opening_float_kobo: '0',
          shift_id: SHIFT,
          station_id: STATION,
          status: 'open',
        }),
      },
    ]);
  });

  it('POS-12 only items marked for the forecourt are rung up there; it has no close or returns', async () => {
    const props = setUp({
      till: snapshot({ tills: [forecourtTill], catalogue: atForecourt, openShiftIds: [SHIFT] }),
      session: attendant,
      forecourtShiftId: SHIFT,
    });
    await show(props);
    expect(screen.getByText('Shop items')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close the till' })).toBeNull();
    await scan('6151100000028');
    expect(screen.queryByText('Agege bread')).toBeNull();
    await scan('6151100000011');
    expect(screen.getByText('Eva water 75cl')).toBeTruthy();
    await act(() => fireEvent.changeText(screen.getByLabelText('Search by name or SKU'), 'agege'));
    expect(screen.getByText('No item matches “agege”.')).toBeTruthy();
    await act(() => fireEvent.changeText(screen.getByLabelText('Search by name or SKU'), ''));
    await press('Sales');
    expect(screen.queryByRole('button', { name: 'Take a return' })).toBeNull();
  });

  it('POS-12 a second phone in the same shift opens its own till, not the other phone’s', async () => {
    const props = setUp({
      till: snapshot({
        tills: [{ ...forecourtTill, deviceId: uuid(73) }],
        catalogue: atForecourt,
        openShiftIds: [SHIFT],
      }),
      session: attendant,
      forecourtShiftId: SHIFT,
    });
    await show(props);
    expect(props.saved).toEqual([
      {
        table: 'till_sessions',
        values: expect.objectContaining({ shift_id: SHIFT, device_id: DEVICE }),
      },
    ]);
  });

  it('POS-12 a shift a manager closed elsewhere opens no new till here, and says the till is closed', async () => {
    const props = setUp({
      till: snapshot({ tills: [], catalogue: atForecourt, openShiftIds: [] }),
      session: attendant,
      forecourtShiftId: SHIFT,
    });
    await show(props);
    expect(props.saved).toEqual([]);
    expect(
      screen.getByText('This shift is closed, so its shop items till is closed too.'),
    ).toBeTruthy();
  });

  it('POS-12 when the shift closes while its till is on screen, selling stops and no other till opens', async () => {
    const props = setUp({
      till: snapshot({ tills: [forecourtTill], catalogue: atForecourt, openShiftIds: [SHIFT] }),
      session: attendant,
      forecourtShiftId: SHIFT,
    });
    await show(props);
    expect(screen.getByLabelText('Search by name or SKU')).toBeTruthy();
    // The count synced down: the till is closed, and the shift with it.
    await act(() => props.store.set({ tills: [], openShiftIds: [] }));
    expect(screen.queryByLabelText('Search by name or SKU')).toBeNull();
    expect(
      screen.getByText('This shift is closed, so its shop items till is closed too.'),
    ).toBeTruthy();
    expect(props.saved).toEqual([]);
  });

  it('POS-12 POS-01 the mart till leaves a forecourt till alone', async () => {
    const props = setUp({ till: snapshot({ tills: [forecourtTill] }) });
    await show(props);
    expect(screen.getByText('Open the till')).toBeTruthy();
  });

  it('POS-12 BR-SHF-06 the shift counts the cash of its own forecourt till only', () => {
    const takings = { ...NO_TAKINGS, cashKobo: 700_00n, cardKobo: 300_00n };
    const tills = [
      { ...forecourtTill, takings },
      { ...openTill, takings: { ...NO_TAKINGS, cashKobo: 9_000_00n } },
    ];
    expect(forecourtCashOf(tills, SHIFT)).toBe(700_00n);
    expect(forecourtCashOf(tills, uuid(72))).toBe(0n);
  });
});
