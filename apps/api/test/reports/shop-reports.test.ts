// RPT-08 (P1.7): the shop's reports against the pages and ledgers they come from, and what a storekeeper sees.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { ReportDocument, ReportListItem, StockValuation } from '@dip-ledger/contracts';
import { tradingDayOf } from '@dip-ledger/domain';
import { deviceClient, signIn, type ApiClient } from '../support/world.js';
import { at, openTill, put, read, rows, tillWorld } from '../mart/till-world.js';
import { shopLedger } from './shop-ledger.js';

const t = tillWorld();
const { receive, sell, takeBack, close } = shopLedger(t);
afterAll(close);
beforeEach(async () => {
  await rows(
    `UPDATE role_assignments SET created_at = now() - interval '60 days' WHERE tenant_id = $1`,
  );
  // The manager has signed in on the phone, so their PIN can allow voids and returns.
  await deviceClient(t.baseUrl, t.world, t.world.manager);
  // The same prices, in force for the last two months.
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     SELECT tenant_id, product_id, price_kobo, effective_at - interval '60 days', set_by FROM prices
      WHERE tenant_id = $1`,
  );
});

const DAY = 1440;
const dayOf = (minute: number) => tradingDayOf(at(minute), '06:00');
const ALL_KEYS = [
  'shop-sales-by-item',
  'shop-sales-by-category',
  'shop-stock',
  'slow-movers',
  'write-offs-by-reason',
  'count-differences-by-item',
  'count-differences-by-counter',
];
const STOCK_KEYS = ALL_KEYS.slice(2);

const open = (client: ApiClient, key: string, from = dayOf(-60), to = dayOf(60)) =>
  client.get(`/reports/${key}?from=${from}&to=${to}&stationId=${t.world.stationId}`);
async function report(key: string, client = t.owner, from?: string, to?: string) {
  const response = await open(client, key, from, to);
  expect(response.status, key).toBe(200);
  return read<ReportDocument>(response);
}
async function made<T>(as: ApiClient, path: string, body: object): Promise<T> {
  const response = await as.post(path, body);
  if (response.status >= 300) throw new Error(`${response.status} ${await response.text()}`);
  return read<T>(response);
}
async function storekeeper() {
  await rows(
    `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
     VALUES ($1, $2, 'storekeeper', $3, now() - interval '30 days')`,
    [t.world.tenantId, t.world.attendant.membershipId, t.world.stationId],
  );
  return signIn(t.baseUrl, t.world.attendant.email, t.world.tenantId);
}
const managerWeb = () => signIn(t.baseUrl, t.world.manager.email, t.world.tenantId);
const count = (as: ApiClient, productIds: string[], more: object = {}) =>
  made<{ id: string }>(as, '/mart/stock-counts', {
    stationId: t.world.stationId,
    kind: 'cycle',
    productIds,
    ...more,
  });
const enter = (as: ApiClient, id: string, productId: string, countedMilli: string) =>
  made(as, `/mart/stock-counts/${id}/entries`, {
    entries: [{ id: randomUUID(), productId, countedMilli }],
  });

describe('RPT-08 shop sales', () => {
  it('RPT-08 RPT-13 sales by item and by category are net of returns and voids, and total what the tills took', async () => {
    await rows(
      `WITH c AS (INSERT INTO product_categories (tenant_id, name) VALUES ($1, 'Drinks') RETURNING id)
       UPDATE products SET category_id = c.id FROM c WHERE products.id = $2`,
      [t.world.tenantId, t.water],
    );
    const till = await openTill(-50);
    const first = await sell(till, t.water, 10, -40);
    await sell(till, t.bread, 3, -39);
    const voided = await sell(till, t.water, 6, -38);
    expect(
      await put('mart_sale_voids', -37, {
        till_session_id: till,
        sale_id: voided.saleId,
        reason: 'mistake',
        note: null,
        approved_by: t.world.manager.userId,
      }),
    ).toMatchObject({ status: 'applied' });
    await takeBack(till, first, 1, 'saleable', -30);
    // 9 waters at ₦1,075 = ₦9,675 with ₦675 VAT (7.5%); 3 loaves at ₦1,200, zero-rated.
    const byItem = await report('shop-sales-by-item');
    expect(byItem.rows).toEqual([
      {
        station: 'Main',
        category: 'Drinks',
        item: 'Eva water 75cl',
        sold: '9000',
        unit: 'bottle',
        sales: '967500',
        vat: '67500',
        share: '7288',
      },
      {
        station: 'Main',
        category: 'No category',
        item: 'Agege bread',
        sold: '3000',
        unit: 'loaf',
        sales: '360000',
        vat: '0',
        share: '2712',
      },
    ]);
    const byCategory = await report('shop-sales-by-category');
    expect(byCategory.rows).toMatchObject([
      { category: 'Drinks', items: '1', sales: '967500' },
      { category: 'No category', items: '1', sales: '360000' },
    ]);
    expect(byItem.totals).toMatchObject({ sales: '1327500', vat: '67500' });
    expect(byCategory.totals).toMatchObject({ sales: '1327500', vat: '67500' });
    expect((await report('payment-mix')).totals).toMatchObject({ total: '1327500' });
    expect(byItem.notes[0]).toBe('Not final: 1 till still open.');
  });
});

describe('RPT-08 the stock reports', () => {
  it('RPT-08 INV-13 shop stock is the Stock value page’s, now and at the end of a past day', async () => {
    await receive(t.water, 24, 50000, -3 * DAY);
    await receive(t.water, 24, 70000, -60);
    await receive(t.bread, 5, 90000, -2 * DAY);
    for (const day of [dayOf(60), dayOf(-2 * DAY)]) {
      const page = await read<StockValuation>(
        await t.owner.get(`/mart/valuation?stationId=${t.world.stationId}&day=${day}`),
      );
      const shown = await report('shop-stock', t.owner, day, day);
      expect(shown.totals).toEqual({ station: 'Total', value: page.totalValueKobo });
      expect(shown.rows.map(({ item, onHand, value }) => [item, onHand, value]).sort()).toEqual(
        page.rows.map((row) => [row.productName, row.onHandMilli, row.valueKobo]).sort(),
      );
    }
    expect((await report('shop-stock')).totals!.value).toBe('3330000');
  });

  it('RPT-08 slow movers says why it is empty: nothing in stock, or every item sold', async () => {
    expect((await report('slow-movers')).empty).toBe('No shop item was in stock.');
    await receive(t.water, 20, 50000, -60);
    const till = await openTill(-50);
    await sell(till, t.water, 2, -40);
    const { rows: slow, empty } = await report('slow-movers');
    expect(slow).toEqual([]);
    expect(empty).toBe('Every item was sold in this period.');
  });

  it('RPT-08 slow movers: in stock, no sale in 30 days, with its last sale; not what came in within them', async () => {
    const [malt, gum] = (
      await rows<{ id: string }>(
        `INSERT INTO products (tenant_id, kind, name, unit, vat_status)
         SELECT $1, 'mart', n, 'piece', 'standard' FROM unnest(ARRAY['Malt', 'Gum']) n RETURNING id`,
      )
    ).map((row) => row.id) as [string, string];
    for (const item of [t.water, t.bread, malt]) await receive(item, 20, 50000, -50 * DAY);
    await receive(gum, 20, 50000, -10 * DAY);
    const old = await openTill(-40 * DAY);
    await sell(old, t.water, 2, -40 * DAY + 5);
    await sell(old, t.bread, 2, -40 * DAY + 6);
    await sell(old, t.bread, 1, -3 * DAY + 5);
    // A sale undone is no sale: water stays slow.
    const undone = await sell(old, t.water, 1, -3 * DAY + 6);
    await put('mart_sale_voids', -3 * DAY + 7, {
      till_session_id: old,
      sale_id: undone.saleId,
      reason: 'mistake',
      note: null,
      approved_by: t.world.manager.userId,
    });
    const { rows: slow, totals } = await report('slow-movers');
    const soldOn = new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${dayOf(-40 * DAY + 5)}T00:00:00Z`));
    expect(slow.map(({ item, onHand, lastSale }) => [item, onHand, lastSale])).toEqual([
      ['Malt', '20000', 'Never sold'],
      ['Eva water 75cl', '18000', soldOn],
    ]);
    expect(totals!.value).toBe('1900000');
  });

  it('RPT-08 INV-07 write-offs by reason total what the profit and loss takes off, waiting ones left out', async () => {
    await receive(t.water, 48, 50000, -60);
    const till = await openTill(-50);
    const sold = await sell(till, t.water, 4, -40);
    await takeBack(till, sold, 1, 'damaged', -30);
    const ask = (quantityMilli: string, reason: string) =>
      made(t.owner, '/mart/write-offs', {
        id: randomUUID(),
        stationId: t.world.stationId,
        productId: t.water,
        note: '',
        quantityMilli,
        reason,
      });
    await ask('2000', 'damaged');
    await ask('3000', 'expired');
    await ask('1000', 'theft');
    const { rows: lines, totals, notes } = await report('write-offs-by-reason');
    expect(
      lines.map(({ reason, times, quantity, value }) => [reason, times, quantity, value]),
    ).toEqual([
      ['Damaged', '2', '3000', '150000'],
      ['Expired', '1', '3000', '150000'],
    ]);
    expect(notes[0]).toBe('1 write-off is waiting for approval and not in these figures.');
    const profit = await report('station-profit');
    expect(profit.rows.find((row) => row.line === 'Shop write-offs')!.amount0).toBe(
      `-${totals!.value}`,
    );
  });

  it('RPT-08 INV-06 count differences by item and by counter, as late sales have corrected them', async () => {
    await receive(t.water, 24, 50000, -60);
    await receive(t.bread, 10, 90000, -60);
    const till = await openTill(-50);
    const [manager, keeper] = [await managerWeb(), await storekeeper()];
    // The manager finds 3 waters short, one of them a sale the phone has not sent yet.
    const one = await count(t.owner, [t.water]);
    await enter(manager, one.id, t.water, '21000');
    await made(t.owner, `/mart/stock-counts/${one.id}/submit`, {});
    await sell(till, t.water, 1, 50);
    // Two people agree on one loaf over.
    const two = await count(t.owner, [t.bread], { doubleCount: true });
    await enter(manager, two.id, t.bread, '11000');
    await enter(keeper, two.id, t.bread, '11000');
    await made(t.owner, `/mart/stock-counts/${two.id}/submit`, {});

    const byItem = await report('count-differences-by-item');
    expect(
      byItem.rows.map(({ item, counts, short, over, net, value }) => [
        item,
        counts,
        short,
        over,
        net,
        value,
      ]),
    ).toEqual([
      ['Agege bread', '1', '0', '1000', '1000', '90000'],
      ['Eva water 75cl', '1', '-2000', '0', '-2000', '-100000'],
    ]);
    const byCounter = await report('count-differences-by-counter');
    const { manager: m, attendant: a } = t.world;
    const names = await rows<{ id: string; name: string }>(
      'SELECT id, name FROM users WHERE id = ANY($1::uuid[])',
      [[m.userId, a.userId]],
    );
    const nameOf = (id: string) => names.find((row) => row.id === id)!.name;
    const both = [nameOf(m.userId), nameOf(a.userId)]
      .sort((x, y) => x.localeCompare(y))
      .join(' and ');
    const shown = byCounter.rows.map(({ counter, counts, right, short, over, value }) => [
      counter,
      counts,
      right,
      short,
      over,
      value,
    ]);
    expect(shown).toHaveLength(2);
    expect(shown).toContainEqual([nameOf(m.userId), '1', '0', '1', '0', '-100000']);
    expect(shown).toContainEqual([both, '1', '0', '0', '1', '90000']);
    const profit = await report('station-profit');
    expect(profit.rows.find((row) => row.line === 'Stock count differences')!.amount0).toBe(
      byItem.totals!.value,
    );
  });
});

describe('RPT-08 RPT-14 who sees what', () => {
  it('RPT-08 a storekeeper opens the stock reports of their station with no cost or value in them, and no sales', async () => {
    await receive(t.water, 24, 51234, -50 * DAY);
    const keeper = await storekeeper();
    await made(keeper, '/mart/write-offs', {
      id: randomUUID(),
      stationId: t.world.stationId,
      productId: t.water,
      note: '',
      quantityMilli: '1000',
      reason: 'damaged',
    });
    const done = await count(t.owner, [t.water]);
    await enter(keeper, done.id, t.water, '22000');
    await made(t.owner, `/mart/stock-counts/${done.id}/submit`, {});
    const listed = (await read<ReportListItem[]>(await keeper.get('/reports'))).map(
      (each) => each.key,
    );
    expect(listed).toEqual(expect.arrayContaining(STOCK_KEYS));
    expect(listed).not.toContain('shop-sales-by-item');
    for (const client of [keeper, await managerWeb()])
      for (const key of STOCK_KEYS) {
        const shown = await report(key, client);
        expect(shown.rows.length, key).toBe(1);
        expect(shown.columns.map((column) => column.key)).not.toContain('value');
        expect(shown.rows[0]).not.toHaveProperty('value');
        expect(shown.totals).toBeNull();
        expect(JSON.stringify(shown), key).not.toMatch(/51234|₦/);
      }
    for (const key of ['shop-sales-by-item', 'shop-sales-by-category'])
      expect((await open(keeper, key)).status).toBe(403);
    for (const key of ALL_KEYS)
      expect(
        (
          await keeper.get(
            `/reports/${key}?from=${dayOf(60)}&to=${dayOf(60)}&stationId=${t.world.otherStationId}`,
          )
        ).status,
        key,
      ).toBe(403);
  });

  it('RPT-08 INV-05 an item in an open count is left out for a storekeeper, and the report says so', async () => {
    await receive(t.water, 24, 50000, -50 * DAY);
    await receive(t.bread, 7, 50000, -50 * DAY);
    const keeper = await storekeeper();
    await count(t.owner, [t.water]);
    for (const key of ['shop-stock', 'slow-movers']) {
      const shown = await report(key, keeper);
      expect(shown.rows.map((row) => row.item)).toEqual(['Agege bread']);
      expect(shown.notes).toContain(
        '1 item is being counted and left out: the stock shows after the count.',
      );
      expect((await report(key, await managerWeb())).rows).toHaveLength(2);
    }
  });
});
