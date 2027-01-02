// SET-01, SET-03 to SET-06, SET-14, SET-S4: stations, tanks, pumps and nozzles through the API.
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { uuidv7 } from '@dip-ledger/domain';
import {
  bootApp,
  createWorld,
  deviceClient,
  deviceSignIn,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await signIn(baseUrl, world.manager.email, world.tenantId);
});

interface Refusal {
  code: string;
  message: string;
}
const read = async <T = Refusal>(response: Response) => (await response.json()) as T;

async function made(response: Response): Promise<string> {
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return (await read<{ id: string }>(response)).id;
}

async function fuel(key = 'PMS'): Promise<string> {
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  return products.find((product) => product.presetKey === key)!.id;
}

async function addTank(name = 'Tank 1', more: object = {}) {
  return made(
    await owner.post(`/stations/${world.stationId}/tanks`, {
      name,
      productId: await fuel(),
      capacityMilli: '33000000',
      ...more,
    }),
  );
}

interface Setup {
  station: Record<string, unknown>;
  mayEdit: boolean;
  maySetPumpService: boolean;
  tanks: Record<string, unknown>[];
  pumps: {
    id: string;
    name: string;
    archived: boolean;
    outOfServiceAt: string | null;
    outOfServiceReason: string | null;
    nozzles: { id: string; name: string; tankId: string; meterReading: string }[];
  }[];
}
const setup = async () => read<Setup>(await owner.get(`/stations/${world.stationId}`));

async function addPump(tankId: string, name = 'Pump 1') {
  await made(
    await owner.post(`/stations/${world.stationId}/pumps`, {
      name,
      nozzles: [{ name: 'A', tankId, startingMeter: '1000.50' }],
    }),
  );
  return (await setup()).pumps.find((pump) => pump.name === name)!;
}

async function audit(action: string) {
  return withClient(adminUrl, async (admin) => {
    const result = await admin.query<{
      before: unknown;
      after: Record<string, unknown>;
      reason: string | null;
      user_id: string;
      device_id: string | null;
    }>('SELECT * FROM audit_log WHERE tenant_id = $1 AND action = $2', [world.tenantId, action]);
    return result.rows;
  });
}

const newStation = {
  name: 'Ajah',
  code: 'aj1',
  address: 'Km 22, Lekki-Epe Expressway',
  state: 'Lagos',
  lga: 'Eti-Osa',
};

it('SET-01 creates a station with its details, and the code is unique in the business', async () => {
  const id = await made(
    await owner.post('/stations', {
      ...newStation,
      gps: { latitude: '6.4698', longitude: '3.5852' },
      nmdpraLicenceNo: 'NMDPRA/123',
    }),
  );
  const { station } = await read<Setup>(await owner.get(`/stations/${id}`));
  expect(station).toMatchObject({
    name: 'Ajah',
    code: 'AJ1',
    state: 'Lagos',
    lga: 'Eti-Osa',
    nmdpraLicenceNo: 'NMDPRA/123',
    archived: false,
  });
  expect((await audit('station.create'))[0]!.after).toMatchObject({ code: 'AJ1' });

  const same = await owner.post('/stations', newStation);
  expect(same.status).toBe(409);
  expect((await read(same)).message).toBe('Another station already has this code.');

  // Another business may use the same code.
  const other = await createWorld(adminUrl);
  const otherOwner = await signIn(baseUrl, other.owner.email, other.tenantId);
  expect((await otherOwner.post('/stations', newStation)).status).toBe(201);
});

it('SET-01 the required details and half a GPS position are refused', async () => {
  for (const missing of ['name', 'code', 'address', 'state', 'lga'])
    expect((await owner.post('/stations', { ...newStation, [missing]: '' })).status).toBe(400);
  expect((await owner.post('/stations', { ...newStation, gps: { latitude: '6.4' } })).status).toBe(
    400,
  );
});

it('SET-01 a station manager sees their station and changes nothing', async () => {
  const list = await read<{ stations: { id: string }[]; mayEdit: boolean }>(
    await manager.get('/stations/details'),
  );
  expect(list).toMatchObject({ mayEdit: false, stations: [{ id: world.stationId }] });
  expect((await manager.get(`/stations/${world.stationId}`)).status).toBe(200);
  expect((await manager.get(`/stations/${world.otherStationId}`)).status).toBe(404);
  expect((await manager.post('/stations', newStation)).status).toBe(403);
  expect((await manager.patch(`/stations/${world.stationId}`, { name: 'X' })).status).toBe(403);
  const tank = await addTank();
  expect((await manager.patch(`/tanks/${tank}`, { name: 'X' })).status).toBe(403);
});

it('BR-SHF-11 Q4 a new station rings up every sale, and only the owner changes the mode, with who, when, old and new in the audit log', async () => {
  const id = await made(await owner.post('/stations', newStation));
  const { station } = await read<Setup>(await owner.get(`/stations/${id}`));
  expect(station).toMatchObject({ recordingMode: 'per_transaction' });

  // The station manager can't change it, whatever the screen shows.
  expect(
    (await manager.patch(`/stations/${world.stationId}`, { recordingMode: 'totals' })).status,
  ).toBe(403);
  expect((await setup()).station).toMatchObject({ recordingMode: 'per_transaction' });
  expect(await audit('station.update')).toEqual([]);

  const asked = new Date();
  expect((await owner.patch(`/stations/${world.stationId}`, { recordingMode: 'totals' })).ok).toBe(
    true,
  );
  expect((await setup()).station).toMatchObject({ recordingMode: 'totals' });
  const entries = await withClient(adminUrl, async (admin) =>
    admin.query<{ user_id: string; server_at: Date; before: unknown; after: unknown }>(
      `SELECT user_id, server_at, before, after FROM audit_log
        WHERE tenant_id = $1 AND action = 'station.update' AND entity_id = $2`,
      [world.tenantId, world.stationId],
    ),
  );
  expect(entries.rows).toHaveLength(1);
  const [entry] = entries.rows;
  expect(entry).toMatchObject({
    user_id: world.owner.userId,
    before: { recordingMode: 'per_transaction' },
    after: { recordingMode: 'totals' },
  });
  expect(entry!.server_at.getTime()).toBeGreaterThanOrEqual(asked.getTime() - 5_000);
});

it('SET-03 a tank keeps its capacity, alert, dead stock and calibration chart', async () => {
  const id = await addTank('Tank 1', { lowLevel: { percent: 15 }, deadStockMilli: '500000' });
  const chart = [
    { dipMm: 0, volumeMilli: '0' },
    { dipMm: 100, volumeMilli: '850000' },
    { dipMm: 200, volumeMilli: '2100500' },
  ];
  expect((await owner.request('PUT', `/tanks/${id}/calibration`, { rows: chart })).status).toBe(
    204,
  );
  expect((await setup()).tanks).toMatchObject([
    {
      id,
      productName: 'PMS (petrol)',
      unit: 'litre',
      capacityMilli: '33000000',
      lowLevelPercent: 15,
      deadStockMilli: '500000',
      calibration: chart,
    },
  ]);
  expect(await audit('tank.calibration')).toHaveLength(1);
});

it('SET-03 refuses a chart that does not rise in both columns, or has one row', async () => {
  const id = await addTank();
  for (const rows of [
    [{ dipMm: 0, volumeMilli: '0' }],
    [
      { dipMm: 100, volumeMilli: '850000' },
      { dipMm: 100, volumeMilli: '900000' },
    ],
    [
      { dipMm: 100, volumeMilli: '850000' },
      { dipMm: 200, volumeMilli: '850000' },
    ],
  ]) {
    const response = await owner.request('PUT', `/tanks/${id}/calibration`, { rows });
    expect(response.status).toBe(400);
    expect((await read<{ problems: unknown[] }>(response)).problems).not.toHaveLength(0);
  }
  expect((await setup()).tanks[0]!.calibration).toEqual([]);
});

it('SET-03 refuses dead stock or an alert above the capacity', async () => {
  const tank = { name: 'T', productId: await fuel(), capacityMilli: '1000000' };
  for (const bad of [{ deadStockMilli: '1000000' }, { lowLevel: { milli: '1000001' } }])
    expect(
      (await owner.post(`/stations/${world.stationId}/tanks`, { ...tank, ...bad })).status,
    ).toBe(400);
});

it('SET-04 a pump has at least one nozzle, each on one tank of its own station', async () => {
  const tankId = await addTank();
  expect(
    (await owner.post(`/stations/${world.stationId}/pumps`, { name: 'P', nozzles: [] })).status,
  ).toBe(400);
  // A tank at another station.
  expect(
    (
      await owner.post(`/stations/${world.otherStationId}/pumps`, {
        name: 'P',
        nozzles: [{ name: 'A', tankId, startingMeter: '0' }],
      })
    ).status,
  ).toBe(404);

  const pump = await addPump(tankId);
  expect(pump.nozzles).toMatchObject([{ name: 'A', tankId, meterReading: '1000.50' }]);

  const second = await addTank('Tank 2');
  expect((await owner.patch(`/nozzles/${pump.nozzles[0]!.id}`, { tankId: second })).status).toBe(
    204,
  );
  const last = await owner.patch(`/nozzles/${pump.nozzles[0]!.id}`, { archived: true });
  expect((await read(last)).code).toBe('LAST_NOZZLE');
});

it('SET-05 the meter changes only by a reset, with a reason, and both are kept', async () => {
  const pump = await addPump(await addTank());
  const nozzle = pump.nozzles[0]!.id;
  // The starting meter is not a field of an update.
  expect((await owner.patch(`/nozzles/${nozzle}`, { startingMeter: '5' })).status).toBe(400);
  const reset = { oldFinal: '1250.75', newStart: '0', reason: 'Meter replaced' };
  expect(
    (await owner.post(`/nozzles/${nozzle}/meter-resets`, { ...reset, reason: ' ' })).status,
  ).toBe(400);
  const low = await owner.post(`/nozzles/${nozzle}/meter-resets`, { ...reset, oldFinal: '1000' });
  expect(low.status).toBe(400);
  expect((await read(low)).message).toContain('1000.50');

  await made(await owner.post(`/nozzles/${nozzle}/meter-resets`, reset));
  expect((await setup()).pumps[0]!.nozzles[0]!.meterReading).toBe('0.00');
  expect(await read(await owner.get(`/nozzles/${nozzle}/meter-resets`))).toMatchObject([
    {
      oldReading: '1000.50',
      oldFinal: '1250.75',
      newStart: '0.00',
      reason: 'Meter replaced',
      by: world.owner.name,
      photoUrl: null,
    },
  ]);
  expect(await audit('nozzle.meter_reset')).toMatchObject([
    { reason: 'Meter replaced', user_id: world.owner.userId, before: { meterReading: '1000.50' } },
  ]);
});

it('SET-05 a meter photo is only taken from this business’s uploads', async () => {
  const pump = await addPump(await addTank());
  const upload = await read<{ key: string; uploadUrl: string }>(
    await owner.post('/meter-resets/photo-upload', { contentType: 'image/jpeg' }),
  );
  expect(upload.uploadUrl).toContain(world.tenantId);
  const reset = { oldFinal: '1250', newStart: '0', reason: 'New meter' };
  const path = `/nozzles/${pump.nozzles[0]!.id}/meter-resets`;
  expect((await owner.post(path, { ...reset, photoKey: '../other/x.png' })).status).toBe(400);
  // NFR-04: the photo has to be there, and be a picture.
  expect((await owner.post(path, { ...reset, photoKey: upload.key })).status).toBe(400);
  const stored = await fetch(upload.uploadUrl, {
    method: 'PUT',
    headers: { 'content-type': 'image/jpeg' },
    body: Buffer.from('ffd8ffe000104a4649460001', 'hex'),
  });
  expect(stored.status).toBe(200);
  await made(await owner.post(path, { ...reset, photoKey: upload.key }));
  const [row] = await read<{ photoUrl: string }[]>(await owner.get(path));
  expect(row!.photoUrl).toContain(upload.key);
});

it('SET-06 SET-S4 a manager takes a pump out of service with a reason, and puts it back', async () => {
  const pump = await addPump(await addTank());
  const service = `/pumps/${pump.id}/service`;
  expect((await manager.post(service, { outOfService: true })).status).toBe(400);
  expect((await manager.post(service, { outOfService: true, reason: 'Leaking hose' })).status).toBe(
    204,
  );
  expect((await setup()).pumps[0]).toMatchObject({ outOfServiceReason: 'Leaking hose' });
  expect(await audit('pump.out_of_service')).toMatchObject([
    { reason: 'Leaking hose', user_id: world.manager.userId },
  ]);
  expect((await manager.post(service, { outOfService: false })).status).toBe(400);
  expect((await manager.post(service, { outOfService: false, reason: 'Fixed' })).status).toBe(204);
  expect(await audit('pump.in_service')).toMatchObject([{ reason: 'Fixed' }]);
  expect((await setup()).pumps[0]).toMatchObject({ outOfServiceAt: null });
});

it('SET-S4 a manager can’t do it at a station that is not theirs', async () => {
  const tankId = await made(
    await owner.post(`/stations/${world.otherStationId}/tanks`, {
      name: 'T',
      productId: await fuel(),
      capacityMilli: '1000000',
    }),
  );
  const pumpId = await made(
    await owner.post(`/stations/${world.otherStationId}/pumps`, {
      name: 'P',
      nozzles: [{ name: 'A', tankId, startingMeter: '0' }],
    }),
  );
  const response = await manager.post(`/pumps/${pumpId}/service`, {
    outOfService: true,
    reason: 'x',
  });
  expect(response.status).toBe(404);
});

const eventAt = (pumpId: string, at: Date, createdBy: string, data: object) => ({
  opId: `pump-${at.getTime()}-${randomBytes(4).toString('hex')}`,
  op: 'PUT',
  table: 'pump_service_events',
  id: uuidv7(at.getTime(), randomBytes(10)),
  data: { pump_id: pumpId, ...data },
  createdAt: at.toISOString(),
  createdBy,
});

it('SET-S4 DEV-05 a change made offline on the device is applied, and an older one never undoes a newer one', async () => {
  const pump = await addPump(await addTank());
  const device = await deviceClient(baseUrl, world, world.manager);
  const upload = async (entry: object) =>
    read<{ results: { status: string; code?: string }[] }>(
      await device.post('/sync/upload', { entries: [entry] }),
    );
  const now = Date.now();
  const by = world.manager.userId;
  const newer = eventAt(pump.id, new Date(now - 60_000), by, {
    out_of_service: 1,
    reason: 'Broken nozzle',
  });
  expect((await upload(newer)).results).toMatchObject([{ status: 'applied' }]);
  // An hour older, from a device that was offline, and an app that did not ask why it is back (SET-06).
  const older = eventAt(pump.id, new Date(now - 3_600_000), by, { out_of_service: 0 });
  expect((await upload(older)).results).toMatchObject([{ status: 'applied' }]);
  expect((await setup()).pumps[0]).toMatchObject({
    outOfServiceAt: new Date(now - 60_000).toISOString(),
    outOfServiceReason: 'Broken nozzle',
  });
  expect(await audit('pump.out_of_service')).toMatchObject([{ device_id: world.device.id }]);
});

it('SET-S4 DEV-09 an attendant’s change, one without a reason and another station’s pump are refused', async () => {
  const pump = await addPump(await addTank());
  // Signed in here before, so this device may name them as a record's creator.
  await deviceSignIn(baseUrl, world, world.attendant);
  const device = await deviceClient(baseUrl, world, world.manager);
  const at = new Date();
  const response = await read<{ results: { status: string; code: string }[] }>(
    await device.post('/sync/upload', {
      entries: [
        eventAt(pump.id, at, world.attendant.userId, { out_of_service: 1, reason: 'x' }),
        eventAt(pump.id, at, world.manager.userId, { out_of_service: 1 }),
        eventAt(world.stationId, at, world.manager.userId, { out_of_service: 1, reason: 'x' }),
      ],
    }),
  );
  expect(response.results.map(({ status, code }) => [status, code])).toEqual([
    ['rejected', 'PERMISSION_DENIED'],
    ['rejected', 'INVALID_RECORD'],
    ['rejected', 'NOT_FOUND'],
  ]);
  expect((await setup()).pumps[0]).toMatchObject({ outOfServiceAt: null });
});

it('SET-S4 signing in on a device says what the person may do at its station', async () => {
  const permissionsOf = async (person: World['manager']) =>
    (await read<{ permissions: string[] }>(await deviceSignIn(baseUrl, world, person))).permissions;
  expect(await permissionsOf(world.manager)).toContain('pump.service.set');
  expect(await permissionsOf(world.attendant)).not.toContain('pump.service.set');
});

it('SET-01 a station keeps its address and GPS position, also after a change', async () => {
  const gps = { latitude: '6.4698', longitude: '3.5852' };
  const id = await made(await owner.post('/stations', { ...newStation, gps }));
  const stationNow = async () => (await read<Setup>(await owner.get(`/stations/${id}`))).station;
  const kept = async () => {
    const { address, gps: at } = (await stationNow()) as {
      address: string;
      gps: { latitude: string; longitude: string };
    };
    return [address, Number(at.latitude), Number(at.longitude)];
  };
  expect(await kept()).toEqual(['Km 22, Lekki-Epe Expressway', 6.4698, 3.5852]);
  const moved = { address: '3 Ajah Road', gps: { latitude: '6.47', longitude: '3.58' } };
  expect((await owner.patch(`/stations/${id}`, moved)).status).toBe(204);
  expect(await kept()).toEqual(['3 Ajah Road', 6.47, 3.58]);
});

it('SET-14 nothing is deleted: an archived station leaves the pickers and stays in setup', async () => {
  const tankId = await addTank();
  const pump = await addPump(tankId);
  for (const path of [`/stations/${world.stationId}`, `/tanks/${tankId}`, `/pumps/${pump.id}`])
    expect((await owner.request('DELETE', path)).status).toBe(404);

  // A tank in use can't be archived.
  const busy = await owner.patch(`/tanks/${tankId}`, { archived: true });
  expect(busy.status).toBe(409);
  expect((await read(busy)).message).toContain('Pump 1 A');

  expect((await owner.patch(`/stations/${world.stationId}`, { archived: true })).status).toBe(204);
  expect(await read(await owner.get('/stations'))).toEqual([
    { id: world.otherStationId, name: 'Other' },
  ]);
  expect((await setup()).station).toMatchObject({ archived: true });
  const add = await owner.post(`/stations/${world.stationId}/tanks`, {
    name: 'T',
    productId: await fuel(),
    capacityMilli: '1000',
  });
  expect(add.status).toBe(404);
});
