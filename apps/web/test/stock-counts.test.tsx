import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { NotificationItem, StockCountDetail, StockCountItemRow } from '@dip-ledger/contracts';
import { CountPanel } from '../components/stock-counts';
import { pageFor } from '../components/notifications';
import {
  countEntriesOf,
  countStartInputOf,
  itemByCode,
  NO_COUNT,
  notCountedItems,
  takesFigure,
} from '../lib/stock-counts';
import { stockApi } from '../lib/stock-api';
import type { Me } from '../lib/api';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(1);
const BREAD = uuid(10);
const WATER = uuid(11);

const item = (more: Partial<StockCountItemRow> = {}): StockCountItemRow => ({
  productId: BREAD,
  productName: 'Bread',
  unit: 'loaf',
  barcodes: [],
  state: 'not_counted',
  counters: 0,
  mine: [],
  countedMilli: null,
  countedAt: null,
  systemMilli: null,
  differenceMilli: null,
  valueKobo: null,
  costMissing: false,
  typedCostKobo: null,
  averageKobo: null,
  waitingMilli: '0',
  ...more,
});

const count = (more: Partial<StockCountDetail> = {}): StockCountDetail => ({
  id: uuid(50),
  stationId: STATION,
  stationName: 'Ikeja',
  kind: 'full',
  opening: false,
  categoryName: null,
  doubleCount: false,
  recountDifferences: false,
  note: null,
  status: 'open',
  startedAt: '2026-12-29T08:00:00Z',
  startedByName: 'Musa',
  submittedAt: null,
  submittedByName: null,
  decidedAt: null,
  decidedByName: null,
  decisionNote: null,
  postedAt: null,
  itemCount: 2,
  countedCount: 0,
  valueKobo: null,
  costMissing: false,
  mayDecide: false,
  items: [
    item(),
    item({
      productId: WATER,
      productName: 'Water 75cl',
      unit: 'bottle',
      barcodes: ['6151100000011'],
    }),
  ],
  overlaps: [],
  ...more,
});

const noop = async () => true;
const panel = (shown: StockCountDetail, mayCount = true) =>
  renderToStaticMarkup(
    <CountPanel
      count={shown}
      mayCount={mayCount}
      onClose={() => undefined}
      onEnter={noop}
      onSubmit={noop}
      onDecide={noop}
      onCancel={noop}
      makeId={() => uuid(99)}
    />,
  );

describe('starting a count', () => {
  it('INV-05 a full count, a category or chosen items; opening stock is a full count only', () => {
    expect(countStartInputOf(STATION, { ...NO_COUNT, opening: true })).toMatchObject({
      kind: 'full',
      opening: true,
      categoryId: null,
      productIds: [],
    });
    expect(
      countStartInputOf(STATION, {
        ...NO_COUNT,
        scope: 'category',
        categoryId: uuid(3),
        opening: true,
      }),
    ).toMatchObject({ kind: 'cycle', opening: false, categoryId: uuid(3), productIds: [] });
    expect(
      countStartInputOf(STATION, { ...NO_COUNT, scope: 'items', productIds: [BREAD], note: ' ' }),
    ).toMatchObject({ kind: 'cycle', categoryId: null, productIds: [BREAD], note: null });
    expect(() => countStartInputOf(STATION, { ...NO_COUNT, scope: 'category' })).toThrow(
      'Choose the category.',
    );
    expect(() => countStartInputOf(STATION, { ...NO_COUNT, scope: 'items' })).toThrow(
      'Choose the items to count.',
    );
  });
});

describe('typing what was counted', () => {
  it('INV-06 figures become entries; an item to recount is round 2; a cost only on opening stock', () => {
    const shown = count({
      items: [item({ state: 'recount' }), item({ productId: WATER, productName: 'Water' })],
    });
    expect(
      countEntriesOf(
        shown,
        { [BREAD]: { quantity: '12', cost: '' }, [WATER]: { quantity: '0', cost: '200' } },
        () => 'id',
      ),
    ).toEqual([
      { id: 'id', productId: BREAD, round: 2, countedMilli: '12000', unitCostKobo: null },
      { id: 'id', productId: WATER, round: 1, countedMilli: '0', unitCostKobo: null },
    ]);
    expect(
      countEntriesOf(
        { ...shown, opening: true },
        { [WATER]: { quantity: '2.5', cost: '200' } },
        () => 'id',
      ),
    ).toEqual([
      { id: 'id', productId: WATER, round: 1, countedMilli: '2500', unitCostKobo: '20000' },
    ]);
    expect(() =>
      countEntriesOf(shown, { [BREAD]: { quantity: 'ten', cost: '' } }, () => 'id'),
    ).toThrow('Enter how many Bread you counted');
    expect(() => countEntriesOf(shown, {}, () => 'id')).toThrow(
      'Type a figure for at least one item.',
    );
  });

  it('INV-05 INV-06 a scanned barcode finds its item; a first counter waits for the second', () => {
    expect(itemByCode(count().items, ' 6151100000011 ')?.productId).toBe(WATER);
    expect(itemByCode(count().items, '000')).toBeNull();
    const mine = {
      id: 'e',
      round: 1 as const,
      countedMilli: '1000',
      countedAt: '',
      unitCostKobo: null,
    };
    expect(takesFigure(item({ state: 'second_count', mine: [mine] }))).toBe(false);
    expect(takesFigure(item({ state: 'second_count' }))).toBe(true);
    expect(takesFigure(item({ state: 'ready', mine: [mine] }))).toBe(true);
  });
});

describe('the count panel', () => {
  it('INV-06 while open it is blind: no books column, only the counter’s own figure; a cost column on opening stock', () => {
    const open = panel(
      count({
        items: [
          item({
            state: 'ready',
            counters: 1,
            mine: [{ id: 'e', round: 1, countedMilli: '7000', countedAt: '', unitCostKobo: null }],
          }),
        ],
      }),
    );
    expect(open).toContain('Your figure');
    expect(open).toContain('7 loaves');
    expect(open).not.toContain('Books');
    expect(open).toContain('Scan a barcode');
    expect(open).toContain('Finish counting');
    expect(open).not.toContain('Cost of one');
    expect(panel(count({ opening: true }))).toContain('Cost of one, ₦');
    // Someone who may only approve sees no figure fields and no scan.
    expect(panel(count(), false)).not.toContain('Scan a barcode');
  });

  it('BR-MRT-05 INV-06 waiting for approval it shows the books, the differences and their value, and approve only for a decider', () => {
    const waiting = count({
      status: 'pending_approval',
      valueKobo: '2200000',
      countedCount: 1,
      items: [
        item({
          state: 'ready',
          countedMilli: '60000',
          systemMilli: '100000',
          differenceMilli: '-40000',
          valueKobo: '1000000',
        }),
        item({ productId: WATER, productName: 'Water 75cl' }),
      ],
    });
    const shown = panel(waiting);
    expect(shown).toContain('Books');
    expect(shown).toContain('-40 loaves');
    expect(shown).toContain('₦10,000.00');
    expect(shown).toContain('₦22,000.00');
    // An item nobody counted is not listed once counting is over.
    expect(shown).not.toContain('Water 75cl');
    expect(shown).not.toContain('Approve: post the differences');
    expect(shown).toContain('Someone who did not take part');
    expect(panel({ ...waiting, mayDecide: true })).toContain('Approve: post the differences');
    expect(panel({ ...waiting, costMissing: true })).toContain('An item has no cost yet');
  });

  it('INV-06 an opening count waits whatever its value, with each cost typed beside the item’s average', () => {
    const waiting = count({
      status: 'pending_approval',
      opening: true,
      valueKobo: '19800000',
      countedCount: 1,
      items: [
        item({
          state: 'ready',
          countedMilli: '10000',
          systemMilli: '1000000',
          differenceMilli: '-990000',
          valueKobo: '19800000',
          typedCostKobo: '1',
          averageKobo: '20000',
        }),
      ],
    });
    const shown = panel(waiting);
    expect(shown).toContain('An opening count always waits for approval');
    expect(shown).toContain('Cost typed, one');
    expect(shown).toContain('₦0.01');
    expect(shown).toContain('Average now, one');
    expect(shown).toContain('₦200.00');
    // Without supplier.manage the server sends neither cost, and the columns are not there.
    const blindToCost = count({
      ...waiting,
      items: waiting.items.map((one) => ({ ...one, typedCostKobo: null, averageKobo: null })),
    });
    expect(panel(blindToCost)).not.toContain('Cost typed, one');
  });
});

describe('goods waiting for approval, and items not counted (CTO, 29 Dec)', () => {
  const overlap = {
    productId: BREAD,
    productName: 'Bread',
    unit: 'loaf',
    receiptId: uuid(70),
    receivedAt: '2026-12-29T09:00:00.000Z',
    waitingMilli: '120000',
    countId: uuid(50),
    countedMilli: '130000',
    countedAt: '2026-12-29T10:00:00.000Z',
  };

  it('INV-04 INV-05 an open count tells how many are waiting for approval and not to count them, still blind', () => {
    const shown = panel(count({ items: [item({ waitingMilli: '120000' })] }));
    expect(shown).toContain('120 loaves are waiting for approval. Do not count them.');
    expect(shown).not.toContain('Books');
    expect(panel(count())).not.toContain('waiting for approval');
  });

  it('INV-04 INV-05 the approver of a count is warned of goods that waited while counted, with both quantities', () => {
    const waiting = count({
      status: 'pending_approval',
      valueKobo: '1000000',
      countedCount: 1,
      mayDecide: true,
      items: [
        item({
          state: 'ready',
          countedMilli: '130000',
          systemMilli: '10000',
          differenceMilli: '120000',
          valueKobo: '1000000',
        }),
      ],
      overlaps: [overlap],
    });
    const shown = panel(waiting);
    expect(shown).toContain('were waiting for approval when they were counted');
    expect(shown).toContain('Bread: 120 loaves waiting since');
    expect(shown).toContain('130 loaves counted');
    expect(panel({ ...waiting, overlaps: [] })).not.toContain('when they were counted');
  });

  it('INV-05 an item nobody counted keeps its stock: named in the posted count, and not before', () => {
    const posted = count({
      status: 'posted',
      countedCount: 1,
      items: [
        item({
          state: 'ready',
          counters: 1,
          countedMilli: '10000',
          systemMilli: '10000',
          differenceMilli: '0',
        }),
        item({ productId: WATER, productName: 'Water 75cl', unit: 'bottle' }),
      ],
    });
    expect(notCountedItems(posted).map((each) => each.productName)).toEqual(['Water 75cl']);
    expect(panel(posted)).toContain('Not counted, so they kept their stock (1): Water 75cl.');
    // While counting, an item someone counted, or that this person typed, is counted.
    expect(
      notCountedItems(
        count({
          items: [item({ counters: 1 }), item({ productId: WATER, productName: 'Water 75cl' })],
        }),
      ).map((each) => each.productName),
    ).toEqual(['Water 75cl']);
    expect(panel(count())).not.toContain('Not counted, so they kept');
  });
});

describe('the counts reach the API', () => {
  it('INV-05 INV-06 the counts and those to approve are asked for at the chosen station; review for an approver', async () => {
    const paths: string[] = [];
    const json = async <T,>(_method: string, path: string) => {
      paths.push(path);
      return [] as T;
    };
    const api = stockApi(json, async () => new Response());
    await api.counts(STATION);
    await api.countsToApprove(STATION);
    await api.count(uuid(50), true);
    await api.count(uuid(50));
    expect(paths).toEqual([
      `/mart/stock-counts?stationId=${STATION}`,
      `/mart/stock-counts/to-approve?stationId=${STATION}`,
      `/mart/stock-counts/${uuid(50)}/review`,
      `/mart/stock-counts/${uuid(50)}`,
    ]);
  });

  it('INV-06 a count’s notification opens it on Shop stock’s counts', () => {
    const me: Me = {
      user: { id: 'u', name: 'Adaeze', email: null },
      activeTenantId: 't',
      membershipId: 'm',
      businesses: [],
      roles: [],
      permissions: { 'stock.adjustment.approve': 'all' },
    };
    const notification = {
      id: 'n1',
      type: 'approval_requested',
      title: 'Stock count to approve',
      body: '',
      detail: null,
      stationId: STATION,
      entityType: 'stock_count',
      entityId: uuid(50),
      tradingDay: null,
      createdAt: '2026-12-29T09:00:00Z',
      readAt: null,
    } as unknown as NotificationItem;
    expect(pageFor(me, notification)).toBe(
      `/stock?tab=counts&station=${STATION}&count=${uuid(50)}`,
    );
    expect(pageFor({ ...me, permissions: {} }, notification)).toBeNull();
  });
});
