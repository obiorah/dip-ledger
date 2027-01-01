// RPT-10, RPT-11 (P1.7, ADR 0027): the NMDPRA records and the station's logs, from a day recorded as phones record it.
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { ReportDocument, ReportListItem, WetStockDay } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { stockRecordLayout, tradingDayBounds, tradingDayOf, uuidv7 } from '@dip-ledger/domain';
import { minutesIntoOneDay, testNow } from '../support/clock.js';
import {
  bootApp,
  createWorld,
  deviceClient,
  signIn,
  type ApiClient,
  type Person,
  type World,
} from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;
let attendant: ApiClient;
let pms: string;
let ago: string;
let tank1: string;
let tank2: string;
let nozzleA: string;
let nozzleB: string;

const MINUTE = 60_000;
const start = testNow() - 120 * MINUTE;
/**
 * Every test's records, minutes 0 to 100, move back by this so that they fall in one trading day: a run
 * near the day start would otherwise put the closing dips on the next day.
 */
const moved = minutesIntoOneDay(start, 0, 101);
const at = (minutes: number) => new Date(start + (minutes + moved) * MINUTE);

const read = async <T>(response: Response) => (await response.json()) as T;
const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);

async function made(path: string, body: object) {
  const response = await owner.post(path, body);
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return (await read<{ id: string }>(response)).id;
}

/** A tank of 33,000 L whose chart is 10 L a millimetre, so 1,000 mm is 10,000 L. */
async function newTank(name: string, productId = pms) {
  const id = await made(`/stations/${world.stationId}/tanks`, {
    name,
    productId,
    capacityMilli: '33000000',
  });
  const chart = await owner.request('PUT', `/tanks/${id}/calibration`, {
    rows: [
      { dipMm: 0, volumeMilli: '0' },
      { dipMm: 3300, volumeMilli: '33000000' },
    ],
  });
  expect(chart.status).toBe(204);
  return id;
}

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await deviceClient(baseUrl, world, world.manager);
  attendant = await deviceClient(baseUrl, world, world.attendant);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  pms = products.find((product) => product.presetKey === 'PMS')!.id;
  ago = products.find((product) => product.presetKey === 'AGO')!.id;
  tank1 = await newTank('Tank 1');
  tank2 = await newTank('Tank 2');
  await made(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [
      { name: 'A', tankId: tank1, startingMeter: '1000.50' },
      { name: 'B', tankId: tank1, startingMeter: '2000' },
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
    [world.tenantId, pms, new Date(testNow() - 3 * 86_400_000), world.owner.userId],
  );
  await recordTheDay();
}, 90_000);
afterAll(() => app?.close());

/** Uploads one row as if `person` made it on that device at that minute. */
async function upload(
  table: string,
  data: object,
  minute: number,
  from = manager,
  person: Person = world.manager,
) {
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
        createdBy: person.userId,
      },
    ],
  });
  const result = (await read<{ results: { status: string; reason?: string }[] }>(response))
    .results[0]!;
  expect(result, `${table}: ${result.reason ?? ''}`).toMatchObject({ status: 'applied' });
  return id;
}

const dip = (tank: string, purpose: string, mm: number, minute: number) =>
  upload('dips', { tank_id: tank, purpose, dip_mm: mm }, minute);

/** The attendant's shift on A and B: 100 L on A and 20.5 L on B, 120.5 L at ₦950, counted right. */
async function closedShift() {
  const shiftId = await upload(
    'shifts',
    {
      attendant_id: world.attendant.userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify([
        { nozzle_id: nozzleA, opening_meter: '1000.50', previous_meter: '1000.50' },
        { nozzle_id: nozzleB, opening_meter: '2000', previous_meter: '2000' },
      ]),
    },
    1,
    attendant,
    world.attendant,
  );
  await upload(
    'shift_closings',
    {
      shift_id: shiftId,
      nozzles: JSON.stringify([
        { nozzle_id: nozzleA, closing_meter: '1100.50' },
        { nozzle_id: nozzleB, closing_meter: '2020.50' },
      ]),
      declared_cash_kobo: '11447500',
      expected_cash_kobo: '11447500',
    },
    30,
    attendant,
    world.attendant,
  );
  return shiftId;
}

/** WET-03: 19,800 L before and 29,800 L after, nothing sold during it: 10,000 L received. */
async function delivery(minute: number) {
  const before = await dip(tank1, 'delivery_before', 1980, minute);
  const after = await dip(tank1, 'delivery_after', 2980, minute + 40);
  return upload(
    'deliveries',
    {
      product_id: pms,
      depot: 'Apapa',
      supplier: 'Lagos Fuels',
      waybill_no: 'WB-7',
      truck_no: 'LAG-7',
      driver_name: 'Sani',
      waybill_milli: '10000000',
      discharge_started_at: at(minute + 1).toISOString(),
      discharge_ended_at: at(minute + 39).toISOString(),
      tanks: JSON.stringify([
        {
          tank_id: tank1,
          before_dip_id: before,
          after_dip_id: after,
          nothing_sold: true,
          meters: [],
        },
      ]),
    },
    minute + 41,
  );
}

/** WET-13: 1,000 L from tank 1 to tank 2, which goes from 10,000 L to 11,000 L. */
async function transfer(minute: number) {
  const sentBefore = await dip(tank1, 'transfer_before', 2980, minute);
  const sentAfter = await dip(tank1, 'transfer_after', 2880, minute + 1);
  const transferId = await upload(
    'tank_transfers',
    {
      from_tank_id: tank1,
      to_station_id: world.stationId,
      to_tank_id: tank2,
      before_dip_id: sentBefore,
      after_dip_id: sentAfter,
      sent_at: at(minute + 2).toISOString(),
    },
    minute + 2,
  );
  const before = await dip(tank2, 'transfer_before', 1000, minute + 3);
  const after = await dip(tank2, 'transfer_after', 1100, minute + 4);
  await upload(
    'tank_transfer_arrivals',
    {
      transfer_id: transferId,
      before_dip_id: before,
      after_dip_id: after,
      arrived_at: at(minute + 5).toISOString(),
    },
    minute + 5,
  );
}

const day = tradingDayOf(at(0), '06:00');
const dayAfter = (date: string, count: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);

/** Two PMS tanks with both dips, a delivery, a transfer between them, a closed shift; AGO without a dip. */
async function recordTheDay() {
  await newTank('Diesel tank', ago);
  await dip(tank1, 'opening', 2000, 0);
  await dip(tank2, 'opening', 1000, 0);
  await closedShift();
  await delivery(31);
  await transfer(75);
  await dip(tank1, 'closing', 2888, 100);
  await dip(tank2, 'closing', 1100, 100);
}

const report = async (key: string, query = `from=${day}&to=${day}`, client = owner) => {
  const response = await client.get(`/reports/${key}?${query}&stationId=${world.stationId}`);
  const body = await response.text();
  expect(response.status, body).toBe(200);
  return JSON.parse(body) as ReportDocument;
};

describe('RPT-10 the daily stock record', () => {
  it('RPT-10 has the product’s day with waybill and depot, equal to the Tanks page', async () => {
    const { rows: lines, columns, notes } = await report('nmdpra-daily');
    expect(columns.map(({ key }) => key)).toEqual(
      stockRecordLayout(null).daily.map(({ key }) => key),
    );
    const petrol = lines.find((line) => line.waybills !== '')!;
    expect(petrol).toMatchObject({
      day,
      opening: '30000000',
      received: '10000000',
      waybills: 'WB-7',
      depots: 'Apapa',
      // A transfer between two tanks of the product moves nothing in or out of it.
      moved: '0',
      closing: '39880000',
      dips: 'Complete',
    });
    const page = await read<WetStockDay>(
      await owner.get(`/wet-stock/reconciliation?stationId=${world.stationId}&tradingDay=${day}`),
    );
    const tanks = page.tanks.filter((tank) => tank.productId === pms);
    expect(tanks).toHaveLength(2);
    const sum = (of: (tank: (typeof tanks)[number]) => string | null) =>
      tanks.reduce((total, tank) => total + BigInt(of(tank)!), 0n).toString();
    expect([petrol.opening, petrol.received, petrol.sold, petrol.closing, petrol.variance]).toEqual(
      [
        sum((tank) => tank.openingMilli),
        sum((tank) => tank.receivedMilli),
        sum((tank) => tank.meterSalesMilli),
        sum((tank) => tank.closingMilli),
        sum((tank) => tank.varianceMilli),
      ],
    );
    expect(notes.join(' ')).not.toContain('Not final');
  });

  it('RPT-10 a product without a dip says "No dip" and shows no estimate', async () => {
    const { rows: lines } = await report('nmdpra-daily');
    expect(lines.find((line) => line.dips === 'No dip')).toMatchObject({
      opening: null,
      closing: null,
      variance: null,
      // Nothing was recorded for it at all: no figure, not 0.
      received: null,
      sold: null,
    });
  });

  it('RPT-10 the monthly summary adds the days up and splits where the business’s month starts', async () => {
    const from = dayAfter(day, -2);
    const query = `from=${from}&to=${day}`;
    const split = Number(day.slice(8)) <= 28 ? Number(day.slice(8)) : 28;
    const daily = await report('nmdpra-daily', query);
    const whole = (await report('nmdpra-monthly', query)).rows.filter(
      (line) => line.deliveries === '1',
    );
    expect(whole).toHaveLength(1);
    expect(whole[0]).toMatchObject({ received: '10000000', closing: '39880000' });
    const petrolDays = daily.rows.filter((line) => line.product === whole[0]!.product);
    expect(whole[0]!.sold).toBe(
      petrolDays.reduce((sum, line) => sum + BigInt(line.sold ?? 0), 0n).toString(),
    );
    expect(whole[0]!.variance).toBe(
      petrolDays.reduce((sum, line) => sum + BigInt(line.variance ?? 0), 0n).toString(),
    );
    const layout = { ...stockRecordLayout(null), monthStartDay: split };
    expect((await owner.request('PUT', '/stock-record-layout', layout)).status).toBe(200);
    const months = new Set((await report('nmdpra-monthly', query)).rows.map((line) => line.month));
    const starts = daily.rows.some(
      (line) => line.day! > from && Number(line.day!.slice(8)) === split,
    );
    expect(months.size).toBeGreaterThanOrEqual(starts ? 2 : 1);
    await owner.request('PUT', '/stock-record-layout', stockRecordLayout(null));
  });

  it('RPT-10 the owner hides, renames and orders the columns, on the screen and in the files', async () => {
    const layout = stockRecordLayout(null);
    const [date, product, unit, ...rest] = layout.daily;
    const changed = {
      ...layout,
      daily: [{ ...product!, label: 'PRODUCT' }, date!, { ...unit!, shown: false }, ...rest],
    };
    expect((await owner.request('PUT', '/stock-record-layout', changed)).status).toBe(200);
    expect((await read<typeof layout>(await owner.get('/stock-record-layout'))).daily).toEqual(
      changed.daily,
    );
    const shown = await report('nmdpra-daily');
    expect(shown.columns.slice(0, 3).map(({ label }) => label)).toEqual([
      'PRODUCT',
      'Date',
      'Opening stock',
    ]);
    for (const format of ['xlsx', 'pdf']) {
      const file = await owner.get(
        `/reports/nmdpra-daily/export?from=${day}&to=${day}&stationId=${world.stationId}&format=${format}`,
      );
      expect(file.status).toBe(200);
      expect((await file.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    }
    const audit = await rows(
      `SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'settings.stock_record_layout'`,
    );
    expect(audit.length).toBeGreaterThan(0);
    for (const bad of [
      { ...layout, daily: layout.daily.map((column) => ({ ...column, shown: false })) },
      { ...layout, daily: [...layout.daily, layout.daily[0]] },
      { ...layout, daily: [{ key: 'cost', label: 'Cost', shown: true }] },
      { ...layout, daily: [{ ...layout.daily[0], label: ' ' }] },
      { ...layout, monthStartDay: 31 },
    ])
      expect((await owner.request('PUT', '/stock-record-layout', bad)).status).toBe(400);
  });
});

describe('RPT-10 beside the wet-stock report and an archived tank', () => {
  it('RPT-10 RPT-04 the month’s variance is the wet-stock report’s, tank by tank', async () => {
    const query = `from=${dayAfter(day, -2)}&to=${day}`;
    const month = (await report('nmdpra-monthly', query)).rows;
    const wet = (await report('wet-stock', query)).sections![0]!.rows;
    const net = wet.filter((line) => line.net !== null);
    expect(net.length).toBeGreaterThan(0);
    const sum = (values: (string | null | undefined)[]) =>
      values.reduce((total, value) => total + BigInt(value ?? 0), 0n);
    expect(sum(month.map((line) => line.variance))).toBe(sum(net.map((line) => line.net)));
  });

  it('RPT-10 SET-14 a tank archived the day before leaves the product’s stock of the day whole', async () => {
    const before = (await report('nmdpra-daily')).rows.find((line) => line.waybills !== '');
    const old = await newTank('Old tank', pms);
    await dip(old, 'closing', 500, -1440);
    await rows(`UPDATE tanks SET archived_at = $2 WHERE tenant_id = $1 AND id = $3`, [
      world.tenantId,
      at(-1439),
      old,
    ]);
    const query = `from=${dayAfter(day, -1)}&to=${day}`;
    const wet = (await report('wet-stock', query)).sections![0]!.rows;
    expect(wet.some((line) => line.tank!.startsWith('Old tank'))).toBe(true);
    const after = (await report('nmdpra-daily', query)).rows;
    expect(after.find((line) => line.waybills !== '')).toEqual(before);
    // The day it was dipped still has it, and the other tanks' missing dips are named.
    expect(
      after.find((line) => line.day === dayAfter(day, -1) && line.product === before!.product)!
        .dips,
    ).toContain('Tank 1');
  });
});

describe('RPT-11 the logs', () => {
  it('RPT-11 SHF-08 lists the pump tests, also one taken back, and leaves the calibration date empty', async () => {
    const shiftId = await upload(
      'shifts',
      {
        attendant_id: world.attendant.userId,
        mode: 'per_transaction',
        nozzles: JSON.stringify([
          { nozzle_id: nozzleA, opening_meter: '1100.50', previous_meter: '1100.50' },
        ]),
      },
      90,
      attendant,
      world.attendant,
    );
    const test = (minute: number) =>
      upload(
        'pump_tests',
        {
          shift_id: shiftId,
          nozzle_id: nozzleA,
          dispensed_milli: '20000',
          returned_milli: '20000',
          witness_staff_number: world.attendant.staffNumber,
        },
        minute,
      );
    await test(91);
    const wrong = await test(92);
    await upload('pump_tests', { reverses_id: wrong, reason: 'Wrong nozzle' }, 93);
    const { rows: lines } = await report('pump-tests');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      day,
      pump: 'Pump 1, A',
      dispensed: '20000',
      returned: '20000',
      witness: world.attendant.name,
      by: world.manager.name,
      calibrated: null,
      state: 'Stands',
    });
    expect(lines[1]!.state).toBe('Taken back: Wrong nozzle');
  });

  it('RPT-11 lists each price change with when, who and the price before, never one still to come', async () => {
    const { from } = tradingDayBounds(day, '06:00');
    const first = new Date(from.getTime() + 60_000);
    const insert = (kobo: number, effectiveAt: Date, stationId: string | null) =>
      rows(
        `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, station_id, set_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [world.tenantId, pms, kobo, effectiveAt, stationId, world.owner.userId],
      );
    await insert(97000, first, null);
    await insert(96000, new Date(first.getTime() + 60_000), world.stationId);
    await insert(99000, new Date(Date.now() + 3_600_000), world.stationId);
    const { rows: lines } = await report('price-log');
    expect(
      lines.map((line) => [line.before, line.after, line.change, line.scope, line.by]),
    ).toEqual([
      ['95000', '97000', '2000', 'Company price', world.owner.name],
      ['97000', '96000', '-1000', 'Station price', world.owner.name],
    ]);
    // Another station never left the company price.
    const other = await owner.get(
      `/reports/price-log?from=${day}&to=${day}&stationId=${world.otherStationId}`,
    );
    expect((await read<ReportDocument>(other)).rows).toHaveLength(1);
  });
});

describe('RPT-10 RPT-11 who sees them', () => {
  it('RPT-10 a manager sees their own station and does not set the columns', async () => {
    const web = await signIn(baseUrl, world.manager.email, world.tenantId);
    await report('nmdpra-daily', undefined, web);
    const other = await web.get(
      `/reports/nmdpra-daily?from=${day}&to=${day}&stationId=${world.otherStationId}`,
    );
    expect(other.status).toBe(403);
    expect((await web.get('/stock-record-layout')).status).toBe(403);
    expect((await web.request('PUT', '/stock-record-layout', stockRecordLayout(null))).status).toBe(
      403,
    );
  });

  // Last: it changes the manager's role.
  it('RPT-10 RPT-11 a storekeeper sees the records and the pump tests, not the prices', async () => {
    await rows(
      `UPDATE role_assignments SET role = 'storekeeper' WHERE tenant_id = $1 AND membership_id = $2`,
      [world.tenantId, world.manager.membershipId],
    );
    const store = await signIn(baseUrl, world.manager.email, world.tenantId);
    const keys = (await read<ReportListItem[]>(await store.get('/reports'))).map(({ key }) => key);
    expect(keys).toEqual(expect.arrayContaining(['nmdpra-daily', 'nmdpra-monthly', 'pump-tests']));
    expect(keys).not.toContain('price-log');
  });
});
