import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createTenantDatabase, type TenantDatabase } from '@dip-ledger/db';
import { createTestDatabase, withClient, type TestDatabase } from '@dip-ledger/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirstStepsWorker, lookAgainAt } from '../../src/onboarding/first-steps.js';
import { createWorld, type World } from '../support/world.js';

// ONB-08: a stand-in for PostHog that keeps what it is sent, byte for byte. A database of its own, as the
// worker looks at every business there is.

interface Sent {
  api_key: string;
  batch: {
    uuid: string;
    event: string;
    distinct_id: string;
    timestamp: string;
    properties: Record<string, unknown>;
  }[];
}

const SIGNED_UP = new Date('2027-01-04T08:00:00.000Z');
const after = (minutes: number) => new Date(SIGNED_UP.getTime() + minutes * 60_000);

let database: TestDatabase;
let db: TenantDatabase;
let posthog: Server;
let answer = 200;
let bodies: string[] = [];
let worker: FirstStepsWorker;
let world: World;

const rows = <T>(text: string, values: unknown[] = []) =>
  withClient(database.adminUrl, async (admin) => (await admin.query(text, values)).rows as T[]);
const batches = () => bodies.map((body) => JSON.parse(body) as Sent);
const names = () => batches().flatMap(({ batch }) => batch.map(({ event }) => event));

/** A business with nothing but what it signed up with: the world's records are moved out of sight. */
async function business(counted = true): Promise<World> {
  const made = await createWorld(database.adminUrl);
  await withClient(database.adminUrl, async (admin) => {
    // The moment a business was made never changes (ADR 0034), so the trigger is away for this one line.
    await admin.query('SET session_replication_role = replica');
    await admin.query('UPDATE tenants SET created_at = $2 WHERE id = $1', [
      made.tenantId,
      SIGNED_UP,
    ]);
  });
  await rows('UPDATE devices SET created_at = $2 WHERE tenant_id = $1', [made.tenantId, after(40)]);
  if (counted) await rows('INSERT INTO first_steps (tenant_id) VALUES ($1)', [made.tenantId]);
  return made;
}

beforeAll(async () => {
  database = await createTestDatabase();
  db = createTenantDatabase(database.appUrl);
  worker = new FirstStepsWorker(db);
  posthog = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part));
    request.on('end', () => {
      expect(request.url).toBe('/batch/');
      bodies.push(Buffer.concat(parts).toString());
      response.statusCode = answer;
      response.end('{}');
    });
  });
  await new Promise<void>((done) => posthog.listen(0, '127.0.0.1', done));
});
beforeEach(async () => {
  vi.stubEnv('POSTHOG_KEY', 'phc_test');
  vi.stubEnv('POSTHOG_URL', `http://127.0.0.1:${(posthog.address() as AddressInfo).port}`);
  vi.stubEnv('APP_ENVIRONMENT', 'staging');
  answer = 200;
  await rows('DELETE FROM first_steps');
  world = await business();
  bodies = [];
});
afterAll(async () => {
  vi.unstubAllEnvs();
  posthog.close();
  await db.close();
  await database.drop();
});

async function openAndClose(openedAt: Date, closedAt: Date) {
  const shiftId = randomUUID();
  const { tenantId, stationId, attendant, device } = world;
  await withClient(database.adminUrl, async (admin) => {
    await admin.query(`SET session_replication_role = replica`);
    const columns = async (table: string) =>
      (
        await admin.query(
          `SELECT column_name FROM information_schema.columns
           WHERE table_name = $1 AND is_nullable = 'NO' AND column_default IS NULL`,
          [table],
        )
      ).rows.map((row: { column_name: string }) => row.column_name);
    const known: Record<string, unknown> = {
      id: shiftId,
      shift_id: shiftId,
      tenant_id: tenantId,
      station_id: stationId,
      attendant_id: attendant.userId,
      created_by: attendant.userId,
      opened_by: attendant.userId,
      closed_by: attendant.userId,
      device_id: device.id,
      mode: 'per_transaction',
      status: 'open',
      trading_day: '2027-01-04',
      opened_at: openedAt,
      closed_at: closedAt,
      version: 1,
      expected_sales_kobo: 0,
    };
    for (const table of ['shifts', 'shift_closings']) {
      const needed = await columns(table);
      await admin.query(
        `INSERT INTO ${table} (${needed.join(', ')}) VALUES (${needed.map((_, at) => `$${at + 1}`).join(', ')})`,
        needed.map((name) => known[name]),
      );
    }
  });
}

describe('ONB-08 from sign-up to the first closed shift', () => {
  it('ONB-08 tells each step once, when it happened and how long after the sign-up', async () => {
    await worker.sweep(after(41));
    expect(names()).toEqual(['signed up', 'first phone registered']);
    await openAndClose(after(60), after(95));
    await worker.sweep(after(41.5));
    expect(names()).toHaveLength(2); // not due yet

    await worker.sweep(after(300));
    expect(names()).toEqual([
      'signed up',
      'first phone registered',
      'first shift opened',
      'first shift closed',
    ]);
    const closed = batches().at(-1)!.batch.at(-1)!;
    expect(closed.timestamp).toBe(after(95).toISOString());
    expect(closed.properties.minutes_since_sign_up).toBe(95);
    await worker.sweep(after(60 * 24 * 30));
    expect(names()).toHaveLength(4);
  });

  it('ONB-08 a station counts once it has a tank with its chart, a pump with a nozzle and a price', async () => {
    const { tenantId, stationId, owner } = world;
    const [fuel] = await rows<{ id: string }>(
      `SELECT id FROM products WHERE tenant_id = $1 AND kind = 'fuel' LIMIT 1`,
      [tenantId],
    );
    const tank = randomUUID();
    const pump = randomUUID();
    const exists = async (minutes: number) => {
      bodies = [];
      await worker.sweep(after(minutes));
      return names().includes('station set up');
    };
    await rows(
      `INSERT INTO tanks (id, tenant_id, station_id, name, product_id, capacity_milli, created_at)
       VALUES ($1, $2, $3, 'Tank 1', $4, 45000000, $5)`,
      [tank, tenantId, stationId, fuel!.id, after(10)],
    );
    await rows(
      `INSERT INTO tank_calibration_rows (tenant_id, station_id, tank_id, dip_mm, volume_milli)
       VALUES ($1, $2, $3, 0, 0)`,
      [tenantId, stationId, tank],
    );
    expect(await exists(100)).toBe(false);
    await rows(
      `INSERT INTO pumps (id, tenant_id, station_id, name, created_at) VALUES ($1, $2, $3, 'Pump 1', $4)`,
      [pump, tenantId, stationId, after(20)],
    );
    await rows(
      `INSERT INTO nozzles (tenant_id, station_id, pump_id, tank_id, name, starting_meter, meter_reading, created_at)
       VALUES ($1, $2, $3, $4, 'A', 0, 0, $5)`,
      [tenantId, stationId, pump, tank, after(25)],
    );
    expect(await exists(200)).toBe(false);
    await rows(
      `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by, set_at)
       VALUES ($1, $2, 90000, $3, $4, $3)`,
      [tenantId, fuel!.id, after(30), owner.userId],
    );
    expect(await exists(300)).toBe(true);
    const step = batches()[0]!.batch.find(({ event }) => event === 'station set up')!;
    expect(step.properties.minutes_since_sign_up).toBe(30);
  });

  it('ONB-08 NFR-08 only a random id leaves: no name, email, phone number, amount, address or id of ours', async () => {
    await openAndClose(after(60), after(95));
    await worker.sweep(after(300));
    const text = bodies.join('\n');
    for (const secret of [
      world.tenantId,
      world.name,
      world.stationId,
      world.device.id,
      ...[world.owner, world.manager, world.attendant].flatMap((person) => [
        person.userId,
        person.name,
        person.email,
      ]),
    ])
      expect(text).not.toContain(secret);
    for (const sent of batches().flatMap(({ batch }) => batch)) {
      expect(Object.keys(sent).sort()).toEqual([
        'distinct_id',
        'event',
        'properties',
        'timestamp',
        'uuid',
      ]);
      expect(sent.properties).toEqual({
        minutes_since_sign_up: expect.any(Number) as number,
        environment: 'staging',
        $process_person_profile: false,
        $geoip_disable: true,
      });
    }
  });

  it('ONB-08 with PostHog away it is told later, with the same id; nobody else waits', async () => {
    answer = 503;
    await expect(worker.sweep(after(41))).rejects.toThrow('PostHog answered 503');
    answer = 200;
    await worker.sweep(after(60));
    const [lost, told] = batches();
    expect(told!.batch.map(({ uuid }) => uuid)).toEqual(lost!.batch.map(({ uuid }) => uuid));
  });

  it('ONB-08 without a key nothing is sent, and a key set later still tells what happened before', async () => {
    vi.stubEnv('POSTHOG_KEY', '');
    await worker.sweep(after(41));
    expect(bodies).toHaveLength(0);
    vi.stubEnv('POSTHOG_KEY', 'phc_test');
    await worker.sweep(after(60 * 24 * 10));
    expect(batches()[0]!.batch[0]!.timestamp).toBe(SIGNED_UP.toISOString());
  });

  it('ONB-08 a business that did not sign up here is never counted', async () => {
    await rows('DELETE FROM first_steps');
    await business(false);
    await worker.sweep(after(300));
    expect(bodies).toHaveLength(0);
  });

  it('ONB-08 the app’s role cannot give a business another id, or take it out', async () => {
    await withClient(database.appUrl, async (app) => {
      await expect(
        app.query('UPDATE first_steps SET anonymous_id = gen_random_uuid()'),
      ).rejects.toThrow('permission denied');
      await expect(app.query('DELETE FROM first_steps')).rejects.toThrow('permission denied');
    });
  });

  it('ONB-08 looks often at first and a few times a day later', () => {
    expect(lookAgainAt(SIGNED_UP, after(1))).toEqual(after(2));
    expect(lookAgainAt(SIGNED_UP, after(1000))).toEqual(after(1010));
    expect(lookAgainAt(SIGNED_UP, after(1_000_000))).toEqual(after(1_000_360));
  });
});
