// DEV-01 device registration by QR code or 8-character code; DEV-S4 listing and revoking devices.
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { DEVICE_QR_PREFIX } from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import {
  bootApp,
  client,
  createWorld,
  deviceClient,
  signIn,
  type World,
} from '../support/world.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});

afterAll(() => app?.close());

interface Code {
  id: string;
  code: string;
  qrPayload: string;
  expiresAt: string;
}

async function makeCode(world: World, stationId = world.stationId, name = 'Pump tablet') {
  const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
  const response = await manager.post('/devices/registration-codes', { stationId, name });
  return { response, manager };
}

function register(code: string) {
  return client(baseUrl).post('/device/register', { code });
}

describe('DEV-01 registering a device', () => {
  it('DEV-01 a manager makes a code; the app redeems it and is bound to that tenant and station', async () => {
    const world = await createWorld(adminUrl, { label: 'dev01-ok' });
    const { response } = await makeCode(world);
    expect(response.status).toBe(201);
    const code = (await response.json()) as Code;
    expect(code.code).toMatch(/^[A-Z0-9]{8}$/);
    expect(code.qrPayload).toBe(`${DEVICE_QR_PREFIX}${code.code}`);

    const registered = await register(code.qrPayload);
    expect(registered.status).toBe(201);
    const device = await registered.json();
    expect(device).toMatchObject({
      tenantId: world.tenantId,
      tenantName: world.name,
      stationId: world.stationId,
      stationName: 'Main',
      deviceName: 'Pump tablet',
    });
    expect(device.credential).toMatch(new RegExp(`^${world.tenantId}\\.${device.deviceId}\\.`));

    // The new credential signs staff in, and the session is on the new device.
    const signedIn = await client(baseUrl).request(
      'POST',
      '/device/sign-in',
      { staffNumber: world.attendant.staffNumber, pin: world.attendant.pin },
      { 'x-device-credential': device.credential },
    );
    expect(signedIn.status).toBe(200);
    const { token } = await signedIn.json();
    const me = await (await client(baseUrl, { bearer: token }).get('/me')).json();
    expect(me.deviceId).toBe(device.deviceId);

    const rows = await withClient(adminUrl, async (admin) => {
      const result = await admin.query(
        `SELECT d.tenant_id, d.station_id, r.used_at IS NOT NULL AS used, r.device_id,
                (SELECT count(*)::int FROM audit_log a WHERE a.entity_id = d.id::text AND a.action = 'device.register') AS audited
           FROM devices d JOIN device_registrations r ON r.device_id = d.id WHERE d.id = $1`,
        [device.deviceId],
      );
      return result.rows;
    });
    expect(rows).toEqual([
      {
        tenant_id: world.tenantId,
        station_id: world.stationId,
        used: true,
        device_id: device.deviceId,
        audited: 1,
      },
    ]);
  });

  it('DEV-01 accepts the typed code in any case and with spaces or dashes', async () => {
    const world = await createWorld(adminUrl, { label: 'dev01-typed' });
    const code = ((await (await makeCode(world)).response.json()) as Code).code;
    const typed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4)} `;
    expect((await register(typed)).status).toBe(201);
  });

  it('DEV-01 a code works once', async () => {
    const world = await createWorld(adminUrl, { label: 'dev01-once' });
    const code = ((await (await makeCode(world)).response.json()) as Code).code;
    const [first, second] = await Promise.all([register(code), register(code)]);
    expect([first.status, second.status].sort()).toEqual([201, 400]);
    expect((await register(code)).status).toBe(400);
  });

  it('DEV-01 a code expires after 15 minutes', async () => {
    const world = await createWorld(adminUrl, { label: 'dev01-expiry' });
    const created = (await (await makeCode(world)).response.json()) as Code;
    const minutes = (Date.parse(created.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);
    await withClient(adminUrl, (admin) =>
      admin.query(
        `UPDATE device_registrations SET expires_at = now() - interval '1 second' WHERE id = $1`,
        [created.id],
      ),
    );
    const response = await register(created.code);
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe('REGISTRATION_CODE_INVALID');
  });

  it('DEV-01 refuses a made-up code', async () => {
    expect((await register('ZZZZZZZZ')).status).toBe(400);
  });

  it("DEV-01 a station manager makes codes only for their own station; an attendant can't", async () => {
    const world = await createWorld(adminUrl, { label: 'dev01-scope' });
    const { response } = await makeCode(world, world.otherStationId);
    expect(response.status).toBe(403);

    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    const ownerCode = await owner.post('/devices/registration-codes', {
      stationId: world.otherStationId,
      name: 'Other tablet',
    });
    expect(ownerCode.status).toBe(201);

    const attendant = await deviceClient(baseUrl, world, world.attendant);
    const refused = await attendant.post('/devices/registration-codes', {
      stationId: world.stationId,
      name: 'Mine',
    });
    expect(refused.status).toBe(403);
  });

  it('DEV-01 the code is audited when made', async () => {
    const world = await createWorld(adminUrl, { label: 'dev01-audit' });
    const created = (await (await makeCode(world)).response.json()) as Code;
    const actions = await withClient(adminUrl, async (admin) => {
      const result = await admin.query<{ action: string; user_id: string }>(
        'SELECT action, user_id FROM audit_log WHERE entity_id = $1',
        [created.id],
      );
      return result.rows;
    });
    expect(actions).toEqual([
      { action: 'device.registration_code', user_id: world.manager.userId },
    ]);
  });
});

describe('DEV-S4 listing and revoking devices', () => {
  it('DEV-01 lists the devices at the caller’s stations', async () => {
    const world = await createWorld(adminUrl, { label: 'dev-list' });
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    const devices = await (await manager.get('/devices')).json();
    expect(devices).toEqual([
      expect.objectContaining({
        id: world.device.id,
        stationId: world.stationId,
        stationName: 'Main',
        revokedAt: null,
      }),
    ]);
  });

  it('DEV-01 revoking a device ends its sessions and stops its sign-ins', async () => {
    const world = await createWorld(adminUrl, { label: 'dev-revoke' });
    const attendant = await deviceClient(baseUrl, world, world.attendant);
    expect((await attendant.get('/me')).status).toBe(200);

    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    expect((await manager.post(`/devices/${world.device.id}/revoke`)).status).toBe(204);
    expect((await manager.post(`/devices/${world.device.id}/revoke`)).status).toBe(204);

    expect((await attendant.get('/me')).status).toBe(401);
    const again = await client(baseUrl).request(
      'POST',
      '/device/sign-in',
      { staffNumber: world.attendant.staffNumber, pin: world.attendant.pin },
      { 'x-device-credential': world.device.credential },
    );
    expect(again.status).toBe(401);

    const row = await withClient(adminUrl, async (admin) => {
      const result = await admin.query(
        `SELECT revoked_by, (SELECT count(*)::int FROM audit_log WHERE entity_id = $1::text AND action = 'device.revoke') AS audited
           FROM devices WHERE id = $1::uuid`,
        [world.device.id],
      );
      return result.rows[0];
    });
    expect(row).toEqual({ revoked_by: world.manager.userId, audited: 1 });
  });
});

describe('BR-SUB-04 the plan’s device limit', () => {
  it('BR-SUB-04 the last place takes one phone; the next code, and one made before, are refused', async () => {
    const world = await createWorld(adminUrl, { label: 'sub04-devices' });
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    const { limits } = (await (await owner.get('/entitlements')).json()) as {
      limits: { devices: string };
    };
    // Up to one below the limit. The business has one phone already.
    await withClient(adminUrl, (admin) =>
      admin.query(
        `INSERT INTO devices (tenant_id, station_id, name, secret_hash)
         SELECT $1::uuid, $2, 'D' || n, 'x' || n || $1::uuid FROM generate_series(1, $3::int) n`,
        [world.tenantId, world.stationId, Number(limits.devices) - 2],
      ),
    );
    const codes: string[] = [];
    for (const name of ['Last', 'Too many']) {
      const { response } = await makeCode(world, world.stationId, name);
      expect(response.status).toBe(201);
      codes.push(((await response.json()) as Code).code);
    }
    expect((await register(codes[0]!)).status).toBe(201);

    const late = await register(codes[1]!);
    expect([late.status, await late.json()]).toMatchObject([403, { code: 'PLAN_LIMIT_REACHED' }]);
    const { response } = await makeCode(world);
    expect([response.status, await response.json()]).toMatchObject([
      403,
      { code: 'PLAN_LIMIT_REACHED' },
    ]);
  });
});
