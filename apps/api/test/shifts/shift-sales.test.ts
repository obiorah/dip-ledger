// SHF-15: a shift's sales, GET /shifts/:shiftId/sales.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { ShiftSales } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { uuidv7 } from '@dip-ledger/domain';
import {
  bootApp,
  createWorld,
  deviceClient,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let managerWeb: ApiClient;
let attendant: ApiClient;
let nozzleA: string;
let nozzleB: string;
let pms: string;

const MINUTE = 60_000;
const start = Date.now() - 120 * MINUTE;
const at = (minutes: number) => new Date(start + minutes * MINUTE);

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  managerWeb = await signIn(baseUrl, world.manager.email, world.tenantId);
  attendant = await deviceClient(baseUrl, world, world.attendant);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  pms = products.find((product) => product.presetKey === 'PMS')!.id;
  const tankId = await made(`/stations/${world.stationId}/tanks`, {
    name: 'Tank 1',
    productId: pms,
    capacityMilli: '33000000',
  });
  await made(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [
      { name: 'A', tankId, startingMeter: '1000.50' },
      { name: 'B', tankId, startingMeter: '2000' },
    ],
  });
  const station = await read<{ pumps: { nozzles: { id: string; name: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzleA = station.pumps[0]!.nozzles.find((nozzle) => nozzle.name === 'A')!.id;
  nozzleB = station.pumps[0]!.nozzles.find((nozzle) => nozzle.name === 'B')!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 95000, $3, $4)`,
    [world.tenantId, pms, new Date(start - 3 * 86_400_000), world.owner.userId],
  );
});

const read = async <T>(response: Response) => (await response.json()) as T;
async function made(path: string, body: object) {
  const response = await owner.post(path, body);
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return (await read<{ id: string }>(response)).id;
}
const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);

/** Uploads one record as if the attendant made it on the station's device at that minute. */
async function put(table: string, minute: number, data: object) {
  const id = uuidv7(at(minute).getTime(), randomBytes(10));
  const response = await attendant.post('/sync/upload', {
    entries: [
      {
        opId: randomBytes(8).toString('hex'),
        op: 'PUT',
        table,
        id,
        data,
        createdAt: at(minute).toISOString(),
        createdBy: world.attendant.userId,
      },
    ],
  });
  const body = await read<{ results: { status: string; code?: string }[] }>(response);
  expect(body.results[0]).toMatchObject({ status: 'applied' });
  return id;
}
const open = (minute: number, mode: string) =>
  put('shifts', minute, {
    attendant_id: world.attendant.userId,
    mode,
    nozzles: JSON.stringify([
      { nozzle_id: nozzleA, opening_meter: '1000.50', previous_meter: '1000.50' },
      { nozzle_id: nozzleB, opening_meter: '2000', previous_meter: '2000' },
    ]),
  });
/** 10 litres at ₦950. */
const sale = (minute: number, shiftId: string, method: string, reference?: string) =>
  put('fuel_sales', minute, {
    shift_id: shiftId,
    nozzle_id: nozzleA,
    entered_as: 'litres',
    quantity_milli: '10000',
    unit_price_kobo: '95000',
    amount_kobo: '950000',
    method,
    ...(reference ? { reference } : {}),
  });
/** 100 l on A and 20.5 on B: ₦114,475 by the meters. */
const close = (minute: number, shiftId: string, extra: object) =>
  put('shift_closings', minute, {
    shift_id: shiftId,
    nozzles: JSON.stringify([
      { nozzle_id: nozzleA, closing_meter: '1100.50' },
      { nozzle_id: nozzleB, closing_meter: '2020.50' },
    ]),
    ...extra,
  });
const salesOf = async (client: ApiClient, shiftId: string, query = '') => {
  const response = await client.get(`/shifts/${shiftId}/sales${query}`);
  expect(response.status).toBe(200);
  return read<ShiftSales>(response);
};

describe('SHF-15 a shift sales', () => {
  it('SHF-15 a shift recorded sale by sale lists every sale, keeps voided ones marked and leaves them out of the sums', async () => {
    const shiftId = await open(0, 'per_transaction');
    await sale(1, shiftId, 'cash');
    await sale(2, shiftId, 'card', 'POS 4471');
    const wrong = await sale(3, shiftId, 'transfer');
    await put('fuel_sale_voids', 4, { sale_id: wrong, reason: 'wrong_amount', note: 'Typed 10' });

    // Open: what has synced so far, with no value by the meters yet.
    let body = await salesOf(managerWeb, shiftId);
    expect(body).toMatchObject({
      soFar: true,
      shift: { shiftId, stationId: world.stationId, mode: 'per_transaction', status: 'open' },
      rungUp: {
        rungUpKobo: '1900000',
        cashKobo: '950000',
        cardKobo: '950000',
        transferKobo: '0',
        count: 2,
        voidedCount: 1,
      },
      declared: null,
      metersKobo: null,
      nextOffset: null,
    });
    expect(body.sales).toEqual([
      expect.objectContaining({ method: 'cash', voided: null, nozzle: 'Pump 1 A' }),
      expect.objectContaining({ method: 'card', reference: 'POS 4471', voided: null }),
      expect.objectContaining({
        saleId: wrong,
        method: 'transfer',
        quantityMilli: '10000',
        amountKobo: '950000',
        voided: expect.objectContaining({ reason: 'wrong_amount', note: 'Typed 10' }),
      }),
    ]);

    // Closed and waiting for a decision: the value by the meters beside the sales rung up.
    await close(20, shiftId, { declared_cash_kobo: '9000000', expected_cash_kobo: '10497500' });
    body = await salesOf(owner, shiftId);
    expect(body).toMatchObject({
      soFar: false,
      shift: { status: 'pending_approval' },
      rungUp: { rungUpKobo: '1900000', count: 2, voidedCount: 1 },
      metersKobo: '11447500',
    });
    expect(body.shift.closedAt).not.toBeNull();
  });

  it('SHF-15 a shift recorded as totals lists no sales and gives its totals by payment method', async () => {
    const shiftId = await open(0, 'totals');
    let body = await salesOf(owner, shiftId);
    expect(body).toMatchObject({ soFar: true, rungUp: null, declared: null, sales: [] });

    await close(20, shiftId, {
      card_kobo: '3000000',
      transfer_kobo: '2000000',
      declared_cash_kobo: '6447500',
      expected_cash_kobo: '6447500',
    });
    body = await salesOf(owner, shiftId);
    expect(body).toMatchObject({
      soFar: false,
      shift: { mode: 'totals' },
      rungUp: null,
      declared: { cashKobo: '6447500', cardKobo: '3000000', transferKobo: '2000000' },
      metersKobo: '11447500',
      sales: [],
      nextOffset: null,
    });
  });

  it('SHF-15 600 sales come a page at a time, and the sums cover the whole shift', async () => {
    const shiftId = await open(0, 'per_transaction');
    // 600 cash sales of ₦950 (1 litre each), a second apart; every 100th one voided.
    await rows(
      `INSERT INTO fuel_sales (id, tenant_id, station_id, shift_id, nozzle_id, product_id, entered_as,
         quantity_milli, unit_price_kobo, amount_kobo, method, sold_at, trading_day, created_by)
       SELECT gen_random_uuid(), s.tenant_id, s.station_id, s.id, $2, $3, 'litres', 1000, 95000, 95000,
         CASE WHEN n % 3 = 0 THEN 'card' ELSE 'cash' END, s.opened_at + n * interval '1 second',
         s.trading_day, s.attendant_id
       FROM shifts s, generate_series(1, 600) AS n WHERE s.id = $1`,
      [shiftId, nozzleA, pms],
    );
    await rows(
      `INSERT INTO fuel_sale_voids (id, tenant_id, station_id, shift_id, sale_id, reason, created_by, voided_at)
       SELECT gen_random_uuid(), tenant_id, station_id, shift_id, id, 'other', created_by, sold_at
       FROM (SELECT *, row_number() OVER (ORDER BY sold_at) AS n FROM fuel_sales WHERE shift_id = $1) AS f
       WHERE n % 100 = 0`,
      [shiftId],
    );

    const first = await salesOf(managerWeb, shiftId);
    expect(first.sales).toHaveLength(100);
    expect(first.nextOffset).toBe(100);
    // 594 stand: ₦564,300. Of the 200 card sales (every third), 2 are voided (the 300th and 600th).
    expect(first.rungUp).toEqual({
      rungUpKobo: '56430000',
      cardKobo: (198n * 95_000n).toString(),
      transferKobo: '0',
      cashKobo: (396n * 95_000n).toString(),
      count: 594,
      voidedCount: 6,
    });
    const seen = new Set<string>();
    let offset: number | null = 0;
    let pages = 0;
    while (offset !== null) {
      const page = await salesOf(managerWeb, shiftId, `?offset=${offset}&limit=200`);
      expect(page.rungUp).toEqual(first.rungUp);
      for (const each of page.sales) seen.add(each.saleId);
      offset = page.nextOffset;
      pages += 1;
    }
    expect(pages).toBe(3);
    expect(seen.size).toBe(600);
    expect((await managerWeb.get(`/shifts/${shiftId}/sales?limit=201`)).status).toBe(400);
  });

  it("SHF-15 RPT-14 another station's shift, a storekeeper, an attendant and a shift that does not exist are refused", async () => {
    const shiftId = await open(0, 'per_transaction');
    await sale(1, shiftId, 'cash');
    await rows('UPDATE role_assignments SET station_id = $1 WHERE id = $2', [
      world.otherStationId,
      world.manager.assignmentIds[0],
    ]);
    let response = await managerWeb.get(`/shifts/${shiftId}/sales`);
    expect(response.status).toBe(404);
    let text = await response.text();
    for (const secret of ['Main', 'Pump 1', 'Kobo', shiftId]) expect(text).not.toContain(secret);

    await rows(`UPDATE role_assignments SET role = 'storekeeper', station_id = $1 WHERE id = $2`, [
      world.stationId,
      world.manager.assignmentIds[0],
    ]);
    response = await managerWeb.get(`/shifts/${shiftId}/sales`);
    expect(response.status).toBe(404);
    text = await response.text();
    expect(text).not.toMatch(/Kobo|Main/);

    // An accountant reads every station's shift reports, so sees the sales.
    await rows(`UPDATE role_assignments SET role = 'accountant', station_id = NULL WHERE id = $1`, [
      world.manager.assignmentIds[0],
    ]);
    expect((await salesOf(managerWeb, shiftId)).rungUp?.count).toBe(1);

    expect((await owner.get(`/shifts/${randomUUID()}/sales`)).status).toBe(404);
    expect((await owner.get('/shifts/not-a-shift/sales')).status).toBe(400);
    expect((await attendant.get(`/shifts/${shiftId}/sales`)).status).toBe(403);
  });
});
