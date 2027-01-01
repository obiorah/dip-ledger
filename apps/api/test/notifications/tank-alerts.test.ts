// NOT-03 (P1.4), WET-02, WET-04, WET-07, WET-10, BR-WET-07: what the tanks and devices raise, worked out by
// the worker's `tanks` job from what is recorded, and who hears of it.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { NotificationInbox } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import {
  dayBefore,
  DEFAULT_TRADING_DAY_START,
  tradingDayBounds,
  tradingDayOf,
  uuidv7,
} from '@dip-ledger/domain';
import { DeliveryService } from '../../src/notifications/delivery.service.js';
import { JobQueue } from '../../src/notifications/job-queue.js';
import { JobsModule } from '../../src/worker.module.js';
import { testNow } from '../support/clock.js';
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
let worker: TestingModule;
let delivery: DeliveryService;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let managerWeb: ApiClient;
let attendant: ApiClient;
let manager: ApiClient;
let tankId: string;
let nozzleA: string;
let pms: string;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A trading day `back` days before the test clock's, and its bounds. */
function dayAgo(back: number) {
  let day = tradingDayOf(new Date(testNow()), DEFAULT_TRADING_DAY_START);
  for (let i = 0; i < back; i++) day = dayBefore(day);
  return { day, ...tradingDayBounds(day, DEFAULT_TRADING_DAY_START) };
}
const after = (from: Date, ms: number) => new Date(from.getTime() + ms);

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
  // What apps/worker runs.
  worker = await Test.createTestingModule({ imports: [JobsModule] }).compile();
  await worker.init();
  delivery = worker.get(DeliveryService);
});
afterAll(async () => {
  await worker?.close();
  await app?.close();
});

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  managerWeb = await signIn(baseUrl, world.manager.email, world.tenantId);
  attendant = await deviceClient(baseUrl, world, world.attendant);
  manager = await deviceClient(baseUrl, world, world.manager);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  pms = products.find((product) => product.presetKey === 'PMS')!.id;
  // WET-10: the low-level alert at 5,000 L.
  tankId = await made(`/stations/${world.stationId}/tanks`, {
    name: 'Tank 1',
    productId: pms,
    capacityMilli: '33000000',
    lowLevel: { milli: '5000000' },
  });
  // 1,000 mm is 9,000 L, and every millimetre below it 9 L.
  const chart = await owner.request('PUT', `/tanks/${tankId}/calibration`, {
    rows: [
      { dipMm: 0, volumeMilli: '0' },
      { dipMm: 1000, volumeMilli: '9000000' },
      { dipMm: 3000, volumeMilli: '33000000' },
    ],
  });
  expect(chart.status).toBe(204);
  await made(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [{ name: 'A', tankId, startingMeter: '1000' }],
  });
  const station = await read<{ pumps: { nozzles: { id: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzleA = station.pumps[0]!.nozzles[0]!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 100000, $3, $4) RETURNING id`,
    [world.tenantId, pms, new Date(testNow() - 30 * 24 * HOUR), world.owner.userId],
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

/** Uploads one record as if `person` made it on the station's device at `at`. */
async function put(
  table: string,
  at: Date,
  data: object,
  person: Person = world.manager,
  from = manager,
) {
  const id = uuidv7(at.getTime(), randomBytes(10));
  const response = await from.post('/sync/upload', {
    entries: [
      {
        opId: randomBytes(8).toString('hex'),
        op: 'PUT',
        table,
        id,
        data,
        createdAt: at.toISOString(),
        createdBy: person.userId,
      },
    ],
  });
  const body = await read<{ results: { status: string; code?: string; reason?: string }[] }>(
    response,
  );
  expect(body.results[0], `${table} at ${at.toISOString()}`).toMatchObject({ status: 'applied' });
  return id;
}
const dip = (purpose: string, dipMm: number, at: Date) =>
  put('dips', at, { tank_id: tankId, purpose, dip_mm: dipMm });

async function openShift(at: Date) {
  return put(
    'shifts',
    at,
    {
      attendant_id: world.attendant.userId,
      mode: 'per_transaction',
      nozzles: JSON.stringify([
        { nozzle_id: nozzleA, opening_meter: '1000', previous_meter: '1000' },
      ]),
    },
    world.attendant,
    attendant,
  );
}

/** The worker's `tanks` job, run at `now`. */
const run = (now = new Date(testNow())) => delivery.tanks(world.tenantId, now);

/** Who was told of `type`, by name. */
async function told(type: string) {
  const found = await rows<{ user_id: string }>(
    'SELECT user_id FROM notifications WHERE tenant_id = $1 AND type = $2',
    [world.tenantId, type],
  );
  const names = new Map([
    [world.owner.userId, 'owner'],
    [world.manager.userId, 'manager'],
    [world.attendant.userId, 'attendant'],
  ]);
  return found.map((row) => names.get(row.user_id)!).sort();
}
const itemOf = async (client: ApiClient, type: string) =>
  (await read<NotificationInbox>(await client.get('/notifications'))).items.find(
    (item) => item.type === type,
  );

describe('NOT-03 tank alerts', () => {
  it('WET-10 NOT-03 a tank below its low level by its latest dip tells the managers and owner once for that dip', async () => {
    const { from } = dayAgo(2);
    await dip('check', 500, after(from, 2 * HOUR)); // 4,500 L
    await run();
    expect(await told('tank_low_level')).toEqual(['manager', 'owner']);
    await run();
    expect(await told('tank_low_level')).toEqual(['manager', 'owner']);
    const item = await itemOf(managerWeb, 'tank_low_level');
    expect(item).toMatchObject({ title: 'Tank below low level' });
    expect(item!.detail).toContain('Tank 1 holds about 4,500.0 L');

    // Filled up, then low again: a new dip that is low tells again.
    await dip('check', 1000, after(from, 3 * HOUR));
    await run();
    expect(await told('tank_low_level')).toEqual(['manager', 'owner']);
    await dip('check', 400, after(from, 4 * HOUR));
    await run();
    expect(await told('tank_low_level')).toEqual(['manager', 'manager', 'owner', 'owner']);
  });

  /** Closes the shift with nozzle A's meter at `closingMeter`; the cash is what it sold at ₦1,000. */
  async function closeShift(shiftId: string, at: Date, closingMeter: number) {
    const cashKobo = ((BigInt(closingMeter) - 1000n) * 100_000n).toString();
    await put(
      'shift_closings',
      at,
      {
        shift_id: shiftId,
        nozzles: JSON.stringify([{ nozzle_id: nozzleA, closing_meter: String(closingMeter) }]),
        declared_cash_kobo: cashKobo,
        expected_cash_kobo: cashKobo,
      },
      world.attendant,
      attendant,
    );
  }

  // Changed (CTO, 28 Dec 2026): this test took a check dip during an open shift; the book stock now starts
  // from the day's opening or closing dip, so it takes an opening dip before the shift.
  it('BR-WET-07 NOT-03 sales after the opening dip that take the book stock below zero tell, as negative stock', async () => {
    const { from } = dayAgo(2);
    await dip('opening', 100, after(from, HOUR / 2)); // 900 L
    const shiftId = await openShift(after(from, HOUR));
    // 1,000 L sold by the meters.
    await closeShift(shiftId, after(from, 3 * HOUR), 2000);
    await run();
    expect(await told('tank_negative_stock')).toEqual(['manager', 'owner']);
    expect(await told('tank_low_level')).toEqual([]);
    expect((await itemOf(owner, 'tank_negative_stock'))!.detail).toContain('-100.0 L');
  });

  it('BR-WET-07 WET-10 a closing dip taken before its shift closes raises nothing', async () => {
    // The CTO's case: opening 21,000 L, 12,000 L sold, closing dip 9,000 L at 18:00, closed at 18:10.
    const { from } = dayAgo(2);
    await dip('opening', 2000, after(from, HOUR / 2)); // 21,000 L
    const shiftId = await openShift(after(from, HOUR));
    await dip('closing', 1000, after(from, 12 * HOUR)); // 9,000 L
    await closeShift(shiftId, after(from, 12 * HOUR + 10 * MINUTE), 13000);
    await run();
    expect(await told('tank_negative_stock')).toEqual([]);
    expect(await told('tank_low_level')).toEqual([]);
  });

  it('WET-10 BR-WET-07 an opening dip, then a delivery and a closed shift: the book stock counts both', async () => {
    const { from } = dayAgo(2);
    const opening = await dip('opening', 1000, after(from, HOUR / 2)); // 9,000 L
    const shiftId = await openShift(after(from, HOUR));
    const before = await dip('delivery_before', 1000, after(from, 2 * HOUR)); // 9,000 L
    const afterDip = await dip('delivery_after', 2000, after(from, 3 * HOUR)); // 21,000 L
    await put('deliveries', after(from, 3 * HOUR + MINUTE), {
      product_id: pms,
      depot: 'Apapa',
      supplier: 'Lagos Fuels',
      waybill_no: 'WB-7',
      truck_no: 'LAG-7',
      driver_name: 'Sani',
      waybill_milli: '12000000',
      discharge_started_at: after(from, 2 * HOUR + MINUTE).toISOString(),
      discharge_ended_at: after(from, 3 * HOUR - MINUTE).toISOString(),
      tanks: JSON.stringify([
        {
          tank_id: tankId,
          before_dip_id: before,
          after_dip_id: afterDip,
          nothing_sold: true,
          meters: [],
        },
      ]),
    });
    // 16,500 L sold: 9,000 + 12,000 − 16,500 = 4,500 L, below the 5,000 L low level.
    await closeShift(shiftId, after(from, 5 * HOUR), 17500);
    await run();
    expect(await told('tank_low_level')).toEqual(['manager', 'owner']);
    expect(await told('tank_negative_stock')).toEqual([]);
    expect((await itemOf(managerWeb, 'tank_low_level'))!.detail).toContain(
      'Tank 1 holds about 4,500.0 L',
    );
    const [event] = await rows<{ dedupe_key: string }>(
      'SELECT DISTINCT dedupe_key FROM notifications WHERE tenant_id = $1 AND type = $2',
      [world.tenantId, 'tank_low_level'],
    );
    expect(event!.dedupe_key).toBe(`tank_low_level:${tankId}:${opening}`);
  });

  it('WET-10 a check dip below the low level tells by its own litres, once', async () => {
    const { from } = dayAgo(2);
    await dip('opening', 2000, after(from, HOUR / 2)); // 21,000 L by the books
    await dip('check', 400, after(from, 2 * HOUR)); // 3,600 L
    await run();
    await run();
    expect(await told('tank_low_level')).toEqual(['manager', 'owner']);
    expect((await itemOf(managerWeb, 'tank_low_level'))!.detail).toContain(
      'Tank 1 holds about 3,600.0 L',
    );
  });

  it('WET-07 WET-09 NOT-03 a final day beyond its tolerance tells once', async () => {
    const { day, from, to } = dayAgo(2);
    await dip('opening', 1000, after(from, 10 * MINUTE)); // 9,000 L
    await dip('closing', 990, after(to, -10 * MINUTE)); // 8,910 L, nothing sold: a loss of 90 L
    await run();
    await run();
    expect(await told('wetstock_variance')).toEqual(['manager', 'owner']);
    const item = await itemOf(owner, 'wetstock_variance');
    expect(item).toMatchObject({ title: 'Tank variance beyond tolerance' });
    expect(item!.detail).toContain(`Tank 1 on ${day}: loss of 90.0 L`);
  });

  it('WET-07 NOT-03 a day within its tolerance, or not final yet, tells nobody', async () => {
    const { from, to } = dayAgo(2);
    await dip('opening', 1000, after(from, 10 * MINUTE));
    await run();
    expect(await told('wetstock_variance')).toEqual([]);
    await dip('closing', 1000, after(to, -10 * MINUTE));
    await run();
    expect(await told('wetstock_variance')).toEqual([]);
  });

  it('WET-04 NOT-03 a short delivery’s claim tells the managers and those who settle claims, once', async () => {
    const { from } = dayAgo(2);
    const start = after(from, 2 * HOUR);
    const before = await dip('delivery_before', 1000, start); // 9,000 L
    const afterDip = await dip('delivery_after', 3000, after(start, 40 * MINUTE)); // 33,000 L
    // 24,000 L received of 24,100 L on the waybill: 100 L short, above 0.3%.
    const deliveryId = await put('deliveries', after(start, 41 * MINUTE), {
      product_id: pms,
      depot: 'Apapa',
      supplier: 'Lagos Fuels',
      waybill_no: 'WB-2001',
      truck_no: 'LAG-123-XY',
      driver_name: 'Sani',
      waybill_milli: '24100000',
      discharge_started_at: after(start, MINUTE).toISOString(),
      discharge_ended_at: after(start, 39 * MINUTE).toISOString(),
      tanks: JSON.stringify([
        {
          tank_id: tankId,
          before_dip_id: before,
          after_dip_id: afterDip,
          nothing_sold: true,
          meters: [],
        },
      ]),
      claim_note: 'Seal 2 was broken',
    });
    await run();
    await run();
    expect(await told('delivery_short')).toEqual(['manager', 'owner']);
    const [row] = await rows<{ entity_type: string; entity_id: string }>(
      `SELECT DISTINCT entity_type, entity_id FROM notifications
        WHERE tenant_id = $1 AND type = 'delivery_short'`,
    );
    expect(row).toEqual({ entity_type: 'delivery', entity_id: deliveryId });
    expect((await itemOf(managerWeb, 'delivery_short'))!.detail).toBe(
      'Waybill WB-2001: 100.0 L short.',
    );
    // The delivery is in its after dip: book stock is 33,000 L, not that plus 24,000 L.
    expect(await told('tank_low_level')).toEqual([]);
  });

  it('WET-02 NOT-03 a missing opening or closing dip reminds the station’s manager, once each', async () => {
    const { day, from, to } = dayAgo(4);
    await run(after(from, 29 * MINUTE));
    expect(await told('dip_missing')).toEqual([]);
    await run(after(from, 30 * MINUTE));
    expect(await told('dip_missing')).toEqual(['manager']);
    const opening = await itemOf(managerWeb, 'dip_missing');
    expect(opening).toMatchObject({ title: 'Opening dip missing', tradingDay: day });

    await dip('opening', 1000, after(from, 35 * MINUTE));
    await run(after(from, 2 * HOUR));
    expect(await told('dip_missing')).toEqual(['manager']);
    await run(after(to, -30 * MINUTE));
    await run(after(to, -29 * MINUTE));
    expect(await told('dip_missing')).toEqual(['manager', 'manager']);

    // A closing dip in time: no reminder for it.
    const { from: nextFrom, to: nextTo } = dayAgo(3);
    await dip('opening', 1000, after(nextFrom, 10 * MINUTE));
    await dip('closing', 1000, after(nextTo, -40 * MINUTE));
    await run(after(nextTo, -30 * MINUTE));
    expect(await told('dip_missing')).toEqual(['manager', 'manager']);
  });

  it('NOT-03 a device silent for more than 6 hours while its station has a shift open tells the manager once', async () => {
    const now = new Date(testNow());
    const silence = async (ms: number) =>
      rows('UPDATE devices SET last_synced_at = $2 WHERE id = $1 RETURNING id', [
        world.device.id,
        new Date(now.getTime() - ms),
      ]);
    // No shift open: the station is not trading.
    await silence(7 * HOUR);
    await run(now);
    expect(await told('device_not_synced')).toEqual([]);

    await openShift(new Date(now.getTime() - 2 * HOUR));
    await silence(5 * HOUR);
    const jobs = worker.get(JobQueue);
    jobs.captured.length = 0;
    await run(now);
    expect(await told('device_not_synced')).toEqual([]);
    // It comes back a moment after the 6 hours are over, or sooner for a dip reminder.
    const again = jobs.captured.find(({ name }) => name === 'tanks');
    expect(again).toMatchObject({ name: 'tanks', tenantId: world.tenantId });
    expect(again!.delayMs).toBeGreaterThan(0);
    expect(again!.delayMs).toBeLessThanOrEqual(HOUR + 1000);

    await silence(6 * HOUR + MINUTE);
    await run(now);
    await run(now);
    expect(await told('device_not_synced')).toEqual(['manager']);
    expect(await itemOf(managerWeb, 'device_not_synced')).toMatchObject({
      title: 'Device not synced',
    });
  });

  it('NOT-03 a device asking for its sync token has the worker look at the tanks', async () => {
    const { captured } = app.get(JobQueue);
    captured.length = 0;
    expect((await attendant.post('/sync/token')).status).toBeLessThan(300);
    expect(captured).toContainEqual(
      expect.objectContaining({ name: 'tanks', tenantId: world.tenantId }),
    );
  });

  it('WET-10 a dip from a device has the worker look at the tanks', async () => {
    const { captured } = app.get(JobQueue);
    captured.length = 0;
    await dip('check', 500, new Date(testNow() - MINUTE));
    expect(captured).toContainEqual(
      expect.objectContaining({ name: 'tanks', tenantId: world.tenantId }),
    );
  });

  it('NOT-03 the job looks only at its own business, and one no longer there is no error', async () => {
    const { from } = dayAgo(2);
    await dip('check', 500, after(from, 2 * HOUR));
    await delivery.tanks(randomUUID(), new Date(testNow()));
    expect(await told('tank_low_level')).toEqual([]);
  });
});
