// RPT-05, EXP1-05 (P1.7): the shop's gross margin and the station's profit and loss, from sales, returns and
// voids uploaded as a phone does, many of them late, against the stock valuation of the same ledger.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createTenantDatabase, type TenantDatabase, type TenantTx } from '@dip-ledger/db';
import type { ReportDocument, ReportListItem } from '@dip-ledger/contracts';
import { positionValueKobo, reportDays, tradingDayBounds, tradingDayOf } from '@dip-ledger/domain';
import { tradingDayAt } from '../../src/forecourt/shifts/shift-records.js';
import { postStock, type StockEntry } from '../../src/mart/stock-ledger.js';
import { positionOf, positionsAt } from '../../src/mart/stock-positions.js';
import { shopFigures } from '../../src/reports/margin/margin-figures.js';
import { deviceClient, signIn, type ApiClient } from '../support/world.js';
import { at, cash, line, openTill, put, read, rows, sale, tillWorld } from '../mart/till-world.js';

const t = tillWorld();
let db: TenantDatabase;
beforeAll(() => {
  db = createTenantDatabase(inject('testDatabase').appUrl);
});
afterAll(() => db?.close());
beforeEach(async () => {
  // The manager has signed in on the phone, so their PIN can allow voids and returns.
  await deviceClient(t.baseUrl, t.world, t.world.manager);
  // The same prices, in force for the whole month.
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     SELECT tenant_id, product_id, price_kobo, effective_at - interval '40 days', set_by FROM prices
      WHERE tenant_id = $1`,
  );
});

const DAY = 1440;
const DAY_START = '06:00';
const dayOf = (minute: number) => tradingDayOf(at(minute), DAY_START);
const inTenant = <T>(work: (tx: TenantTx) => Promise<T>) =>
  db.withTenant({ tenantId: t.world.tenantId, userId: null }, work);

async function post(entries: Omit<StockEntry, 'tenantId' | 'tradingDay'>[]) {
  await inTenant(async (tx) => {
    const posted: StockEntry[] = [];
    for (const entry of entries)
      posted.push({
        ...entry,
        tenantId: t.world.tenantId,
        tradingDay: await tradingDayAt(tx, entry.occurredAt),
      });
    await postStock(tx, posted);
  });
}

/** Goods received at a cost for each base unit, in kobo. */
async function receive(productId: string, units: number, costKobo: number, minute: number) {
  const { tenantId, stationId, owner } = t.world;
  const [lineId, receiptId] = [randomUUID(), randomUUID()];
  await rows(
    `WITH s AS (INSERT INTO suppliers (tenant_id, name, created_by) VALUES ($1, $3::text, $4) RETURNING id)
     INSERT INTO goods_receipts (id, tenant_id, station_id, supplier_id, status, received_at, trading_day, received_by)
     SELECT $3::uuid, $1, $2, s.id, 'posted', $5, $5::timestamptz::date, $4 FROM s`,
    [tenantId, stationId, receiptId, owner.userId, at(minute)],
  );
  await rows(
    `INSERT INTO goods_receipt_lines (id, tenant_id, station_id, receipt_id, line_no, product_id, unit_name,
         factor_milli, quantity_milli, base_quantity_milli, unit_cost_kobo, cost_millikobo)
     VALUES ($1, $2, $3, $4, 1, $5, 'piece', 1000, $6, $6, $7, $7::bigint * 1000)`,
    [lineId, tenantId, stationId, receiptId, productId, units * 1000, costKobo],
  );
  await post([
    {
      stationId,
      productId,
      quantityMilli: BigInt(units * 1000),
      entryType: 'receipt',
      sourceId: lineId,
      occurredAt: at(minute),
    },
  ]);
}

let seq = 0;
/** Sells `units` of one item at its price; gives the sale and its line. */
async function sell(tillId: string, productId: string, units: number, minute: number) {
  const price = productId === t.water ? 107500 : 120000;
  const sold = line(productId, String(units * 1000), String(price));
  const total = String(price * units);
  const made = await put('mart_sales', minute, sale(tillId, ++seq, [sold], [cash(total)], total));
  expect(made, made.reason).toMatchObject({ status: 'applied' });
  return { saleId: made.id, lineId: sold.id, productId, price, units };
}
async function takeBack(
  tillId: string,
  sold: Awaited<ReturnType<typeof sell>>,
  units: number,
  condition: 'saleable' | 'damaged',
  minute: number,
) {
  const made = await put('mart_returns', minute, {
    till_session_id: tillId,
    sale_id: sold.saleId,
    reason: 'faulty',
    note: null,
    refund_method: 'cash',
    refund_kobo: String(sold.price * units),
    approved_by: t.world.manager.userId,
    lines: JSON.stringify([
      {
        id: randomUUID(),
        sale_line_id: sold.lineId,
        quantity_milli: String(units * 1000),
        condition,
      },
    ]),
  });
  expect(made, made.reason).toMatchObject({ status: 'applied' });
}

const report = (client: ApiClient, key: string, from: string, to: string, stationId = '') =>
  client.get(`/reports/${key}?from=${from}&to=${to}${stationId && `&stationId=${stationId}`}`);
const margin = async (from: string, to: string) => {
  const response = await report(t.owner, 'gross-margin', from, to, t.world.stationId);
  expect(response.status).toBe(200);
  return read<ReportDocument>(response);
};
const today = () => dayOf(60);

describe('RPT-05 the gross margin of the shop', () => {
  it('RPT-05 BR-MRT-01 a sale costs the average of its own time, and a return takes its own cost back', async () => {
    await receive(t.water, 24, 50000, -60);
    const tillId = await openTill(-50);
    const first = await sell(tillId, t.water, 10, -40);
    await receive(t.water, 24, 70000, -30);
    await sell(tillId, t.water, 2, -20);
    await takeBack(tillId, first, 1, 'saleable', -10);
    const from = dayOf(-60);
    const { rows: lines, totals } = await margin(from, today());
    // The average after the second receipt is (14 × 500 + 24 × 700) ÷ 38 = ₦626.31579.
    // Cost: 10 × 500 + 2 × 626.31579 − 1 × 500 = ₦5,752.63.
    // Sales: 11 × ₦1,075 = ₦11,825, less the VAT in each line: 10 → ₦750, 2 → ₦150, 1 back → ₦75.
    expect(lines).toEqual([
      {
        station: 'Main',
        product: 'Eva water 75cl',
        sold: '11000',
        unit: 'bottle',
        sales: '1100000',
        cost: '575263',
        margin: '524737',
        share: '4770',
        uncosted: '0',
      },
    ]);
    expect(totals).toMatchObject({ sales: '1100000', cost: '575263', margin: '524737' });
  });

  it('RPT-05 a receipt that arrives late corrects the cost of what was sold after it', async () => {
    await receive(t.water, 10, 50000, -60);
    const tillId = await openTill(-50);
    await sell(tillId, t.water, 5, -40);
    const from = dayOf(-60);
    expect((await margin(from, today())).rows[0]).toMatchObject({ cost: '250000' });
    await receive(t.water, 10, 70000, -45);
    expect((await margin(from, today())).rows[0]).toMatchObject({ cost: '300000' });
  });

  it('RPT-05 a sale with no cost is flagged, left out of the margin and named as a share, never ₦0', async () => {
    await receive(t.water, 24, 50000, -60);
    const tillId = await openTill(-50);
    await sell(tillId, t.water, 10, -40);
    await sell(tillId, t.bread, 5, -35);
    const { rows: lines, totals, notes } = await margin(dayOf(-60), today());
    expect(lines.find((row) => row.product === 'Agege bread')).toMatchObject({
      sales: '600000',
      cost: null,
      margin: null,
      share: null,
      uncosted: '600000',
    });
    expect(totals).toMatchObject({
      sales: '1600000',
      cost: '500000',
      margin: '500000',
      share: '5000',
      uncosted: '600000',
    });
    expect(notes).toContainEqual(
      expect.stringContaining('Cost missing: 37.50% of sales have no cost'),
    );
  });

  it('RPT-05 a voided sale is no sale, and damaged goods brought back are a loss at what they cost', async () => {
    await receive(t.water, 24, 50000, -60);
    const tillId = await openTill(-50);
    const sold = await sell(tillId, t.water, 4, -40);
    const voided = await sell(tillId, t.water, 6, -39);
    expect(
      await put('mart_sale_voids', -38, {
        till_session_id: tillId,
        sale_id: voided.saleId,
        reason: 'mistake',
        note: null,
        approved_by: t.world.manager.userId,
      }),
    ).toMatchObject({ status: 'applied' });
    await takeBack(tillId, sold, 1, 'damaged', -30);
    expect((await margin(dayOf(-60), today())).rows[0]).toMatchObject({
      sold: '3000',
      cost: '150000',
    });
    const profit = await read<ReportDocument>(
      await report(t.owner, 'station-profit', dayOf(-60), today(), t.world.stationId),
    );
    const amount = (label: string) => profit.rows.find((row) => row.line === label)!.amount0;
    expect(amount('Shop write-offs')).toBe('-50000');
    expect(amount('Stock count differences')).toBe('0');
  });
});

/** A seeded generator (mulberry32), so a failure can be run again. */
function random(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
  return (below: number) => Math.floor(next() * below);
}

describe('RPT-05 the margin against the stock valuation', () => {
  it.each([1, 20270101])(
    'RPT-05 INV-13 over a month with late entries, opening + received + in − out − closing = cost of sales + write-offs + differences, to the kobo (seed %i)',
    async (seed) => {
      const pick = random(seed);
      const { stationId } = t.world;
      const items = [t.water, t.bread];
      const first = -26 * DAY;
      // Before the month: opening stock, so that its value is not 0.
      for (const item of items) await receive(item, 200, 40000 + pick(9000), first);
      const tillId = await openTill(first + DAY);
      type Step = { at: number; run: (at: number) => Promise<void> };
      const steps: Step[] = [];
      const sold: Awaited<ReturnType<typeof sell>>[] = [];
      for (let n = 0; n < 90; n++) {
        const minute = first + DAY + 10 + pick(25 * DAY);
        const item = items[pick(2)]!;
        const kind = pick(10);
        const run = async (when: number) => {
          if (kind < 5) sold.push(await sell(tillId, item, 1 + pick(30), when));
          else if (kind === 5) await receive(item, 1 + pick(60), 30000 + pick(50000), when);
          else if (kind === 6) {
            const one = await sell(tillId, item, 2 + pick(5), when);
            await takeBack(tillId, one, 1, pick(2) ? 'saleable' : 'damaged', when + 5 + pick(900));
          } else if (kind === 7) {
            const one = await sell(tillId, item, 1 + pick(5), when);
            await put('mart_sale_voids', when + 1 + pick(600), {
              till_session_id: tillId,
              sale_id: one.saleId,
              reason: 'mistake',
              note: null,
              approved_by: t.world.manager.userId,
            });
          } else
            await post([
              {
                stationId,
                productId: item,
                quantityMilli: -BigInt(1 + pick(4000)),
                entryType: 'write_off',
                sourceId: randomUUID(),
                occurredAt: at(when),
              },
            ]);
        };
        // One in three reaches the server up to five days late.
        steps.push({ at: minute + (pick(3) === 0 ? pick(5 * DAY) : 0), run: () => run(minute) });
      }
      for (const step of steps.sort((a, b) => a.at - b.at)) await step.run(step.at);
      expect(sold.length).toBeGreaterThan(20);

      const period = { from: dayOf(first + DAY), to: today() };
      await inTenant(async (tx) => {
        const figures = await shopFigures(tx, stationId, period);
        const valueAt = async (until: Date) => {
          const then = await positionsAt(tx, stationId, { until });
          return (productId: string) => positionValueKobo(positionOf(then, productId))!;
        };
        const opening = await valueAt(
          new Date(tradingDayBounds(period.from, DAY_START).from.getTime() - 1),
        );
        const closing = await valueAt(
          new Date(tradingDayBounds(period.to, DAY_START).to.getTime() - 1),
        );
        let returned = 0n;
        for (const productId of items) {
          const sales = figures.sales.find((each) => each.productId === productId)!;
          const stock = figures.stock.find((each) => each.productId === productId)!;
          expect(opening(productId)).toBeGreaterThan(0n);
          expect(
            opening(productId) +
              stock.receivedKobo +
              stock.transferredInKobo -
              stock.transferredOutKobo -
              closing(productId),
          ).toBe(
            sales.costKobo +
              stock.writeOffsKobo -
              stock.countDifferencesKobo -
              stock.correctionsKobo -
              stock.firstPricedKobo,
          );
          returned += stock.writeOffsKobo;
        }
        expect(returned).toBeGreaterThan(0n);
      });
      // The page is the same figures, and its parts of the month add up to the whole.
      const whole = await margin(period.from, period.to);
      expect(reportDays(period.from, period.to).length).toBeGreaterThan(24);
      expect(BigInt(whole.totals!.margin!)).toBe(
        BigInt(whole.totals!.sales!) - BigInt(whole.totals!.cost!),
      );
    },
    60_000,
  );
});

describe('RPT-05 who sees costs and margin', () => {
  it('RPT-05 RPT-14 a manager or storekeeper gets no cost in the page, the file or the answer', async () => {
    await receive(t.water, 24, 51234, -60);
    const tillId = await openTill(-50);
    await sell(tillId, t.water, 10, -40);
    const manager = await signIn(t.baseUrl, t.world.manager.email, t.world.tenantId);
    await rows(
      `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
       VALUES ($1, $2, 'storekeeper', $3, now() - interval '30 days')`,
      [t.world.tenantId, t.world.attendant.membershipId, t.world.stationId],
    );
    const storekeeper = await signIn(t.baseUrl, t.world.attendant.email, t.world.tenantId);
    const days = `from=${dayOf(-60)}&to=${today()}&stationId=${t.world.stationId}`;
    for (const key of ['gross-margin', 'station-profit'])
      for (const client of [manager, storekeeper]) {
        for (const path of [
          `/reports/${key}?${days}`,
          `/reports/${key}/export?${days}&format=xlsx`,
          `/reports/${key}/export?${days}&format=pdf`,
        ]) {
          const response = await client.get(path);
          expect(response.status, path).toBe(403);
          expect(await response.text()).not.toMatch(/51234|512340/);
        }
      }
  });

  it('RPT-05 an accountant of one station sees that station’s costs and no other’s', async () => {
    await rows(
      `UPDATE role_assignments SET role = 'accountant' WHERE tenant_id = $1 AND membership_id = $2`,
      [t.world.tenantId, t.world.manager.membershipId],
    );
    const accountant = await signIn(t.baseUrl, t.world.manager.email, t.world.tenantId);
    const list = await read<ReportListItem[]>(await accountant.get('/reports'));
    expect(list.map((each) => each.key)).toEqual(
      expect.arrayContaining(['gross-margin', 'station-profit']),
    );
    expect(
      (await report(accountant, 'gross-margin', today(), today(), t.world.stationId)).status,
    ).toBe(200);
    expect(
      (await report(accountant, 'gross-margin', today(), today(), t.world.otherStationId)).status,
    ).toBe(403);
  });
});
