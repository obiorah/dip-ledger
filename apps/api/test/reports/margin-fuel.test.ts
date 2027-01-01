// RPT-05, EXP1-05 (P1.7): what fuel cost when it was sold, and the station's profit and loss: deliveries at two
// prices, a shift reopened and corrected, the closing dip and an approved expense, all uploaded as the phone does.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { ReportDocument } from '@dip-ledger/contracts';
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
import { minutesIntoOneDay, testNow } from '../support/clock.js';
import { seedMonth, type BookDay } from './seeded-month.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;
let attendant: ApiClient;
let pms: string;
let tank: string;
let nozzle: string;
let day: string;

const MINUTE = 60_000;
const start = testNow() - 130 * MINUTE;
const moved = minutesIntoOneDay(start, 0, 110);
const at = (minutes: number) => new Date(start + (minutes + moved) * MINUTE);

const read = async <T>(response: Response) => (await response.json()) as T;
const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
async function made(path: string, body: object) {
  const response = await owner.post(path, body);
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return (await read<{ id: string }>(response)).id;
}

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

/** A tank of 33,000 L whose chart is 10 L a millimetre, one nozzle, and PMS at ₦950. */
beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await deviceClient(baseUrl, world, world.manager);
  attendant = await deviceClient(baseUrl, world, world.attendant);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  pms = products.find((product) => product.presetKey === 'PMS')!.id;
  tank = await made(`/stations/${world.stationId}/tanks`, {
    name: 'Tank 1',
    productId: pms,
    capacityMilli: '33000000',
  });
  await owner.request('PUT', `/tanks/${tank}/calibration`, {
    rows: [
      { dipMm: 0, volumeMilli: '0' },
      { dipMm: 3300, volumeMilli: '33000000' },
    ],
  });
  await made(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [{ name: 'A', tankId: tank, startingMeter: '1000.50' }],
  });
  const station = await read<{ pumps: { nozzles: { id: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzle = station.pumps[0]!.nozzles[0]!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 95000, $3, $4)`,
    [world.tenantId, pms, new Date(testNow() - 3 * 86_400_000), world.owner.userId],
  );
});

async function upload(table: string, data: object, minute: number, from = manager) {
  const id = uuidv7(at(minute).getTime(), randomBytes(10));
  const response = await from.post('/sync/upload', {
    entries: [
      {
        opId: randomBytes(8).toString('hex'),
        op: 'PUT',
        table,
        id,
        data,
        createdAt: at(minute).toISOString(),
        createdBy: (from === attendant ? world.attendant : world.manager).userId,
      },
    ],
  });
  const result = (await read<{ results: { status: string; reason?: string }[] }>(response))
    .results[0]!;
  expect(result, `${table}: ${result.reason ?? ''}`).toMatchObject({ status: 'applied' });
  return id;
}
const dip = (purpose: string, mm: number, minute: number) =>
  upload('dips', { tank_id: tank, purpose, dip_mm: mm }, minute);

/** (afterMm − beforeMm) × 10 L received, ending 1.5 minutes after `minute`. */
async function deliver(minute: number, beforeMm: number, afterMm: number, costKobo?: string) {
  const before = await dip('delivery_before', beforeMm, minute);
  const after = await dip('delivery_after', afterMm, minute + 2);
  return upload(
    'deliveries',
    {
      product_id: pms,
      depot: 'Apapa',
      supplier: 'Lagos Fuels',
      waybill_no: `WB-${minute}`,
      truck_no: 'LAG-7',
      driver_name: 'Sani',
      waybill_milli: String((afterMm - beforeMm) * 10_000),
      ...(costKobo ? { product_cost_per_unit_kobo: costKobo } : {}),
      discharge_started_at: at(minute + 0.5).toISOString(),
      discharge_ended_at: at(minute + 1.5).toISOString(),
      tanks: JSON.stringify([
        {
          tank_id: tank,
          before_dip_id: before,
          after_dip_id: after,
          nothing_sold: true,
          meters: [],
        },
      ]),
    },
    minute + 3,
  );
}

/** 120.5 L at ₦950, counted right. */
async function closedShift() {
  const shiftId = await upload(
    'shifts',
    {
      attendant_id: world.attendant.userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify([
        { nozzle_id: nozzle, opening_meter: '1000.50', previous_meter: '1000.50' },
      ]),
    },
    10,
    attendant,
  );
  await upload(
    'shift_closings',
    {
      shift_id: shiftId,
      nozzles: JSON.stringify([{ nozzle_id: nozzle, closing_meter: '1121' }]),
      declared_cash_kobo: '11447500',
      expected_cash_kobo: '11447500',
    },
    30,
    attendant,
  );
  [{ day }] = (await rows<{ day: string }>(
    'SELECT trading_day::text AS day FROM shifts WHERE id = $1',
    [shiftId],
  )) as [{ day: string }];
  return shiftId;
}

const report = async (key: string) => {
  const response = await owner.get(
    `/reports/${key}?stationId=${world.stationId}&from=${day}&to=${day}`,
  );
  expect(response.status).toBe(200);
  return read<ReportDocument>(response);
};
const amounts = async () => {
  const { rows: lines } = await report('station-profit');
  return Object.fromEntries(lines.map((row) => [row.line!, row.amount0]));
};

describe('RPT-05 the margin of fuel', () => {
  it('RPT-05 BR-WET-06 a shift costs the average when it closed, not the later delivery’s', async () => {
    await deliver(2, 2000, 2020, '80000');
    await closedShift();
    await deliver(40, 2008, 2028, '90000');
    // 120.5 L × ₦950 = ₦114,475; × ₦800 = ₦96,400.
    expect((await report('gross-margin')).rows).toEqual([
      {
        station: 'Main',
        product: expect.any(String),
        sold: '120500',
        unit: 'litre',
        sales: '11447500',
        cost: '9640000',
        margin: '1807500',
        share: '1579',
        uncosted: '0',
      },
    ]);
  });

  it('SHF-17 RPT-05 a corrected shift’s sales and cost take the place of its first ones', async () => {
    await deliver(2, 2000, 2020, '80000');
    const shiftId = await closedShift();
    expect(
      (await owner.post(`/shifts/${shiftId}/reopen`, { reason: 'Meter misread' })).status,
    ).toBe(204);
    const corrected = await owner.post(`/shifts/${shiftId}/corrections`, {
      nozzles: [{ nozzleId: nozzle, openingMeter: '1000.50', closingMeter: '1111' }],
      cardKobo: '0',
      transferKobo: '0',
      declaredCashKobo: '10497500',
    });
    expect(corrected.status).toBe(204);
    expect((await report('gross-margin')).rows[0]).toMatchObject({
      sold: '110500',
      sales: '10497500',
      cost: '8840000',
    });
  });

  it('RPT-05 fuel sold that the stock ledger does not hold has no cost, which is no cost of ₦0', async () => {
    await deliver(2, 2000, 2020, '80000');
    await closedShift();
    // Nothing in the app does this: a later closing with the same litres and no ledger entry of its own.
    const again = randomUUID();
    await rows(
      `INSERT INTO shift_closings
       SELECT (jsonb_populate_record(c, jsonb_build_object('id', $2::text, 'version', c.version + 1))).*
         FROM shift_closings c WHERE c.tenant_id = $1`,
      [world.tenantId, again],
    );
    await rows(
      `INSERT INTO shift_closing_segments
       SELECT (jsonb_populate_record(s, jsonb_build_object('id', gen_random_uuid(), 'closing_id', $2::text))).*
         FROM shift_closing_segments s WHERE s.tenant_id = $1`,
      [world.tenantId, again],
    );
    expect((await report('gross-margin')).rows).toMatchObject([
      { sales: '11447500', cost: null, margin: null, uncosted: '11447500' },
    ]);
  });

  it('WET-11 RPT-05 a delivery with no cost is flagged and costed at the last known cost; fuel never costed is left out', async () => {
    await deliver(2, 2000, 2020);
    await closedShift();
    expect(await report('gross-margin')).toMatchObject({
      rows: [{ cost: null, margin: null, uncosted: '11447500' }],
      totals: { cost: null, uncosted: '11447500' },
      // Above the table, with the way to the delivery; what is under it says which fuel.
      warnings: [
        {
          text: expect.stringMatching(/^Cost missing: 100\.00% of sales have no cost\./),
          links: [
            {
              label: 'Deliveries with no cost at Main',
              path: `/deliveries?station=${world.stationId}&from=${day}&to=${day}&cost=missing`,
            },
          ],
        },
      ],
      notes: expect.arrayContaining([
        expect.stringMatching(/^Cost missing on 1 delivery of .* at Main/),
      ]),
    });
  });
});

describe('EXP1-05 the station’s profit and loss', () => {
  it('RPT-05 EXP1-05 sales with no cost are warned about above the table, as what is left is then no result', async () => {
    await deliver(2, 2000, 2020);
    await closedShift();
    const body = await report('station-profit');
    expect(body.warnings).toHaveLength(1);
    expect(body.warnings![0]!.text).toContain('100.00% of sales have no cost');
    expect(body.warnings![0]!.text).toContain('is not the real result');
    expect(body.warnings![0]!.links).toHaveLength(1);
    expect(await amounts()).toMatchObject({
      'Fuel sales': '11447500',
      'Cost of fuel sold': null,
      'Gross margin': null,
      'Left after these': null,
    });
  });

  it('RPT-05 with a cost for every sale there is no warning', async () => {
    await deliver(2, 2000, 2020, '80000');
    await closedShift();
    for (const key of ['gross-margin', 'station-profit'])
      expect((await report(key)).warnings, key).toEqual([]);
  });

  it('EXP1-05 RPT-05 takes approved expenses by category and the fuel the dips say is lost off the margin', async () => {
    await dip('opening', 2000, 0);
    await deliver(2, 2000, 2020, '80000');
    await closedShift();
    await deliver(40, 2008, 2028, '90000');
    // 20,000 + 200 − 120.5 + 200 = 20,279.5 L expected; the dip says 20,270 L: 9.5 L lost at ₦871.55635.
    await dip('closing', 2027, 100);
    const [category] = await rows<{ id: string; name: string }>(
      `SELECT id, name FROM expense_categories WHERE tenant_id = $1 AND preset_key = 'generator_diesel'`,
    );
    // ₦5,000 is approved by itself (EXP1-02); ₦30,000 waits for the owner, so it is not taken off.
    for (const amountKobo of ['500000', '3000000'])
      await upload(
        'expenses',
        {
          category_id: category!.id,
          amount_kobo: amountKobo,
          payee: 'Ade',
          source: 'bank_transfer',
          spent_on: day,
          note: null,
        },
        50,
      );
    expect(await amounts()).toEqual({
      'Fuel sales': '11447500',
      // No till, count, write-off or transfer: not recorded, which is not ₦0.00.
      'Shop sales without VAT': null,
      'Left out: sales with no cost': '0',
      'Cost of fuel sold': '-9640000',
      'Cost of shop goods sold': null,
      'Gross margin': '1807500',
      [`Expense: ${category!.name}`]: '-500000',
      'Shop write-offs': null,
      'Stock count differences': null,
      'Fuel loss or gain in the tanks': '-827979',
      'Sent to another tank or station and not arrived': null,
      'Shop cost corrections': null,
      'Left after these': '479521',
    });
  });

  it('RPT-05 a day without its closing dip has no loss or gain, and the page says so', async () => {
    await dip('opening', 2000, 0);
    await deliver(2, 2000, 2020, '80000');
    await closedShift();
    expect(await amounts()).toMatchObject({ 'Fuel loss or gain in the tanks': null });
    expect((await report('station-profit')).notes).toContainEqual(
      expect.stringContaining('leaves out 1 tank day with a dip missing'),
    );
  });

  it('INV-10 EXP1-05 goods sent that did not arrive are the sender’s loss, at what they cost', async () => {
    const water = await made('/catalogue', {
      name: 'Eva water 75cl',
      unit: 'bottle',
      vatStatus: 'standard',
    });
    const [supplier] = await rows<{ id: string }>(
      `INSERT INTO suppliers (tenant_id, name, created_by) VALUES ($1, 'Drinks depot', $2) RETURNING id`,
      [world.tenantId, world.owner.userId],
    );
    const received = await owner.post('/mart/goods-receipts', {
      id: randomUUID(),
      stationId: world.stationId,
      supplierId: supplier!.id,
      orderId: null,
      supplierInvoiceNo: '',
      note: '',
      lines: [
        {
          orderLineId: null,
          unitId: null,
          batchNo: '',
          expiresOn: null,
          productId: water,
          quantityMilli: '10000',
          unitCostKobo: '50000',
        },
      ],
    });
    expect(received.status, await received.clone().text()).toBeLessThan(300);
    const sent = await owner.post('/mart/transfers', {
      id: randomUUID(),
      stationId: world.stationId,
      toStationId: world.otherStationId,
      note: '',
      lines: [{ productId: water, quantityMilli: '6000' }],
    });
    const transfer = await read<{ id: string; lines: { id: string }[] }>(sent);
    const arrived = await owner.post(`/mart/transfers/${transfer.id}/arrival`, {
      id: randomUUID(),
      note: '',
      lines: [{ lineId: transfer.lines[0]!.id, receivedMilli: '4000' }],
    });
    expect(arrived.status).toBeLessThan(300);
    const now = (await read<{ tradingDay: string }>(await owner.get('/overview'))).tradingDay;
    const body = await read<ReportDocument>(
      await owner.get(`/reports/station-profit?from=${now}&to=${now}`),
    );
    expect(body.columns.map((column) => column.label)).toEqual([
      'Line',
      'Main (₦)',
      'Other (₦)',
      'All stations (₦)',
    ]);
    expect(body.rows.find((row) => String(row.line).startsWith('Sent to another'))).toEqual({
      line: 'Sent to another tank or station and not arrived',
      amount0: '-100000',
      amount1: null,
      amount2: '-100000',
    });
  });
});

describe('RPT-05 RPT-13 the margin and the daily figures', () => {
  it('RPT-05 RPT-13 over a month with reopened shifts and late uploads, fuel sold is the daily figures’ to the kobo and the millilitre', async () => {
    const month = await seedMonth(baseUrl, adminUrl);
    await month.arriveLate();
    const names = new Set(
      (
        await rows<{ name: string }>(
          `SELECT name FROM products WHERE tenant_id = $1 AND kind = 'fuel'`,
          [month.world.tenantId],
        )
      ).map((row) => row.name),
    );
    const get = async (from: string, to: string) => {
      const response = await month.owner.get(
        `/reports/gross-margin?stationId=${month.world.stationId}&from=${from}&to=${to}`,
      );
      expect(response.status).toBe(200);
      return (await read<ReportDocument>(response)).rows.filter(
        (row) => row.product && names.has(row.product),
      );
    };
    const add = (values: (string | bigint | null | undefined)[]) =>
      values.reduce<bigint>((all, each) => all + BigInt(each ?? 0), 0n);
    const fuels = (day: BookDay) => Object.values(day.fuels);
    const whole = await get(month.from, month.to);
    expect(add(whole.map((row) => row.sales))).toBe(
      add(month.book.flatMap((day) => fuels(day).map((fuel) => fuel.valueKobo))),
    );
    expect(add(whole.map((row) => row.sold))).toBe(
      add(month.book.flatMap((day) => fuels(day).map((fuel) => fuel.soldMilli))),
    );
    for (const day of month.book.slice(0, 8)) {
      const rowsOfDay = await get(day.tradingDay, day.tradingDay);
      expect(add(rowsOfDay.map((row) => row.sales)), day.tradingDay).toBe(
        add(fuels(day).map((fuel) => fuel.valueKobo)),
      );
    }
  }, 90_000);
});
