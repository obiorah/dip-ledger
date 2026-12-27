// WET-01, WET-02, BR-WET-01: dips from the station app, through /sync/upload.
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { withClient } from '@dip-ledger/db/testing';
import { uuidv7 } from '@dip-ledger/domain';
import {
  bootApp,
  createWorld,
  deviceClient,
  signIn,
  type ApiClient,
  type Person,
  type World,
} from '../support/world.js';
import { testNow } from '../support/clock.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let manager: ApiClient;
let tankId: string;

const MINUTE = 60_000;
let pms: string;
const at = (minutes: number) => new Date(testNow() - 60 * MINUTE + minutes * MINUTE);

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  manager = await deviceClient(baseUrl, world, world.manager);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  pms = products.find((product) => product.presetKey === 'PMS')!.id;
  const response = await owner.post(`/stations/${world.stationId}/tanks`, {
    name: 'Tank 1',
    productId: pms,
    capacityMilli: '33000000',
  });
  tankId = (await read<{ id: string }>(response)).id;
  // BR-WET-01's worked example: 1,000 mm is 9,000 L and 1,100 mm is 10,000 L.
  const chart = await owner.request('PUT', `/tanks/${tankId}/calibration`, {
    rows: [
      { dipMm: 0, volumeMilli: '0' },
      { dipMm: 1000, volumeMilli: '9000000' },
      { dipMm: 1100, volumeMilli: '10000000' },
      { dipMm: 3000, volumeMilli: '33000000' },
    ],
  });
  expect(chart.status).toBe(204);
});

const read = async <T>(response: Response) => (await response.json()) as T;
const rows = <T extends object>(text: string, values: unknown[] = [world.tenantId]) =>
  withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);

/** Uploads one dip as if `person` took it on the station's device at that minute. */
async function dip(data: object, minute = 0, person: Person = world.manager, from = manager) {
  const takenAt = at(minute);
  const id = uuidv7(takenAt.getTime(), randomBytes(10));
  const response = await from.post('/sync/upload', {
    entries: [
      {
        opId: randomBytes(8).toString('hex'),
        op: 'PUT',
        table: 'dips',
        id,
        data,
        createdAt: takenAt.toISOString(),
        createdBy: person.userId,
      },
    ],
  });
  const body = await read<{ results: { status: string; code?: string; reason?: string }[] }>(
    response,
  );
  return { id, takenAt, ...body.results[0]! };
}

describe('dips (WET-01, BR-WET-01)', () => {
  it('WET-01 BR-WET-01 a dip is saved with the litres the server works out from the chart', async () => {
    // The phone may send its own preview of the litres; the server never takes it.
    const saved = await dip({ tank_id: tankId, purpose: 'opening', dip_mm: 1050, water_mm: 12 });
    expect(saved).toMatchObject({ status: 'applied' });
    const [row] = await rows<Record<string, unknown>>(
      `SELECT purpose, dip_mm, water_mm, volume_milli, station_id, created_by, device_id,
              dipped_at, trading_day::text AS trading_day
         FROM dips WHERE id = $1`,
      [saved.id],
    );
    expect(row).toMatchObject({
      purpose: 'opening',
      dip_mm: 1050,
      water_mm: 12,
      volume_milli: '9500000',
      station_id: world.stationId,
      created_by: world.manager.userId,
      device_id: world.device.id,
    });
    expect((row!.dipped_at as Date).toISOString()).toBe(saved.takenAt.toISOString());
    expect(row!.trading_day).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const [audit] = await rows<{ action: string; after: Record<string, unknown> }>(
      `SELECT action, after FROM audit_log WHERE entity_id = $1`,
      [saved.id],
    );
    expect(audit).toMatchObject({
      action: 'tank.dip',
      after: { tankId, purpose: 'opening', dipMm: 1050, volumeMilli: '9500000' },
    });
  });

  it('WET-01 a dip without water, sent by the back office as text, is saved too', async () => {
    const saved = await dip({ tank_id: tankId, purpose: 'closing', dip_mm: '1101' });
    expect(saved).toMatchObject({ status: 'applied' });
    const [row] = await rows<{ water_mm: number | null; volume_milli: string }>(
      'SELECT water_mm, volume_milli FROM dips WHERE id = $1',
      [saved.id],
    );
    // 10,000 L + 1/1,900 of 23,000 L, rounded half-up to the millilitre.
    expect(row).toEqual({ water_mm: null, volume_milli: '10012105' });
  });

  it('BR-WET-01 a dip outside the chart, or at a tank with no chart, is refused and kept for a manager', async () => {
    const outside = await dip({ tank_id: tankId, purpose: 'check', dip_mm: 3001 });
    expect(outside).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
    expect(outside.reason).toContain('0 to 3000 mm');

    await rows('DELETE FROM tank_calibration_rows WHERE tank_id = $1', [tankId]);
    const noChart = await dip({ tank_id: tankId, purpose: 'check', dip_mm: 500 });
    expect(noChart).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
    expect(noChart.reason).toContain('no calibration chart');
    expect(await rows('SELECT id FROM dips WHERE tank_id = $1', [tankId])).toEqual([]);
  });

  it('WET-01 a dip that is not whole millimetres, water above the dip, or an unknown purpose is refused', async () => {
    for (const data of [
      { tank_id: tankId, purpose: 'check', dip_mm: 10.5 },
      { tank_id: tankId, purpose: 'check', dip_mm: -1 },
      { tank_id: tankId, purpose: 'check', dip_mm: 500, water_mm: 501 },
      { tank_id: tankId, purpose: 'guess', dip_mm: 500 },
    ])
      expect(await dip(data)).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
  });

  it("WET-01 ROLE-02 an attendant may not dip, a storekeeper may, and another station's tank is not found", async () => {
    const attendant = await deviceClient(baseUrl, world, world.attendant);
    expect(
      await dip({ tank_id: tankId, purpose: 'check', dip_mm: 500 }, 0, world.attendant, attendant),
    ).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });

    await rows(`UPDATE role_assignments SET role = 'storekeeper' WHERE id = $1`, [
      world.manager.assignmentIds[0],
    ]);
    const storekeeper = await deviceClient(baseUrl, world, world.manager);
    expect(
      await dip({ tank_id: tankId, purpose: 'check', dip_mm: 500 }, 1, world.manager, storekeeper),
    ).toMatchObject({ status: 'applied' });

    const elsewhere = await owner.post(`/stations/${world.otherStationId}/tanks`, {
      name: 'Tank 9',
      productId: pms,
      capacityMilli: '33000000',
    });
    const otherTank = (await read<{ id: string }>(elsewhere)).id;
    expect(
      await dip(
        { tank_id: otherTank, purpose: 'check', dip_mm: 500 },
        2,
        world.manager,
        storekeeper,
      ),
    ).toMatchObject({ status: 'rejected', code: 'NOT_FOUND' });
  });

  it('WET-02 a dip taken again is a new row; dips are never changed or deleted', async () => {
    const first = await dip({ tank_id: tankId, purpose: 'opening', dip_mm: 1000 });
    const again = await dip({ tank_id: tankId, purpose: 'opening', dip_mm: 1010 }, 1);
    expect([first.status, again.status]).toEqual(['applied', 'applied']);
    expect(
      await rows<{ dip_mm: number }>(
        'SELECT dip_mm FROM dips WHERE tank_id = $1 ORDER BY dipped_at',
        [tankId],
      ),
    ).toEqual([{ dip_mm: 1000 }, { dip_mm: 1010 }]);

    const id = uuidv7(at(2).getTime(), randomBytes(10));
    const response = await manager.post('/sync/upload', {
      entries: [
        {
          opId: randomBytes(8).toString('hex'),
          op: 'PATCH',
          table: 'dips',
          id: first.id,
          data: { dip_mm: 1200 },
          createdAt: at(2).toISOString(),
          createdBy: world.manager.userId,
        },
        {
          opId: randomBytes(8).toString('hex'),
          op: 'DELETE',
          table: 'dips',
          id,
          createdAt: at(2).toISOString(),
          createdBy: world.manager.userId,
        },
      ],
    });
    const { results } = await read<{ results: { status: string; code?: string }[] }>(response);
    expect(results.map((result) => result.code)).toEqual([
      'INVALID_OPERATION',
      'INVALID_OPERATION',
    ]);
  });
});
