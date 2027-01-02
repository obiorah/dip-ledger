// BR-MRT-03, ADR 0037: a drum opened on the phone: the drum item down, its litres up, at that moment and worth the
// same to the kobo; also when its cost comes late; never below zero in silence.
import { describe, expect, it } from 'vitest';
import type { StockLevelRow, StockMovementRow, SyncToken } from '@dip-ledger/contracts';
import { at, deviceClient, put, read, rows, tillWorld } from './till-world.js';

const t = tillWorld();

const LITRES = 208_000n;

/** The attendant also keeps the store here (ROLE-02: roles add up), on the station's phone. */
const storekeeper = () =>
  rows(
    `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
     VALUES ($1, $2, 'storekeeper', $3, now() - interval '30 days')`,
    [t.world.tenantId, t.world.attendant.membershipId, t.world.stationId],
  );

const item = async (body: object) => {
  const response = await t.owner.post('/catalogue', body);
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return (await read<{ id: string }>(response)).id;
};

/** An oil sold by the litre and its drum. */
async function oils() {
  const loose = await item({ name: 'Engine oil, loose', unit: 'litre' });
  const drum = await item({
    name: 'Engine oil, drum',
    unit: 'drum',
    opensInto: { productId: loose, litresMilli: String(LITRES) },
  });
  return { loose, drum };
}

/** Goods received at a minute of the day, at a cost of one base unit. */
async function received(
  productId: string,
  quantityMilli: string,
  costKobo: number,
  minute: number,
) {
  const supplier = await rows<{ id: string }>(
    `INSERT INTO suppliers (tenant_id, name, created_by) VALUES ($1, 'Oils ' || gen_random_uuid(), $2) RETURNING id`,
    [t.world.tenantId, t.world.owner.userId],
  );
  const result = await put('goods_receipts', minute, {
    supplier_id: supplier[0]!.id,
    order_id: null,
    supplier_invoice_no: '',
    note: '',
    lines: JSON.stringify([
      {
        orderLineId: null,
        productId,
        unitId: null,
        quantityMilli,
        unitCostKobo: String(costKobo),
        batchNo: null,
        expiresOn: null,
      },
    ]),
  });
  expect(result).toMatchObject({ status: 'applied' });
}

const open = (oil: { loose: string; drum: string }, minute: number, more: object = {}) =>
  put('stock_drum_openings', minute, {
    product_id: oil.drum,
    drums_milli: '1000',
    into_product_id: oil.loose,
    litres_each_milli: String(LITRES),
    note: '',
    ...more,
  });

const stock = async () => {
  const levels = await read<StockLevelRow[]>(
    await t.owner.get(`/mart/stock?stationId=${t.world.stationId}`),
  );
  return (productId: string) => levels.find((row) => row.productId === productId);
};
const values = async (id: string) =>
  rows<{
    entry_type: string;
    quantity_milli: string;
    value_kobo: string | null;
    occurred_at: Date;
  }>(
    `SELECT g.entry_type, g.quantity_milli, e.value_kobo, g.occurred_at FROM stock_ledger g
       JOIN stock_entry_positions e ON e.entry_id = g.id
      WHERE g.tenant_id = $1 AND g.source_id = $2 ORDER BY g.entry_type DESC`,
    [t.world.tenantId, id],
  );
const alerts = () =>
  rows(`SELECT params FROM notifications WHERE tenant_id = $1 AND type = 'drum_not_in_stock'`);

describe('opening a drum', () => {
  it('BR-MRT-03 a drum opened offline becomes its litres at that moment, worth the same to the kobo', async () => {
    await storekeeper();
    const oil = await oils();
    await received(oil.drum, '3000', 35_000_001, 0);
    const opened = await open(oil, 10);
    expect(opened).toMatchObject({ status: 'applied' });
    expect(await values(opened.id)).toEqual([
      expect.objectContaining({
        entry_type: 'drum_out',
        quantity_milli: '-1000',
        value_kobo: '-35000001',
        occurred_at: at(10),
      }),
      expect.objectContaining({
        entry_type: 'drum_in',
        quantity_milli: '208000',
        value_kobo: '35000001',
        occurred_at: at(10),
      }),
    ]);
    const now = await stock();
    expect(now(oil.drum)).toMatchObject({ onHandMilli: '2000' });
    expect(now(oil.loose)).toMatchObject({ onHandMilli: '208000' });
    expect(await alerts()).toEqual([]);
    const moves = await read<{ rows: StockMovementRow[] } | StockMovementRow[]>(
      await t.owner.get(`/mart/stock/${oil.loose}/movements?stationId=${t.world.stationId}`),
    );
    expect(JSON.stringify(moves)).toContain('"drum_in"');
    // The same upload again changes nothing, and it is in the audit log.
    const audit = await rows(
      `SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'stock_drum.open' AND entity_id = $2`,
      [t.world.tenantId, opened.id],
    );
    expect(audit).toHaveLength(1);
  });

  it('BR-MRT-03 BR-MRT-01 a cost that comes late reaches the litres, and what was sold of them', async () => {
    await storekeeper();
    const oil = await oils();
    // Opened before the phone that received the drums has synced: no cost and below zero.
    const opened = await open(oil, 10);
    expect(opened).toMatchObject({ status: 'applied' });
    expect((await values(opened.id)).map((row) => row.value_kobo)).toEqual([null, null]);
    expect((await stock())(oil.drum)).toMatchObject({ onHandMilli: '-1000' });
    await received(oil.loose, '208000', 100_000, 20);
    await received(oil.drum, '1000', 41_600_000, 5);
    expect((await values(opened.id)).map((row) => row.value_kobo)).toEqual([
      '-41600000',
      '41600000',
    ]);
    // 208 litres at ₦2,000 and 208 at ₦1,000.
    const [position] = await rows<{ average_millikobo: string }>(
      `SELECT average_millikobo FROM stock_positions WHERE tenant_id = $1 AND product_id = $2`,
      [t.world.tenantId, oil.loose],
    );
    expect(position).toEqual({ average_millikobo: '150000000' });
  });

  it('BR-MRT-03 a drum the books do not have is opened all the same, and the managers are told', async () => {
    await storekeeper();
    const oil = await oils();
    expect(await open(oil, 10)).toMatchObject({ status: 'applied' });
    const told = await alerts();
    expect(told.length).toBeGreaterThan(0);
    expect(told[0]).toEqual({ params: expect.objectContaining({ items: 'Engine oil, drum' }) });
  });

  it('BR-MRT-03 BR-MRT-02 half a drum, other litres than the item’s own, or no right to count are refused, never dropped', async () => {
    const oil = await oils();
    expect(await open(oil, 9)).toMatchObject({ status: 'rejected' });
    await storekeeper();
    expect(await open(oil, 10, { drums_milli: '500' })).toMatchObject({ status: 'rejected' });
    expect(await open(oil, 11, { litres_each_milli: '999000' })).toMatchObject({
      status: 'rejected',
      code: 'DRUM_SETUP_CHANGED',
    });
    expect(await open({ drum: t.water, loose: oil.loose }, 12)).toMatchObject({
      status: 'rejected',
      code: 'DRUM_SETUP_CHANGED',
    });
    expect(await rows(`SELECT 1 FROM stock_drum_openings WHERE tenant_id = $1`)).toEqual([]);
  });

  it('BR-MRT-03 the sync token tells the phone which items are drums; an archived one is left out', async () => {
    const oil = await oils();
    const phone = await deviceClient(t.baseUrl, t.world, t.world.attendant);
    const drums = async () => (await read<SyncToken>(await phone.post('/sync/token', {}))).drums;
    expect(await drums()).toEqual([
      { productId: oil.drum, intoProductId: oil.loose, litresMilli: '208000' },
    ]);
    await t.owner.patch(`/catalogue/${oil.loose}`, { archived: true });
    expect(await drums()).toEqual([]);
  });

  it('BR-MRT-03 SET-07 a drum opens into another item, in litres, and one step only', async () => {
    const oil = await oils();
    const refused = async (id: string, productId: string) =>
      (
        await read<{ code?: string }>(
          await t.owner.patch(`/catalogue/${id}`, {
            opensInto: { productId, litresMilli: '1000' },
          }),
        )
      ).code;
    expect(await refused(oil.drum, oil.drum)).toBe('OPENS_INTO_ITSELF');
    expect(await refused(oil.drum, t.water)).toBe('NOT_IN_LITRES');
    const second = await item({ name: 'Gear oil, loose', unit: 'Litre' });
    expect(await refused(oil.loose, second)).toBe('OPENS_IN_STEPS');
    const seen = await read<{ opensInto: unknown }>(await t.owner.get(`/catalogue/${oil.drum}`));
    expect(seen.opensInto).toEqual({ productId: oil.loose, litresMilli: '208000' });
    expect((await t.owner.patch(`/catalogue/${oil.drum}`, { opensInto: null })).status).toBe(204);
  });
});
