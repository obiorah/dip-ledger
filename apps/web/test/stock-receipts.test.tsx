import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  GoodsReceiptRow,
  PurchaseOrderRow,
  StockItemOption,
  StockLevelRow,
} from '@dip-ledger/contracts';
import { ReceiptPanel, StockLevelTable } from '../components/stock-receipts';
import {
  isFurtherPart,
  leftOnLineMilli,
  linesOver,
  receiptFormOf,
  receiptInputOf,
  withAnotherExpiry,
} from '../lib/stock';
import { stockApi } from '../lib/stock-api';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(1);
const BREAD = uuid(10);
const WATER = uuid(11);
const YOGHURT = uuid(12);
const CRATE = uuid(20);

const items: StockItemOption[] = [
  { id: BREAD, name: 'Bread', unit: 'loaf', trackExpiry: false, packs: [] },
  {
    id: WATER,
    name: 'Water 75cl',
    unit: 'bottle',
    trackExpiry: false,
    packs: [{ id: CRATE, name: 'pack of 12', factorMilli: '12000' }],
  },
  { id: YOGHURT, name: 'Yoghurt', unit: 'cup', trackExpiry: true, packs: [] },
];

const line = (n: number, change: Partial<PurchaseOrderRow['lines'][number]> = {}) => ({
  id: uuid(30 + n),
  lineNo: n,
  productId: BREAD,
  productName: 'Bread',
  unitId: null,
  unitName: 'loaf',
  factorMilli: '1000',
  quantityMilli: '100000',
  unitCostKobo: '25000',
  lineTotalKobo: '2500000',
  receivedBaseMilli: '0',
  waitingBaseMilli: '0',
  ...change,
});

const order = (lines: PurchaseOrderRow['lines']): PurchaseOrderRow =>
  ({
    id: uuid(40),
    stationId: STATION,
    stationName: 'Ikeja',
    supplierId: uuid(5),
    supplierName: 'Chivita',
    number: 'PO-00007',
    status: 'partly_received',
    lines,
  }) as PurchaseOrderRow;

describe('goods received in the back office', () => {
  it('INV-03 the form starts at what is left on each line, at the order price', () => {
    const form = receiptFormOf(
      order([
        line(1, { receivedBaseMilli: '40000', waitingBaseMilli: '15000' }),
        line(2, {
          productId: WATER,
          unitId: CRATE,
          unitName: 'pack of 12',
          factorMilli: '12000',
          quantityMilli: '10000',
          unitCostKobo: '240000',
        }),
      ]),
    );
    expect(form.lines.map((each) => [each.quantity, each.unitCost, each.unitId])).toEqual([
      ['45', '250.00', ''],
      ['10', '2400.00', CRATE],
    ]);
    // 1.5 packs of 12 received of 10: 8.5 left.
    expect(
      leftOnLineMilli(
        line(1, { factorMilli: '12000', quantityMilli: '10000', receivedBaseMilli: '18000' }),
      ),
    ).toBe(8_500n);
  });

  it('INV-04 a line over 10% with what came before waits; exactly 10% does not', () => {
    const before = order([line(1, { receivedBaseMilli: '55000' })]);
    const form = receiptFormOf(before);
    expect(
      linesOver({ ...form, lines: [{ ...form.lines[0]!, quantity: '55' }] }, before, items).size,
    ).toBe(0);
    expect(
      linesOver({ ...form, lines: [{ ...form.lines[0]!, quantity: '56' }] }, before, items),
    ).toEqual(new Set([0]));
    expect(
      linesOver(
        { ...form, lines: [{ ...form.lines[0]!, quantity: '1', unitCost: '275.01' }] },
        before,
        items,
      ).size,
    ).toBe(1);
  });

  it('INV-04 INV-09 an order line with two expiry dates: another part, checked on their sum', () => {
    const before = order([line(1)]);
    const form = withAnotherExpiry(receiptFormOf(before), 0);
    expect(form.lines).toHaveLength(2);
    expect(form.lines[1]).toMatchObject({
      orderLineId: form.lines[0]!.orderLineId,
      productId: BREAD,
      quantity: '',
      expiresOn: '',
      unitCost: '250.00',
    });
    expect([isFurtherPart(form, 0), isFurtherPart(form, 1)]).toEqual([false, true]);
    const parts = (first: string, second: string) => ({
      ...form,
      lines: [
        { ...form.lines[0]!, quantity: first, expiresOn: '2027-01-04' },
        { ...form.lines[1]!, quantity: second, expiresOn: '2027-01-06' },
      ],
    });
    // 60 + 50 = 110 of 100: exactly 10% above; 60 + 51 takes the second part over.
    expect(linesOver(parts('60', '50'), before, items).size).toBe(0);
    expect(linesOver(parts('60', '51'), before, items)).toEqual(new Set([1]));
  });

  it('INV-03 INV-09 empty lines are not received; an item that keeps batches needs its expiry date', () => {
    const form = {
      orderId: '',
      supplierId: uuid(5),
      supplierInvoiceNo: ' INV-1 ',
      note: '',
      lines: [
        {
          orderLineId: '',
          productId: YOGHURT,
          unitId: '',
          quantity: '24',
          unitCost: '300',
          batchNo: 'B-1',
          expiresOn: '',
        },
        {
          orderLineId: '',
          productId: '',
          unitId: '',
          quantity: '',
          unitCost: '',
          batchNo: '',
          expiresOn: '',
        },
      ],
    };
    expect(() => receiptInputOf(STATION, form, items)).toThrow(/expiry date on line 1/);
    const input = receiptInputOf(
      STATION,
      { ...form, lines: [{ ...form.lines[0]!, expiresOn: '2027-01-15' }, form.lines[1]!] },
      items,
    );
    expect(input).toEqual({
      stationId: STATION,
      supplierId: uuid(5),
      orderId: null,
      supplierInvoiceNo: 'INV-1',
      note: null,
      lines: [
        {
          orderLineId: null,
          productId: YOGHURT,
          unitId: null,
          quantityMilli: '24000',
          unitCostKobo: '30000',
          batchNo: 'B-1',
          expiresOn: '2027-01-15',
        },
      ],
    });
    expect(() => receiptInputOf(STATION, { ...form, lines: [form.lines[1]!] }, items)).toThrow(
      'Enter how many came of at least one item.',
    );
  });

  it('BR-MRT-01 an item never received says Cost missing, never ₦0; the average shows with supplier.manage', () => {
    const rows: StockLevelRow[] = [
      {
        productId: BREAD,
        productName: 'Bread',
        unit: 'loaf',
        onHandMilli: '110000',
        beingCounted: false,
        averageMillikobo: '26250000',
        costMissing: false,
        incomingMilli: '0',
        outgoingMilli: '0',
      },
      {
        productId: WATER,
        productName: 'Water 75cl',
        unit: 'bottle',
        onHandMilli: '0',
        beingCounted: false,
        averageMillikobo: null,
        costMissing: true,
        incomingMilli: '0',
        outgoingMilli: '0',
      },
    ];
    const owner = renderToStaticMarkup(<StockLevelTable rows={rows} showsCost />);
    expect(owner).toContain('₦262.50 a loaf');
    expect(owner).toContain('Cost missing');
    expect(owner).not.toContain('₦0.00');
    const manager = renderToStaticMarkup(
      <StockLevelTable
        rows={rows.map((row) => ({ ...row, averageMillikobo: null }))}
        showsCost={false}
      />,
    );
    expect(manager).not.toContain('262.50');
    expect(manager).toContain('Cost missing');
  });

  it('INV-05 an item in an open count shows Being counted instead of its quantity', () => {
    const row: StockLevelRow = {
      productId: BREAD,
      productName: 'Bread',
      unit: 'loaf',
      onHandMilli: null,
      beingCounted: true,
      averageMillikobo: null,
      costMissing: false,
      incomingMilli: '0',
      outgoingMilli: '0',
    };
    const storekeeper = renderToStaticMarkup(<StockLevelTable rows={[row]} showsCost={false} />);
    expect(storekeeper).toContain('Being counted');
    expect(storekeeper).not.toContain('loaf');
    const approver = renderToStaticMarkup(
      <StockLevelTable rows={[{ ...row, onHandMilli: '110000' }]} showsCost={false} />,
    );
    expect(approver).toContain('(being counted)');
  });

  it('INV-01 a station with many items shows its stock 50 at a time, with a search', () => {
    const rows: StockLevelRow[] = Array.from({ length: 120 }, (_, n) => ({
      productId: uuid(1000 + n),
      productName: `Item ${String(n + 1).padStart(3, '0')}`,
      unit: 'piece',
      onHandMilli: '0',
      beingCounted: false,
      averageMillikobo: null,
      costMissing: true,
      incomingMilli: '0',
      outgoingMilli: '0',
    }));
    const html = renderToStaticMarkup(<StockLevelTable rows={rows} showsCost={false} />);
    expect(html).toContain('Item 050');
    expect(html).not.toContain('Item 051');
    expect(html).toContain('1 to 50 of 120');
    expect(html).toContain('Find an item');
  });

  it('ROLE-03 the person who received goods does not approve them', () => {
    const receipt = {
      id: uuid(50),
      stationId: STATION,
      stationName: 'Ikeja',
      supplierId: uuid(5),
      supplierName: 'Chivita',
      orderId: null,
      orderNumber: null,
      orderCancelled: false,
      supplierInvoiceNo: null,
      note: null,
      status: 'pending_approval',
      receivedAt: '2026-12-29T09:00:00.000Z',
      tradingDay: '2026-12-29',
      receivedBy: uuid(60),
      receivedByName: 'Ada',
      decidedAt: null,
      decidedByName: null,
      decisionNote: null,
      reversedAt: null,
      reversedByName: null,
      reverseReason: null,
      totalKobo: '0',
      lines: [],
      overlaps: [],
    } satisfies GoodsReceiptRow;
    const panel = (me: string) =>
      renderToStaticMarkup(
        <ReceiptPanel
          receipt={receipt}
          myUserId={me}
          mayApprove
          onClose={() => undefined}
          onDecide={async () => true}
          onReverse={async () => true}
        />,
      );
    expect(panel(uuid(60))).toContain('someone else approves them');
    expect(panel(uuid(61))).toContain('Approve: put them in stock');
  });

  it('INV-04 a receipt against an order cancelled while the phone was offline says why it waits', () => {
    const receipt = {
      id: uuid(51),
      stationId: STATION,
      stationName: 'Ikeja',
      supplierId: uuid(5),
      supplierName: 'Chivita',
      orderId: uuid(70),
      orderNumber: 'PO-00007',
      orderCancelled: true,
      supplierInvoiceNo: null,
      note: null,
      status: 'pending_approval',
      receivedAt: '2026-12-29T09:00:00.000Z',
      tradingDay: '2026-12-29',
      receivedBy: uuid(60),
      receivedByName: 'Ada',
      decidedAt: null,
      decidedByName: null,
      decisionNote: null,
      reversedAt: null,
      reversedByName: null,
      reverseReason: null,
      totalKobo: '0',
      lines: [],
      overlaps: [],
    } satisfies GoodsReceiptRow;
    const html = renderToStaticMarkup(
      <ReceiptPanel
        receipt={receipt}
        myUserId={uuid(61)}
        mayApprove
        onClose={() => undefined}
        onDecide={async () => true}
        onReverse={async () => true}
      />,
    );
    expect(html).toContain('The order was cancelled');
    expect(html).not.toContain('More than 10% above the order');
  });

  it('INV-04 INV-05 whoever approves a receipt is warned when its items were counted while it waited, with both quantities', () => {
    const receipt = {
      id: uuid(52),
      stationId: STATION,
      stationName: 'Ikeja',
      supplierId: uuid(5),
      supplierName: 'Chivita',
      orderId: null,
      orderNumber: null,
      orderCancelled: false,
      supplierInvoiceNo: null,
      note: null,
      status: 'pending_approval',
      receivedAt: '2026-12-29T09:00:00.000Z',
      tradingDay: '2026-12-29',
      receivedBy: uuid(60),
      receivedByName: 'Ada',
      decidedAt: null,
      decidedByName: null,
      decisionNote: null,
      reversedAt: null,
      reversedByName: null,
      reverseReason: null,
      totalKobo: '0',
      lines: [],
      overlaps: [
        {
          productId: BREAD,
          productName: 'Bread',
          unit: 'loaf',
          receiptId: uuid(52),
          receivedAt: '2026-12-29T09:00:00.000Z',
          waitingMilli: '120000',
          countId: uuid(80),
          countedMilli: '220000',
          countedAt: '2026-12-29T11:30:00.000Z',
        },
      ],
    } satisfies GoodsReceiptRow;
    const panel = (overlaps: GoodsReceiptRow['overlaps']) =>
      renderToStaticMarkup(
        <ReceiptPanel
          receipt={{ ...receipt, overlaps }}
          myUserId={uuid(61)}
          mayApprove
          onClose={() => undefined}
          onDecide={async () => true}
          onReverse={async () => true}
        />,
      );
    const html = panel(receipt.overlaps);
    expect(html).toContain('counted while these goods waited for approval');
    expect(html).toContain('Bread: 120 loaves waiting since');
    expect(html).toContain('220 loaves counted');
    expect(panel([])).not.toContain('counted while these goods waited');
  });
});

describe('the goods received page asks for one station', () => {
  it('INV-04 the receipts waiting for approval are asked for at the chosen station', async () => {
    const paths: string[] = [];
    const json = async <T,>(_method: string, path: string) => {
      paths.push(path);
      return [] as T;
    };
    const api = stockApi(json, async () => new Response());
    await api.receiptsToApprove('station-1');
    await api.receipts('station-1', 50);
    expect(paths).toEqual([
      '/mart/goods-receipts/to-approve?stationId=station-1',
      '/mart/goods-receipts?stationId=station-1&limit=50',
    ]);
  });
});
