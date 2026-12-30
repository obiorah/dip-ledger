// POS-06: promotions set up on the web, and their free items as a till uploads them.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, inject, it } from 'vitest';
import { tradingDayOf } from '@dip-ledger/domain';
import type { PromotionRow } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { signIn } from '../support/world.js';
import { createForecourt } from '../tenancy/fixtures.js';
import {
  at,
  cash,
  deviceClient,
  line,
  openTill,
  put,
  read,
  rows,
  sale,
  tillWorld,
} from './till-world.js';

const shared = tillWorld();
let { baseUrl, world, owner, water, bread } = shared;
beforeEach(() => {
  ({ baseUrl, world, owner, water, bread } = shared);
});

const DAY = 86_400_000;
const later = () => new Date(Date.now() + DAY).toISOString();

async function promote(body: object): Promise<PromotionRow> {
  const response = await owner.post('/mart/promotions', {
    stationId: world.stationId,
    name: 'Promotion',
    productId: null,
    buyQuantityMilli: null,
    minFuelKobo: null,
    startsAt: at(-30).toISOString(),
    endsAt: later(),
    ...body,
  });
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return read<PromotionRow>(response);
}

/** Buy three bottles of water, get a loaf of bread free. */
const waterForBread = () =>
  promote({
    kind: 'buy_x_get_y',
    name: 'Three waters, free bread',
    productId: water,
    buyQuantityMilli: '3000',
    freeProductId: bread,
    freeQuantityMilli: '1000',
  });

const free = (promotion: string, more: object = {}) =>
  line(bread, '1000', '120000', {
    line_discount_kobo: '120000',
    promotion_id: promotion,
    ...more,
  });

describe('promotions on the web', () => {
  it('POS-06 an owner sets a promotion up and stops it; a station manager may only look', async () => {
    const made = await waterForBread();
    expect(made).toMatchObject({
      kind: 'buy_x_get_y',
      productName: 'Eva water 75cl',
      freeProductName: 'Agege bread',
      buyQuantityMilli: '3000',
      cancelledAt: null,
      givenCount: 0,
    });
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    const listed = await manager.get(`/mart/promotions?stationId=${world.stationId}`);
    expect(listed.status).toBe(200);
    expect((await read<PromotionRow[]>(listed)).map((row) => row.id)).toEqual([made.id]);
    const refused = await manager.post('/mart/promotions', {
      stationId: world.stationId,
      kind: 'fuel_free_item',
      name: 'Free bread',
      productId: null,
      buyQuantityMilli: null,
      freeProductId: bread,
      freeQuantityMilli: '1000',
      minFuelKobo: '1000000',
      startsAt: at(0).toISOString(),
      endsAt: later(),
    });
    expect(refused.status).toBe(403);
    expect((await manager.post(`/mart/promotions/${made.id}/stop`, {})).status).toBe(403);

    const stopped = await owner.post(`/mart/promotions/${made.id}/stop`, {});
    expect(stopped.status).toBe(200);
    expect((await read<PromotionRow>(stopped)).cancelledAt).not.toBeNull();
    expect((await owner.post(`/mart/promotions/${made.id}/stop`, {})).status).toBe(409);
    const audit = await rows<{ action: string }>(
      `SELECT action FROM audit_log WHERE tenant_id = $1 AND entity_id = $2 ORDER BY server_at`,
      [world.tenantId, made.id],
    );
    expect(audit.map((row) => row.action)).toEqual([
      'mart.promotion.create',
      'mart.promotion.stop',
    ]);
  });

  it('POS-06 a promotion gives its items in quantities the till sells them in', async () => {
    const response = await owner.post('/mart/promotions', {
      stationId: world.stationId,
      kind: 'buy_x_get_y',
      name: 'Half a bottle',
      productId: water,
      buyQuantityMilli: '1500',
      freeProductId: bread,
      freeQuantityMilli: '1000',
      minFuelKobo: null,
      startsAt: at(0).toISOString(),
      endsAt: later(),
    });
    expect(response.status).toBe(400);
  });
});

describe('free items at the till', () => {
  it('POS-06 buy-X-get-Y: the free item is stored at nothing, leaves the stock and needs no manager', async () => {
    const promotion = await waterForBread();
    const tillId = await openTill();
    const lines = [line(water, '3000', '107500'), free(promotion.id)];
    // The cashier may give no discount alone (default 0%), yet the free item needs no PIN.
    const done = await put('mart_sales', 5, sale(tillId, 1, lines, [cash('322500')], '322500'));
    expect(done).toMatchObject({ status: 'applied' });
    const [stored] = await rows<Record<string, string>>(
      `SELECT net_kobo, vat_kobo, line_discount_kobo, promotion_id FROM mart_sale_lines
        WHERE sale_id = $1 AND line_no = 2`,
      [done.id],
    );
    expect(stored).toEqual({
      net_kobo: '0',
      vat_kobo: '0',
      line_discount_kobo: '120000',
      promotion_id: promotion.id,
    });
    const [stock] = await rows<{ quantity_milli: string }>(
      `SELECT quantity_milli FROM stock_ledger WHERE product_id = $1`,
      [bread],
    );
    expect(stock!.quantity_milli).toBe('-1000');
    const listed = await owner.get(`/mart/promotions?stationId=${world.stationId}`);
    expect((await read<PromotionRow[]>(listed))[0]!.givenCount).toBe(1);
  });

  it('POS-06 buy-X-get-Y refuses a free item the sale did not earn, or one not given whole', async () => {
    const promotion = await waterForBread();
    const tillId = await openTill();
    const short = await put(
      'mart_sales',
      5,
      sale(
        tillId,
        1,
        [line(water, '2000', '107500'), free(promotion.id)],
        [cash('215000')],
        '215000',
      ),
    );
    expect(short).toMatchObject({ status: 'rejected', code: 'PROMOTION_NOT_EARNED' });
    const half = await put(
      'mart_sales',
      6,
      sale(
        tillId,
        2,
        [line(water, '3000', '107500'), free(promotion.id, { line_discount_kobo: '60000' })],
        [cash('382500')],
        '382500',
      ),
    );
    expect(half).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
  });

  it('POS-06 a promotion that has not started, or was stopped before the sale, gives nothing', async () => {
    const coming = await promote({
      kind: 'buy_x_get_y',
      productId: water,
      buyQuantityMilli: '1000',
      freeProductId: bread,
      freeQuantityMilli: '1000',
      startsAt: later(),
      endsAt: new Date(Date.now() + 2 * DAY).toISOString(),
    });
    const tillId = await openTill();
    const early = await put(
      'mart_sales',
      5,
      sale(tillId, 1, [line(water, '1000', '107500'), free(coming.id)], [cash('107500')], '107500'),
    );
    expect(early).toMatchObject({ status: 'rejected', code: 'PROMOTION_NOT_RUNNING' });

    // Stopped now: a sale made offline an hour ago, while it ran, still counts.
    const running = await waterForBread();
    await owner.post(`/mart/promotions/${running.id}/stop`, {});
    const offline = await put(
      'mart_sales',
      6,
      sale(
        tillId,
        2,
        [line(water, '3000', '107500'), free(running.id)],
        [cash('322500')],
        '322500',
      ),
    );
    expect(offline).toMatchObject({ status: 'applied' });
  });

  describe('with fuel', () => {
    let shiftId: string;
    let nozzleId: string;
    let tradingDay: string;
    /**
     * The first till-world minute of these tests. Their fuel sale and free items must fall on one trading
     * day, so when the day starts within minutes 0 to 12 (CI near 05:00Z), they begin just after it.
     */
    let m: number;

    /** A fuel sale today at the station, in a shift kept sale by sale unless said otherwise. */
    async function fuelSale(amountKobo: string, mode = 'per_transaction') {
      const id = randomUUID();
      if (mode !== 'per_transaction') {
        const other = randomUUID();
        await rows(
          `INSERT INTO shifts (id, tenant_id, station_id, attendant_id, mode, opened_at, trading_day, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $4)`,
          [other, world.tenantId, world.stationId, world.manager.userId, mode, at(m), tradingDay],
        );
        await rows(
          `INSERT INTO shift_nozzles (tenant_id, station_id, shift_id, nozzle_id, tank_id, product_id,
             opening_meter, previous_meter, released_at)
           SELECT tenant_id, station_id, $1, nozzle_id, tank_id, product_id, opening_meter,
             previous_meter, now() FROM shift_nozzles WHERE shift_id = $2`,
          [other, shiftId],
        );
        return insertSale(id, other, amountKobo);
      }
      return insertSale(id, shiftId, amountKobo);
    }
    async function insertSale(id: string, shift: string, amountKobo: string) {
      await rows(
        `INSERT INTO fuel_sales (id, tenant_id, station_id, shift_id, nozzle_id, product_id, entered_as,
           quantity_milli, unit_price_kobo, amount_kobo, method, sold_at, trading_day, created_by)
         SELECT $1, tenant_id, station_id, shift_id, nozzle_id, product_id, 'naira', 10000, 95000, $3,
           'cash', $4, $5, $6 FROM shift_nozzles WHERE shift_id = $2`,
        [id, shift, amountKobo, at(m + 1), tradingDay, world.attendant.userId],
      );
      return id;
    }

    beforeEach(async () => {
      const [tenant] = await rows<{ start: string }>(
        `SELECT trading_day_start::text AS start FROM tenants WHERE id = $1`,
      );
      m = 0;
      while (tradingDayOf(at(m), tenant!.start) !== tradingDayOf(at(m + 12), tenant!.start)) m += 1;
      tradingDay = tradingDayOf(at(m + 5), tenant!.start);
      const adminUrl = inject('testDatabase').adminUrl;
      ({ nozzleId } = await withClient(adminUrl, (admin) =>
        createForecourt(admin, world.tenantId, world.stationId),
      ));
      shiftId = randomUUID();
      await rows(
        `INSERT INTO shifts (id, tenant_id, station_id, attendant_id, mode, opened_at, trading_day, created_by)
         VALUES ($1, $2, $3, $4, 'per_transaction', $5, $6, $4)`,
        [shiftId, world.tenantId, world.stationId, world.attendant.userId, at(m), tradingDay],
      );
      await rows(
        `INSERT INTO shift_nozzles (tenant_id, station_id, shift_id, nozzle_id, tank_id, product_id,
           opening_meter, previous_meter)
         SELECT $1, $2, $3, n.id, n.tank_id, t.product_id, 100, 100
           FROM nozzles n JOIN tanks t ON t.id = n.tank_id WHERE n.id = $4`,
        [world.tenantId, world.stationId, shiftId, nozzleId],
      );
    });

    const breadWithFuel = () =>
      promote({
        kind: 'fuel_free_item',
        name: 'Free bread over ₦5,000',
        freeProductId: bread,
        freeQuantityMilli: '1000',
        minFuelKobo: '500000',
      });

    it('POS-06 a fuel sale above ₦N earns the free item once; exactly ₦N does not', async () => {
      const promotion = await breadWithFuel();
      const big = await fuelSale('1000000');
      const tillId = await openTill(m);
      const first = await put(
        'mart_sales',
        m + 5,
        sale(
          tillId,
          1,
          [line(water, '1000', '107500'), free(promotion.id, { fuel_sale_id: big })],
          [cash('107500')],
          '107500',
        ),
      );
      expect(first).toMatchObject({ status: 'applied' });
      const [given] = await rows<{ fuel_sale_id: string }>(
        `SELECT fuel_sale_id FROM mart_sale_lines WHERE sale_id = $1 AND line_no = 2`,
        [first.id],
      );
      expect(given!.fuel_sale_id).toBe(big);

      const again = await put(
        'mart_sales',
        m + 7,
        sale(
          tillId,
          3,
          [line(water, '1000', '107500'), free(promotion.id, { fuel_sale_id: big })],
          [cash('107500')],
          '107500',
        ),
      );
      // Two offline phones gave it: the goods and money changed hands, so the sale stands, flagged.
      expect(again).toMatchObject({ status: 'applied', code: 'FREE_ITEM_TO_CHECK' });
      const receipts = await rows<{ receipt_no: string }>(
        `SELECT receipt_no FROM mart_sales WHERE id = ANY($1::uuid[]) ORDER BY receipt_seq`,
        [[first.id, again.id]],
      );
      expect(again.reason).toContain(`receipt ${receipts[0]!.receipt_no}`);
      expect(again.reason).toContain(`receipt ${receipts[1]!.receipt_no}`);
      const [stock] = await rows<{ count: string }>(
        `SELECT count(*)::text AS count FROM stock_ledger WHERE product_id = $1`,
        [bread],
      );
      expect(stock!.count).toBe('2');
      const attention = await owner.get('/sync/attention');
      const flagged = (await read<{ recordId: string; code: string }[]>(attention)).find(
        (item) => item.recordId === again.id,
      );
      expect(flagged).toMatchObject({ code: 'FREE_ITEM_TO_CHECK' });

      const exact = await fuelSale('500000');
      const small = await put(
        'mart_sales',
        m + 8,
        sale(
          tillId,
          4,
          [line(water, '1000', '107500'), free(promotion.id, { fuel_sale_id: exact })],
          [cash('107500')],
          '107500',
        ),
      );
      expect(small).toMatchObject({ status: 'rejected', code: 'PROMOTION_NOT_EARNED' });
    });

    it('POS-06 a free item with fuel on its own is a ₦0 sale with no payment; ₦0 paid on more is refused', async () => {
      const promotion = await breadWithFuel();
      const fuel = await fuelSale('1000000');
      const tillId = await openTill(m);
      const alone = await put(
        'mart_sales',
        m + 5,
        sale(tillId, 1, [free(promotion.id, { fuel_sale_id: fuel })], [], '0'),
      );
      expect(alone).toMatchObject({ status: 'applied' });
      expect(alone.code).toBeUndefined();
      const [stock] = await rows<{ quantity_milli: string; entry_type: string }>(
        `SELECT quantity_milli::text, entry_type FROM stock_ledger WHERE product_id = $1`,
        [bread],
      );
      expect(stock).toEqual({ quantity_milli: '-1000', entry_type: 'sale' });
      const unpaid = await put(
        'mart_sales',
        m + 6,
        sale(tillId, 2, [line(water, '1000', '107500')], [], '107500'),
      );
      expect(unpaid).toMatchObject({ status: 'rejected', code: 'PAYMENTS_MISMATCH' });
    });

    it('POS-06 POS-09 a voided sale gives its fuel sale back; a return does not', async () => {
      const promotion = await breadWithFuel();
      const fuel = await fuelSale('1000000');
      const tillId = await openTill(m);
      const mistake = await put(
        'mart_sales',
        m + 5,
        sale(tillId, 1, [free(promotion.id, { fuel_sale_id: fuel })], [], '0'),
      );
      await deviceClient(baseUrl, world, world.manager);
      expect(
        await put('mart_sale_voids', m + 6, {
          till_session_id: tillId,
          sale_id: mistake.id,
          reason: 'mistake',
          note: null,
          approved_by: world.manager.userId,
        }),
      ).toMatchObject({ status: 'applied' });
      const waterLine = line(water, '1000', '107500');
      const again = await put(
        'mart_sales',
        m + 7,
        sale(
          tillId,
          2,
          [waterLine, free(promotion.id, { fuel_sale_id: fuel })],
          [cash('107500')],
          '107500',
        ),
      );
      expect(again).toMatchObject({ status: 'applied' });
      expect(again.code).toBeUndefined();
      expect(
        await put('mart_returns', m + 8, {
          till_session_id: tillId,
          sale_id: again.id,
          reason: 'faulty',
          note: null,
          refund_method: 'cash',
          refund_kobo: '107500',
          approved_by: world.manager.userId,
          lines: JSON.stringify([
            {
              id: randomUUID(),
              sale_line_id: waterLine.id,
              quantity_milli: '1000',
              condition: 'saleable',
            },
          ]),
        }),
      ).toMatchObject({ status: 'applied' });
      const third = await put(
        'mart_sales',
        m + 9,
        sale(tillId, 3, [free(promotion.id, { fuel_sale_id: fuel })], [], '0'),
      );
      expect(third).toMatchObject({ status: 'applied', code: 'FREE_ITEM_TO_CHECK' });
    });

    it('POS-06 a fuel sale voided before the free item was given: the sale stands, flagged', async () => {
      const promotion = await breadWithFuel();
      const fuel = await fuelSale('1000000');
      await rows(
        `INSERT INTO fuel_sale_voids (id, tenant_id, station_id, shift_id, sale_id, reason, voided_at,
           created_by, approved_by)
         VALUES ($1, $2, $3, $4, $5, 'wrong_amount', $6, $7, $8)`,
        [
          randomUUID(),
          world.tenantId,
          world.stationId,
          shiftId,
          fuel,
          at(m + 2),
          world.attendant.userId,
          world.manager.userId,
        ],
      );
      const tillId = await openTill(m);
      const given = await put(
        'mart_sales',
        m + 5,
        sale(
          tillId,
          1,
          [line(water, '1000', '107500'), free(promotion.id, { fuel_sale_id: fuel })],
          [cash('107500')],
          '107500',
        ),
      );
      expect(given).toMatchObject({ status: 'applied', code: 'FREE_ITEM_TO_CHECK' });
      expect(given.reason).toContain('was voided before this sale');
      const [stock] = await rows<{ count: string }>(
        `SELECT count(*)::text AS count FROM stock_ledger WHERE product_id IN ($1, $2)`,
        [water, bread],
      );
      expect(stock!.count).toBe('2');
    });

    it('POS-06 a free item with fuel needs a fuel sale of a shift kept sale by sale', async () => {
      const promotion = await breadWithFuel();
      const tillId = await openTill(m);
      const none = await put(
        'mart_sales',
        m + 5,
        sale(
          tillId,
          1,
          [line(water, '1000', '107500'), free(promotion.id)],
          [cash('107500')],
          '107500',
        ),
      );
      expect(none).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
      const totals = await fuelSale('1000000', 'totals');
      const fromTotals = await put(
        'mart_sales',
        m + 6,
        sale(
          tillId,
          2,
          [line(water, '1000', '107500'), free(promotion.id, { fuel_sale_id: totals })],
          [cash('107500')],
          '107500',
        ),
      );
      expect(fromTotals).toMatchObject({ status: 'rejected', code: 'FUEL_SALE_NOT_FOUND' });
    });
  });
});
