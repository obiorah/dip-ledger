// WET-07 to WET-09: the daily reconciliation of a station's tanks from its dips, deliveries, transfers and
// shift sales, with the tank ledger posting sales by closing version and a reopened shift reversing them
// (SHF-17). Everything happens on one trading day, two hours before the test clock.
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { uuidv7 } from '@dip-ledger/domain';
import type {
  DeliveryList,
  Overview,
  ReportDocument,
  ReportListItem,
  ToleranceList,
  WetStockDay,
  WetStockDayTank,
  WetStockToday,
  WetStockTrend,
} from '@dip-ledger/contracts';
import {
  bootApp,
  createWorld,
  deviceClient,
  signIn,
  type ApiClient,
  type Person,
  type World,
} from '../support/world.js';
import { minutesIntoOneDay, testNow } from '../support/clock.js';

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

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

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

beforeEach(async () => {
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
    [world.tenantId, pms, new Date(testNow() - 86_400_000), world.owner.userId],
  );
});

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

const tradingDay = async () =>
  (
    await rows<{ day: string }>(
      `SELECT trading_day::text AS day FROM dips WHERE tenant_id = $1 LIMIT 1`,
    )
  )[0]!.day;

async function reconciliation(caller: ApiClient, stationId = world.stationId) {
  return caller.get(
    `/wet-stock/reconciliation?stationId=${stationId}&tradingDay=${await tradingDay()}`,
  );
}
async function tankDay(tankId: string, caller = owner): Promise<WetStockDayTank> {
  const response = await reconciliation(caller);
  expect(response.status).toBe(200);
  return (await read<WetStockDay>(response)).tanks.find((tank) => tank.tankId === tankId)!;
}

const correction = () => ({
  nozzles: [
    { nozzleId: nozzleA, openingMeter: '1000.50', closingMeter: '1090.50' },
    { nozzleId: nozzleB, openingMeter: '2000', closingMeter: '2020.50' },
  ],
  cardKobo: '0',
  transferKobo: '0',
  declaredCashKobo: '10497500',
});

/**
 * WET-03, WET-06: a delivery into tank 2 (PMS, no nozzles) of (afterMm − beforeMm) × 10 L, with its cost a
 * litre; it ends 2 minutes after `minute`.
 */
async function costedDelivery(minute: number, beforeMm: number, afterMm: number, costKobo: string) {
  const before = await dip(tank2, 'delivery_before', beforeMm, minute);
  const after = await dip(tank2, 'delivery_after', afterMm, minute + 2);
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
      product_cost_per_unit_kobo: costKobo,
      discharge_started_at: at(minute + 0.5).toISOString(),
      discharge_ended_at: at(minute + 1.5).toISOString(),
      tanks: JSON.stringify([
        {
          tank_id: tank2,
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

async function averageAfter(deliveryId: string) {
  const day = new Date(testNow()).toISOString().slice(0, 10);
  const response = await owner.get(
    `/deliveries?stationId=${world.stationId}&from=2020-01-01&to=${day}`,
  );
  expect(response.status).toBe(200);
  const body = await read<DeliveryList>(response);
  return body.deliveries.find((delivery) => delivery.id === deliveryId)!.cost!
    .averageAfterMillikobo;
}

describe('the average cost after a reopened shift (BR-WET-06, SHF-17)', () => {
  // The CTO's case: 200 L received at ₦800; a shift closes with 120.5 L sold; 200 L received at ₦900.
  // (79.5 × 800 + 200 × 900) ÷ 279.5 = ₦871.556. Corrected to 110.5 L sold:
  // (89.5 × 800 + 200 × 900) ÷ 289.5 = ₦869.085, never ₦900.00.
  it('BR-WET-06 SHF-17 a correction moves the average as if the shift had sold the corrected litres', async () => {
    await costedDelivery(2, 1000, 1020, '80000');
    const shiftId = await closedShift();
    const second = await costedDelivery(40, 1020, 1040, '90000');
    expect(await averageAfter(second)).toBe('87155635');

    expect(
      (await owner.post(`/shifts/${shiftId}/reopen`, { reason: 'Meter A misread' })).status,
    ).toBe(204);
    expect((await owner.post(`/shifts/${shiftId}/corrections`, correction())).status).toBe(204);
    expect(await averageAfter(second)).toBe('86908463');
  });

  it('BR-WET-06 SHF-17 a correction recorded before or after the later delivery gives the same average', async () => {
    await costedDelivery(2, 1000, 1020, '80000');
    const shiftId = await closedShift();
    expect(
      (await owner.post(`/shifts/${shiftId}/reopen`, { reason: 'Meter A misread' })).status,
    ).toBe(204);
    expect((await owner.post(`/shifts/${shiftId}/corrections`, correction())).status).toBe(204);
    // The later delivery reaches the server after the correction.
    const second = await costedDelivery(40, 1020, 1040, '90000');
    expect(await averageAfter(second)).toBe('86908463');
  });
});

describe('the daily reconciliation of a tank (WET-07, WET-08)', () => {
  it('WET-07 WET-08 SHF-17 BR-WET-02 BR-WET-03 a reopened shift reverses its sales and reposts them, with a delivery and a transfer in between', async () => {
    await dip(tank1, 'opening', 2000, 0);
    await dip(tank2, 'opening', 1000, 0);
    const shiftId = await closedShift();
    await delivery(31);
    await transfer(75);

    // Before the closing dip the day is not final: "Dip missing".
    expect(await tankDay(tank1)).toMatchObject({
      openingMilli: '20000000',
      meterSalesMilli: '120500',
      closingMilli: null,
      final: false,
      missing: ['closing_dip'],
    });

    expect(
      (await owner.post(`/shifts/${shiftId}/reopen`, { reason: 'Meter A misread' })).status,
    ).toBe(204);
    // A reopened shift holds the day: "Waiting for 1 shift".
    expect(await tankDay(tank1)).toMatchObject({ waitingShifts: 1, final: false });
    const corrected = await owner.post(`/shifts/${shiftId}/corrections`, correction());
    expect(corrected.status).toBe(204);

    const closingId = await dip(tank1, 'closing', 2888, 100);
    await dip(tank2, 'closing', 1100, 100);
    // WET-01: a photo is kept of tank 1's closing dip, so the Tanks page offers it there.
    await rows(
      `INSERT INTO documents (id, tenant_id, station_id, doc_type, entity_type, entity_id, object_path,
         content_type, size_bytes, created_by)
       VALUES (gen_random_uuid(), $1, $2, 'dip_photo', 'dip', $3, 'documents/dip_photo/x.jpg',
         'image/jpeg', 8, $4)`,
      [world.tenantId, world.stationId, closingId, world.manager.userId],
    );

    // 20,000 + 10,000 received − 110.5 sold − 1,000 sent = 28,889.5 L; the dip says 28,880 L.
    expect(await tankDay(tank1)).toEqual({
      tankId: tank1,
      tankName: 'Tank 1',
      productId: pms,
      productName: expect.any(String),
      unit: 'litre',
      openingMilli: '20000000',
      receivedMilli: '10000000',
      transfersInMilli: '0',
      meterSalesMilli: '110500',
      pumpTestsMilli: '0',
      bulkSalesMilli: '0',
      transfersOutMilli: '1000000',
      expectedClosingMilli: '28889500',
      closingMilli: '28880000',
      openingPhotoDipId: null,
      closingPhotoDipId: closingId,
      varianceMilli: '-9500',
      // −9.5 ÷ 110.5 = −8.60%: more than PMS's 0.5% (assumption A2).
      varianceBp: '-860',
      toleranceBp: 50,
      status: 'loss',
      final: true,
      waitingShifts: 0,
      missing: [],
    });
    // Tank 2: 10,000 + 1,000 in = 11,000 L, as dipped. Nothing dispensed and nothing missing: within.
    expect(await tankDay(tank2)).toMatchObject({
      transfersInMilli: '1000000',
      expectedClosingMilli: '11000000',
      varianceMilli: '0',
      varianceBp: null,
      status: 'within',
      final: true,
    });

    // The ledger keeps every entry: version 1's sale, then its reversal and version 2's, posted together.
    expect(
      await rows(
        `SELECT entry_type, quantity_milli::text AS quantity, source_type, closing_version,
                reverses_id IS NOT NULL AS reverses
         FROM tank_ledger WHERE tenant_id = $1 AND tank_id = $2 AND entry_type IN ('sale', 'reversal')
         ORDER BY posted_at, closing_version, entry_type DESC`,
        [world.tenantId, tank1],
      ),
    ).toEqual([
      {
        entry_type: 'sale',
        quantity: '-120500',
        source_type: 'shift_closing',
        closing_version: 1,
        reverses: false,
      },
      {
        entry_type: 'reversal',
        quantity: '120500',
        source_type: 'shift_reopening',
        closing_version: 1,
        reverses: true,
      },
      {
        entry_type: 'sale',
        quantity: '-110500',
        source_type: 'shift_closing',
        closing_version: 2,
        reverses: false,
      },
    ]);
  });

  it('WET-08 shows pump tests beside the sales and takes them off only once', async () => {
    await dip(tank1, 'opening', 2000, 0);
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
      'pump_tests',
      {
        shift_id: shiftId,
        nozzle_id: nozzleA,
        dispensed_milli: '20000',
        returned_milli: '20000',
        witness_staff_number: world.attendant.staffNumber,
      },
      5,
    );
    await upload(
      'shift_closings',
      {
        shift_id: shiftId,
        nozzles: JSON.stringify([
          { nozzle_id: nozzleA, closing_meter: '1100.50' },
          { nozzle_id: nozzleB, closing_meter: '2000' },
        ]),
        // 100 L pumped, 20 L of it a test poured back: 80 L sold at ₦950.
        declared_cash_kobo: '7600000',
        expected_cash_kobo: '7600000',
      },
      30,
      attendant,
      world.attendant,
    );
    await dip(tank1, 'closing', 1992, 40);
    // 20,000 − 80 = 19,920 L, as dipped.
    expect(await tankDay(tank1)).toMatchObject({
      meterSalesMilli: '80000',
      pumpTestsMilli: '20000',
      expectedClosingMilli: '19920000',
      varianceMilli: '0',
      status: 'within',
    });
  });

  it('WET-07 a missing opening dip is shown as missing, never estimated', async () => {
    await dip(tank1, 'closing', 2000, 10);
    expect(await tankDay(tank1)).toMatchObject({
      openingMilli: null,
      expectedClosingMilli: null,
      varianceMilli: null,
      status: null,
      final: false,
      missing: ['opening_dip'],
    });
  });

  it('WET-07 ROLE-02 a stock-only storekeeper sees it; an attendant or another station does not', async () => {
    await dip(tank1, 'opening', 2000, 0);
    const day = new Date(at(0)).toISOString().slice(0, 10);
    const ask = (caller: ApiClient, stationId = world.stationId) =>
      caller.get(`/wet-stock/reconciliation?stationId=${stationId}&tradingDay=${day}`);
    await rows(`UPDATE role_assignments SET role = 'storekeeper' WHERE id = $1`, [
      world.manager.assignmentIds[0],
    ]);
    const storekeeper = await signIn(baseUrl, world.manager.email, world.tenantId);
    expect((await ask(storekeeper)).status).toBe(200);
    expect((await ask(storekeeper, world.otherStationId)).status).toBe(404);
    expect((await ask(await deviceClient(baseUrl, world, world.attendant))).status).toBe(403);
  });
});

describe('the 30-day trend (WET-12)', () => {
  it('WET-12 shows each tank’s loss or gain on each of 30 days, and nothing on days without dips', async () => {
    await dip(tank1, 'opening', 2000, 0);
    await closedShift();
    await dip(tank1, 'closing', 1987, 40);
    const day = await tradingDay();
    const response = await owner.get(`/wet-stock/trend?stationId=${world.stationId}&to=${day}`);
    expect(response.status).toBe(200);
    const trend = await read<WetStockTrend>(response);
    expect(trend).toMatchObject({ stationId: world.stationId, to: day });
    const tank = trend.tanks.find((each) => each.tankId === tank1)!;
    expect(tank).toMatchObject({ tankName: 'Tank 1', unit: 'litre', toleranceBp: 50 });
    expect(tank.days).toHaveLength(30);
    expect(tank.days[0]!.tradingDay).toBe(trend.from);
    // The same figures as the day's reconciliation: −9.5 L, −7.88%.
    expect(tank.days.at(-1)).toEqual({
      tradingDay: day,
      varianceMilli: '-9500',
      varianceBp: '-788',
      status: 'loss',
      final: true,
    });
    expect(tank.days.slice(0, 29).every((each) => each.status === null && !each.final)).toBe(true);
    expect(trend.tanks.find((each) => each.tankId === tank2)!.days.at(-1)!.status).toBeNull();
  });

  it('WET-12 ROLE-02 a stock-only storekeeper sees the trend of their station only', async () => {
    await dip(tank1, 'opening', 2000, 0);
    const day = await tradingDay();
    await rows(`UPDATE role_assignments SET role = 'storekeeper' WHERE id = $1`, [
      world.manager.assignmentIds[0],
    ]);
    const storekeeper = await signIn(baseUrl, world.manager.email, world.tenantId);
    const ask = (stationId: string, to = day) =>
      storekeeper.get(`/wet-stock/trend?stationId=${stationId}&to=${to}`);
    expect((await ask(world.stationId)).status).toBe(200);
    expect((await ask(world.otherStationId)).status).toBe(404);
    expect((await ask(world.stationId, '27-12-2026')).status).toBe(400);
  });
});

describe('the tanks on Home', () => {
  it('WET-07 WET-08 has every station’s tanks at once: the day as the Tanks page has it, and the day before', async () => {
    await dip(tank1, 'opening', 2000, 0);
    await closedShift();
    await dip(tank1, 'closing', 1987, 40);
    const day = await tradingDay();
    const ask = async (on: string, caller = owner) =>
      read<WetStockToday>(await caller.get(`/wet-stock/today?tradingDay=${on}`));
    const { tanks } = await ask(day);
    const mine = tanks.filter((each) => each.stationId === world.stationId);
    expect(mine.map((each) => each.tank.tankId)).toEqual(expect.arrayContaining([tank1, tank2]));
    const line = await tankDay(tank1);
    expect(mine.find((each) => each.tank.tankId === tank1)!.tank).toEqual(line);
    // The day after, today's result is yesterday's.
    const next = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
    const after = await ask(next);
    expect(after.tanks.find((each) => each.tank.tankId === tank1)!.yesterday).toEqual({
      tradingDay: day,
      varianceMilli: '-9500',
      varianceBp: '-788',
      status: 'loss',
      final: true,
    });
    // ROLE-02: a storekeeper of one station has that station's only.
    await rows(`UPDATE role_assignments SET role = 'storekeeper' WHERE id = $1`, [
      world.manager.assignmentIds[0],
    ]);
    const storekeeper = await signIn(baseUrl, world.manager.email, world.tenantId);
    const theirs = (await ask(day, storekeeper)).tanks;
    expect(new Set(theirs.map((each) => each.stationId))).toEqual(new Set([world.stationId]));
    const other = `/wet-stock/today?tradingDay=${day}&stationId=${world.otherStationId}`;
    expect((await storekeeper.get(other)).status).toBe(404);
    const attendant = await deviceClient(baseUrl, world, world.attendant);
    expect((await attendant.get(`/wet-stock/today?tradingDay=${day}`)).status).toBe(403);
  });
});

describe('the wet stock on the dashboard (RPT-01)', () => {
  it('RPT-01 Home has each station’s loss or gain as the Tanks page has it, and the company’s is their sum', async () => {
    await dip(tank1, 'opening', 2000, 0);
    await closedShift();
    await dip(tank1, 'closing', 1987, 40);
    await dip(tank2, 'opening', 1000, 41);
    await dip(tank2, 'closing', 1001, 42);
    const day = await tradingDay();
    const home = async () =>
      read<Overview>(await owner.get(`/overview?tradingDay=${day}`)).then((overview) => ({
        company: overview.figures.wetStock,
        station: (id: string) =>
          overview.stations.find((each) => each.stationId === id)!.figures.wetStock,
      }));
    // −9.5 L in tank 1 and +10 L in tank 2.
    const tanks = [await tankDay(tank1), await tankDay(tank2)];
    expect(tanks.map((tank) => tank.varianceMilli)).toEqual(['-9500', '10000']);
    const one = await home();
    expect(one.station(world.stationId)).toEqual({
      varianceMilli: '500',
      missing: 0,
      otherUnits: [],
    });
    // No dips at the other station: not known, never 0.
    expect(one.station(world.otherStationId).varianceMilli).toBeNull();

    const other = await made(`/stations/${world.otherStationId}/tanks`, {
      name: 'Tank 9',
      productId: pms,
      capacityMilli: '33000000',
    });
    await rows(
      `INSERT INTO dips (id, tenant_id, station_id, tank_id, purpose, dip_mm, volume_milli, dipped_at,
         trading_day, created_by)
       VALUES (gen_random_uuid(), $1, $2, $3, 'opening', 1000, 10000000, $4, $6, $7),
              (gen_random_uuid(), $1, $2, $3, 'closing', 998, 9980000, $5, $6, $7)`,
      [world.tenantId, world.otherStationId, other, at(0), at(40), day, world.owner.userId],
    );
    const both = await home();
    expect(both.station(world.otherStationId).varianceMilli).toBe('-20000');
    expect(both.company).toEqual({ varianceMilli: '-19500', missing: 0, otherUnits: [] });
  });
});

describe('the wet-stock report (RPT-04)', () => {
  const report = (caller: ApiClient, stationId: string, from: string, to: string) =>
    caller.get(`/reports/wet-stock?stationId=${stationId}&from=${from}&to=${to}`);

  it('RPT-04 WET-08 has each tank’s day as the Tanks page has it, and the period’s loss with its chart', async () => {
    await dip(tank1, 'opening', 2000, 0);
    await closedShift();
    await dip(tank1, 'closing', 1987, 40);
    const day = await tradingDay();
    const before = new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
    const shown = await read<ReportDocument>(await report(owner, world.stationId, before, day));
    const [period, byDay] = shown.sections!;
    expect(byDay!.rows).toHaveLength(1);
    const line = await tankDay(tank1);
    expect(byDay!.rows.find((row) => row.day === day)).toMatchObject({
      opening: line.openingMilli,
      sold: '120500',
      expected: line.expectedClosingMilli,
      closing: line.closingMilli,
      variance: '-9500',
      share: '-788',
      result: 'Loss beyond limit',
    });
    expect(shown.notes).toContain('Days on which a tank had no dip and no movement are left out.');
    expect(period!.rows[0]).toMatchObject({
      tank: 'Tank 1, PMS (petrol)',
      counted: '1',
      beyond: '1',
      loss: '-9500',
      gain: '0',
      net: '-9500',
      share: '-788',
    });
    // Without both dips nothing is known, which is not 0.
    expect(period!.rows[1]).toMatchObject({ counted: '0', net: null });
    expect(shown.trends!.find((tank) => tank.tankId === tank1)!.days.at(-1)).toMatchObject({
      tradingDay: day,
      varianceMilli: '-9500',
      final: true,
    });
  });

  it('RPT-04 keeps a tank archived since in the days it was used', async () => {
    await dip(tank1, 'opening', 2000, 0);
    await rows(`UPDATE tanks SET archived_at = now() WHERE tenant_id = $1`);
    const day = await tradingDay();
    const shown = await read<ReportDocument>(await report(owner, world.stationId, day, day));
    expect(shown.sections![1]!.rows.map((row) => row.tank)).toEqual(['Tank 1, PMS (petrol)']);
    expect(shown.trends).toBeUndefined();
  });

  it('RPT-04 ROLE-02 a storekeeper opens it for their own station only', async () => {
    await dip(tank1, 'opening', 2000, 0);
    const day = await tradingDay();
    await rows(`UPDATE role_assignments SET role = 'storekeeper' WHERE id = $1`, [
      world.manager.assignmentIds[0],
    ]);
    const storekeeper = await signIn(baseUrl, world.manager.email, world.tenantId);
    expect((await report(storekeeper, world.stationId, day, day)).status).toBe(200);
    expect((await report(storekeeper, world.otherStationId, day, day)).status).toBe(403);
    const list = await read<ReportListItem[]>(await storekeeper.get('/reports'));
    expect(list.map(({ key }) => key)).toContain('wet-stock');
    expect(list.every(({ kind }) => kind === 'stock')).toBe(true);
  });
});

describe('tolerances (WET-09)', () => {
  const list = async () => read<ToleranceList>(await owner.get('/wet-stock/tolerances'));

  it('WET-09 BR-WET-03 a product tolerance is set per business and a tank may override it', async () => {
    expect((await list()).products.find((product) => product.productId === pms)).toMatchObject({
      toleranceBp: 50,
      source: 'default',
    });
    await dip(tank1, 'opening', 2000, 0);
    await closedShift();
    // 20,000 − 120.5 = 19,879.5 L; the dip says 19,870 L: −9.5 ÷ 120.5 = −7.88%.
    await dip(tank1, 'closing', 1987, 40);
    expect(await tankDay(tank1)).toMatchObject({ varianceBp: '-788', status: 'loss' });

    expect(
      (await owner.post('/wet-stock/tolerances', { productId: pms, toleranceBp: 900 })).status,
    ).toBe(204);
    expect(await tankDay(tank1)).toMatchObject({ toleranceBp: 900, status: 'within' });
    // The tank's own wins over the product's.
    expect(
      (
        await owner.post('/wet-stock/tolerances', {
          productId: pms,
          tankId: tank1,
          toleranceBp: 700,
        })
      ).status,
    ).toBe(204);
    expect(await tankDay(tank1)).toMatchObject({ toleranceBp: 700, status: 'loss' });
    expect(await tankDay(tank2)).toMatchObject({ toleranceBp: 900 });

    const tolerances = await list();
    expect(tolerances.products.find((product) => product.productId === pms)).toMatchObject({
      toleranceBp: 900,
      source: 'set',
    });
    expect(tolerances.products.find((product) => product.productId === ago)).toMatchObject({
      toleranceBp: 30,
      source: 'default',
    });
    expect(tolerances.tanks).toEqual([
      {
        tankId: tank1,
        tankName: 'Tank 1',
        stationId: world.stationId,
        stationName: expect.any(String),
        productId: pms,
        toleranceBp: 700,
      },
    ]);
    expect(
      await rows(
        `SELECT entity_type, before->>'toleranceBp' AS was, after->>'toleranceBp' AS now, user_id AS by
         FROM audit_log WHERE tenant_id = $1 AND action = 'wetstock.tolerance.set' ORDER BY now`,
      ),
    ).toEqual([
      { entity_type: 'tank', was: '900', now: '700', by: world.owner.userId },
      { entity_type: 'product', was: '50', now: '900', by: world.owner.userId },
    ]);
  });

  it('WET-09 ROLE-02 only company settings may set one, for a fuel, on a tank of that fuel', async () => {
    const managerWeb = await signIn(baseUrl, world.manager.email, world.tenantId);
    expect(
      (await managerWeb.post('/wet-stock/tolerances', { productId: pms, toleranceBp: 900 })).status,
    ).toBe(403);
    expect((await managerWeb.get('/wet-stock/tolerances')).status).toBe(403);
    const refused = await owner.post('/wet-stock/tolerances', {
      productId: ago,
      tankId: tank1,
      toleranceBp: 40,
    });
    expect(refused.status).toBe(400);
    expect((await read<{ code: string }>(refused)).code).toBe('OTHER_FUEL');
    for (const toleranceBp of [0, 10_001, 1.5])
      expect(
        (await owner.post('/wet-stock/tolerances', { productId: pms, toleranceBp })).status,
      ).toBe(400);
    expect(
      (await rows(`SELECT count(*)::int AS n FROM wetstock_tolerances WHERE tenant_id = $1`))[0],
    ).toEqual({ n: 0 });
  });
});
