// INV-13: the stock valuation per station at the end of any past trading day, with supplier.manage only.
// INV-01: an item's ledger entries at a station with the running stock on hand, blind during a count.
import { describe, expect, it } from 'vitest';
import {
  STOCK_MOVEMENT_LABEL,
  type StockMovements,
  type StockValuation,
} from '@dip-ledger/contracts';
import { STOCK_ENTRY_TYPES, addDays, tradingDayOf } from '@dip-ledger/domain';
import { signIn } from '../support/world.js';
import { deviceClient, read, rows, tillWorld, type ApiClient } from './till-world.js';

const t = tillWorld();
const today = () => tradingDayOf(new Date(), '06:00');

async function made<T>(as: ApiClient, path: string, body: object): Promise<T> {
  const response = await as.post(path, body);
  if (response.status !== 201 && response.status !== 200)
    throw new Error(`${response.status} ${await response.text()}`);
  return read<T>(response);
}

let suppliersMade = 0;

/** Goods received without an order: quantities in thousandths at a price in kobo a base unit. */
async function received(
  lines: { productId: string; quantityMilli: string; unitCostKobo: string }[],
) {
  const supplier = await made<{ id: string }>(t.owner, '/mart/suppliers', {
    name: `Chivita Distributors ${++suppliersMade}`,
    contactName: '',
    phone: '',
    email: null,
    address: '',
    paymentTermsDays: 30,
    bankName: '',
    bankAccountNumber: '',
    bankAccountName: '',
  });
  return made<{ id: string }>(t.owner, '/mart/goods-receipts', {
    stationId: t.world.stationId,
    supplierId: supplier.id,
    orderId: null,
    supplierInvoiceNo: '',
    note: '',
    lines: lines.map((each) => ({
      orderLineId: null,
      unitId: null,
      batchNo: '',
      expiresOn: null,
      ...each,
    })),
  });
}

const valuationOf = (as: ApiClient, day?: string) =>
  as.get(
    `/mart/valuation?${new URLSearchParams({
      stationId: t.world.stationId,
      ...(day ? { day } : {}),
    }).toString()}`,
  );
const movementsOf = (as: ApiClient, productId: string) =>
  as.get(`/mart/stock/${productId}/movements?stationId=${t.world.stationId}`);
const managerOf = () => signIn(t.baseUrl, t.world.manager.email, t.world.tenantId);
const code = async (response: Response) => ({
  status: response.status,
  code: ((await response.json()) as { code?: string }).code,
});

describe('stock valuation (INV-13)', () => {
  it('INV-13 values each item at its average and totals them; a past day leaves out what came after; never ahead of today', async () => {
    // 12 bottles at ₦200 and then 12 at ₦250: average ₦225, value ₦5,400. 4 loaves at ₦300: ₦1,200.
    await received([
      { productId: t.water, quantityMilli: '12000', unitCostKobo: '20000' },
      { productId: t.bread, quantityMilli: '4000', unitCostKobo: '30000' },
    ]);
    await received([{ productId: t.water, quantityMilli: '12000', unitCostKobo: '25000' }]);

    const now = await read<StockValuation>(await valuationOf(t.owner));
    expect(now).toMatchObject({
      stationId: t.world.stationId,
      day: today(),
      today: today(),
      totalValueKobo: '660000',
      costMissing: 0,
    });
    expect(
      now.rows.map((row) => [
        row.productName,
        row.onHandMilli,
        row.averageMillikobo,
        row.valueKobo,
      ]),
    ).toEqual([
      ['Agege bread', '4000', '30000000', '120000'],
      ['Eva water 75cl', '24000', '22500000', '540000'],
    ]);

    // Yesterday, before anything was received: nothing to value.
    const yesterday = await read<StockValuation>(await valuationOf(t.owner, addDays(today(), -1)));
    expect(yesterday).toMatchObject({ day: addDays(today(), -1), totalValueKobo: '0', rows: [] });
    expect(new Date(yesterday.at).getTime()).toBeLessThan(Date.now());

    expect(await code(await valuationOf(t.owner, addDays(today(), 1)))).toEqual({
      status: 409,
      code: 'VALUATION_DAY_AHEAD',
    });
  });

  it('INV-13 BR-MRT-01 an item with stock and no cost is "Cost missing", left out of the total and never ₦0', async () => {
    await received([{ productId: t.water, quantityMilli: '10000', unitCostKobo: '20000' }]);
    // Bread sold before it was ever received: stock below zero with no cost.
    await rows(
      `INSERT INTO stock_ledger (tenant_id, station_id, product_id, quantity_milli, entry_type, source_id,
                                 occurred_at, trading_day)
       VALUES ($1, $2, $3, -2000, 'sale', gen_random_uuid(), now(), $4)`,
      [t.world.tenantId, t.world.stationId, t.bread, today()],
    );
    const valuation = await read<StockValuation>(await valuationOf(t.owner));
    expect(valuation.totalValueKobo).toBe('200000');
    expect(valuation.costMissing).toBe(1);
    expect(valuation.rows.find((row) => row.productId === t.bread)).toMatchObject({
      onHandMilli: '-2000',
      averageMillikobo: null,
      valueKobo: null,
    });
  });

  it('INV-13 ROLE-03 the valuation shows costs, so a manager and a storekeeper may not see it; the owner may', async () => {
    await received([{ productId: t.water, quantityMilli: '10000', unitCostKobo: '20000' }]);
    const manager = await managerOf();
    expect((await valuationOf(manager)).status).toBe(403);
    await rows(
      `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
       VALUES ($1, $2, 'storekeeper', $3, now() - interval '30 days')`,
      [t.world.tenantId, t.world.attendant.membershipId, t.world.stationId],
    );
    const store = await deviceClient(t.baseUrl, t.world, t.world.attendant);
    expect((await valuationOf(store)).status).toBe(403);
    expect((await read<StockValuation>(await valuationOf(t.owner))).totalValueKobo).toBe('200000');
  });
});

describe('stock movements (INV-01)', () => {
  it('INV-01 lists an item’s entries at the station, latest first, each with the stock on hand after it', async () => {
    await received([{ productId: t.water, quantityMilli: '12000', unitCostKobo: '20000' }]);
    await received([{ productId: t.water, quantityMilli: '5000', unitCostKobo: '21000' }]);
    const manager = await managerOf();
    const moves = await read<StockMovements>(await movementsOf(manager, t.water));
    expect(moves).toMatchObject({
      productId: t.water,
      productName: 'Eva water 75cl',
      unit: 'bottle',
      onHandMilli: '17000',
      total: 2,
    });
    expect(moves.rows.map((row) => [row.type, row.quantityMilli, row.onHandAfterMilli])).toEqual([
      ['receipt', '5000', '17000'],
      ['receipt', '12000', '12000'],
    ]);
    expect(JSON.stringify(moves)).not.toContain('20000"');
    expect(Object.keys(STOCK_MOVEMENT_LABEL).sort()).toEqual([...STOCK_ENTRY_TYPES].sort());
  });

  it('INV-01 INV-05 while the item is in an open count, a storekeeper may not see its movements; a manager may', async () => {
    await received([{ productId: t.water, quantityMilli: '12000', unitCostKobo: '20000' }]);
    await rows(
      `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
       VALUES ($1, $2, 'storekeeper', $3, now() - interval '30 days')`,
      [t.world.tenantId, t.world.attendant.membershipId, t.world.stationId],
    );
    const store = await deviceClient(t.baseUrl, t.world, t.world.attendant);
    expect((await movementsOf(store, t.water)).status).toBe(200);
    await made(t.owner, '/mart/stock-counts', { stationId: t.world.stationId, kind: 'full' });
    expect(await code(await movementsOf(store, t.water))).toEqual({
      status: 409,
      code: 'ITEM_BEING_COUNTED',
    });
    const manager = await managerOf();
    expect((await read<StockMovements>(await movementsOf(manager, t.water))).onHandMilli).toBe(
      '12000',
    );
  });
});
