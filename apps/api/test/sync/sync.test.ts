// DEV-02 only registered, non-revoked devices sync or upload; DEV-05 idempotent uploads; DEV-09
// refused uploads are kept with their reason. The PowerSync token and its signing key (ADR 0003).
import { createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  APP_UPDATE_REQUIRED,
  CREATOR_CHANGED,
  DEVICE_REVOKED,
  FEATURE_NOT_IN_PLAN,
  INVALID_RECORD_ID,
  REFUSED_BY_MANAGER,
  type Overview,
  type ReportDocument,
  type SyncAttentionItem,
  type SyncToken,
  type SyncUploadEntry,
} from '@dip-ledger/contracts';
import { auditLog, sha256, type TenantTx } from '@dip-ledger/db';
import { withClient } from '@dip-ledger/db/testing';
import { tradingDayOf, uuidv7 } from '@dip-ledger/domain';
import {
  auditActorFor,
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../../src/sync/sync-handlers.js';
import type { DeviceSession } from '../../src/device/device.service.js';
import { SYNC_AUDIENCE } from '../../src/sync/sync-keys.js';
import {
  bootApp,
  client,
  createWorld,
  deviceClient,
  deviceSignIn,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';
import { minutesIntoOneDay, testNow } from '../support/clock.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
const applied: string[] = [];

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
  const registry = app.get(SyncHandlerRegistry);
  // A probe table: writes an audit row, then refuses when asked to, so a refusal shows whether
  // its write was rolled back.
  const probe = async (tx: TenantTx, entry: SyncUploadEntry, context: SyncContext) => {
    applied.push(entry.opId);
    const actor = auditActorFor(context);
    await tx.insert(auditLog).values({
      tenantId: actor.tenantId,
      userId: actor.userId,
      deviceId: actor.deviceId,
      uploadedBy: actor.uploadedBy,
      stationId: context.stationId,
      deviceAt: context.deviceAt,
      action: `probe.${entry.opId}`,
      entityType: 'probe',
    });
    if (entry.data.reject)
      throw new SyncRejection('CLOSING_BELOW_OPENING', 'Closing is below opening');
  };
  registry.register('probe', { permission: 'fuel.sale.record', apply: probe });
  registry.register('probe_managers', { permission: 'device.revoke', apply: probe });
  registry.register('probe_mart', {
    permission: 'fuel.sale.record',
    entitlement: 'mart.pos',
    apply: probe,
  });
});

afterAll(() => app?.close());

let ops = 0;
/** A change made on the world's device; by default the attendant made it, just now. */
function entry(world: World, overrides: Partial<SyncUploadEntry> = {}): SyncUploadEntry {
  return {
    opId: `op-${Date.now()}-${++ops}`,
    op: 'PUT',
    table: 'probe',
    id: uuidv7(Date.now(), randomBytes(10)),
    data: {},
    createdAt: new Date().toISOString(),
    createdBy: world.attendant.userId,
    ...overrides,
  };
}

async function upload(api: ApiClient, entries: SyncUploadEntry[]) {
  const response = await api.post('/sync/upload', { entries });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function credentialClient(world: World, credential = world.device.credential) {
  const api = client(baseUrl);
  return {
    post: async (path: string, body: unknown) =>
      api.request('POST', path, body, { 'x-device-credential': credential }),
  };
}

async function revoke(world: World, at = 'now()') {
  await withClient(adminUrl, (admin) =>
    admin.query(`UPDATE devices SET revoked_at = ${at} WHERE id = $1`, [world.device.id]),
  );
}

async function journal(world: World) {
  return withClient(adminUrl, async (admin) => {
    const result = await admin.query(
      `SELECT op_id, status, code, from_revoked_device, user_id FROM sync_uploads
       WHERE tenant_id = $1 ORDER BY received_at, op_id`,
      [world.tenantId],
    );
    return result.rows;
  });
}

async function probeRows(world: World) {
  return withClient(adminUrl, async (admin) => {
    const result = await admin.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE tenant_id = $1 AND action LIKE 'probe.%'`,
      [world.tenantId],
    );
    return result.rows.map((row) => row.action);
  });
}

describe('sync token (DEV-02, DEV-08)', () => {
  it('DEV-02 DEV-08 signs a device token naming only its tenant and station, checkable with the public key', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-token' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const response = await device.post('/sync/token');
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      token: string;
      expiresAt: string;
      endpoint: string;
      features: Record<string, boolean>;
    };
    expect(body.endpoint).toBe(process.env.SYNC_URL);
    expect(body.features).toMatchObject({ 'forecourt.shifts': true, 'mart.pos': true });

    const [header, payload, signature] = body.token.split('.') as [string, string, string];
    const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
    const claims = decode(payload);
    expect(claims).toMatchObject({
      sub: world.attendant.userId,
      aud: SYNC_AUDIENCE,
      tenant_id: world.tenantId,
      station_ids: [world.stationId],
      user_id: world.attendant.userId,
      device_id: world.device.id,
    });
    expect(claims.exp - claims.iat).toBe(600);
    expect(new Date(body.expiresAt).getTime()).toBe(claims.exp * 1000);

    const jwks = await client(baseUrl).get('/sync/jwks');
    expect(jwks.status).toBe(200);
    const { keys } = (await jwks.json()) as { keys: { kid: string; x: string; d?: string }[] };
    expect(keys).toHaveLength(1);
    expect(keys[0]!.d).toBeUndefined(); // the public half only
    expect(decode(header)).toEqual({ alg: 'EdDSA', typ: 'JWT', kid: keys[0]!.kid });
    const key = createPublicKey({ key: { ...keys[0], kty: 'OKP', crv: 'Ed25519' }, format: 'jwk' });
    expect(
      verify(null, Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, 'base64url')),
    ).toBe(true);
  });

  it('DEV-02 gives no sync token to a web session', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-web' });
    const web = await signIn(baseUrl, world.owner.email, world.tenantId);
    const response = await web.post('/sync/token');
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'DEVICE_ONLY' });
    expect((await upload(web, [entry(world)])).status).toBe(403);
  });
});

describe('removed devices (DEV-02)', () => {
  it('DEV-02 tells a removed device it was removed, on sign-in and on its open session, so it wipes itself', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-removed' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    // Removed behind the session's back (the revoke endpoint also ends sessions).
    await revoke(world);
    const token = await device.post('/sync/token');
    expect(token.status).toBe(401);
    expect(await token.json()).toMatchObject({ code: DEVICE_REVOKED });

    const signInAgain = await deviceSignIn(baseUrl, world, world.attendant);
    expect(signInAgain.status).toBe(401);
    expect(await signInAgain.json()).toMatchObject({ code: DEVICE_REVOKED });

    // A wrong secret learns nothing about the device.
    const wrong = await credentialClient(
      world,
      `${world.tenantId}.${world.device.id}.not-the-secret`,
    ).post('/device/sign-in', {
      staffNumber: world.attendant.staffNumber,
      pin: world.attendant.pin,
    });
    expect(wrong.status).toBe(401);
    expect(JSON.stringify(await wrong.json())).not.toContain(DEVICE_REVOKED);
  });

  it('DEV-02 accepts and flags records a removed device made before removal, refuses later ones, and applies neither', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-held' });
    await revoke(world, "now() - interval '1 hour'");
    const before = entry(world, { createdAt: new Date(Date.now() - 2 * 3600_000).toISOString() });
    const after = entry(world, { createdAt: new Date(Date.now() - 1800_000).toISOString() });

    const response = await credentialClient(world).post('/sync/upload', {
      entries: [before, after],
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      deviceRevoked: true,
      results: [
        expect.objectContaining({ opId: before.opId, status: 'held', code: 'FROM_REVOKED_DEVICE' }),
        expect.objectContaining({ opId: after.opId, status: 'rejected', code: DEVICE_REVOKED }),
      ],
    });
    expect(await journal(world)).toEqual(
      expect.arrayContaining([
        {
          op_id: before.opId,
          status: 'held',
          code: 'FROM_REVOKED_DEVICE',
          from_revoked_device: true,
          user_id: null,
        },
        {
          op_id: after.opId,
          status: 'rejected',
          code: DEVICE_REVOKED,
          from_revoked_device: true,
          user_id: null,
        },
      ]),
    );
    expect(applied).not.toContain(before.opId);
    expect(await probeRows(world)).toEqual([]);

    // The same upload again changes nothing.
    const again = await credentialClient(world).post('/sync/upload', { entries: [before] });
    expect((await again.json()).results).toEqual([{ opId: before.opId, status: 'duplicate' }]);
    expect(await journal(world)).toHaveLength(2);
  });

  it('DEV-02 refuses uploads with no session or a wrong device secret', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-unregistered' });
    expect((await client(baseUrl).post('/sync/upload', { entries: [entry(world)] })).status).toBe(
      401,
    );
    const live = credentialClient(world, `${world.tenantId}.${world.device.id}.not-the-secret`);
    expect((await live.post('/sync/upload', { entries: [entry(world)] })).status).toBe(401);
    await revoke(world);
    const wrong = credentialClient(world, `${world.tenantId}.${world.device.id}.not-the-secret`);
    expect((await wrong.post('/sync/upload', { entries: [entry(world)] })).status).toBe(401);
    expect(await journal(world)).toEqual([]);
  });

  it('PLT-05 an upload on an ended session is refused whole, and goes through after the next sign-in', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-session-ended' });
    const response = await deviceSignIn(baseUrl, world, world.attendant);
    const { token } = (await response.json()) as { token: string };
    await withClient(adminUrl, (admin) =>
      admin.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE token = $1", [
        token,
      ]),
    );
    // The phone keeps the change in its queue: a 401 applies nothing, so nothing can be half done.
    const change = entry(world);
    const refused = await upload(client(baseUrl, { bearer: token }), [change]);
    expect(refused.status).toBe(401);
    expect(await journal(world)).toEqual([]);

    const again = await upload(await deviceClient(baseUrl, world, world.attendant), [change]);
    expect(again.status).toBe(200);
    expect(again.body.results).toEqual([
      expect.objectContaining({ opId: change.opId, status: 'applied' }),
    ]);
  });
});

describe('uploads from a registered device (DEV-05, DEV-09)', () => {
  it('DEV-05 applies an uploaded change once, however often it is re-uploaded', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-once' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const change = entry(world);
    const first = await upload(device, [change]);
    expect(first).toEqual({
      status: 200,
      body: { deviceRevoked: false, results: [{ opId: change.opId, status: 'applied' }] },
    });
    const second = await upload(device, [change]);
    expect(second.body.results).toEqual([{ opId: change.opId, status: 'duplicate' }]);
    expect(applied.filter((id) => id === change.opId)).toHaveLength(1);
    expect(await probeRows(world)).toEqual([`probe.${change.opId}`]);
    expect(await journal(world)).toEqual([
      {
        op_id: change.opId,
        status: 'applied',
        code: null,
        from_revoked_device: false,
        user_id: world.attendant.userId,
      },
    ]);
  });

  it(
    'DEV-07 applies 72 hours of queued sales once each, with answers lost on the way',
    async () => {
      const world = await createWorld(adminUrl, { label: 'sync-72h' });
      const device = await deviceClient(baseUrl, world, world.attendant);
      // The person held their role for the whole time the device was offline.
      await withClient(adminUrl, (admin) =>
        admin.query(
          `UPDATE role_assignments SET created_at = now() - interval '30 days' WHERE tenant_id = $1`,
          [world.tenantId],
        ),
      );
      // PRD pilot size: up to 600 mart sales a day, for three days.
      const total = 600 * 3;
      const hours72 = 72 * 3_600_000;
      const start = Date.now() - hours72;
      const queue = Array.from({ length: total }, (_, i) => {
        const at = start + Math.floor((hours72 * i) / total);
        return entry(world, {
          id: uuidv7(at, randomBytes(10)),
          createdAt: new Date(at).toISOString(),
        });
      });
      const seen: Record<string, number> = {};
      for (let i = 0; i < total; i += 100) {
        const batch = queue.slice(i, i + 100);
        // Every third answer never reaches the device, so it sends the same batch again.
        for (let send = 0; send < (i % 300 === 0 ? 2 : 1); send++) {
          const { status, body } = await upload(device, batch);
          expect(status).toBe(200);
          for (const result of body.results as { status: string }[]) {
            seen[result.status] = (seen[result.status] ?? 0) + 1;
          }
        }
      }
      expect(seen).toEqual({ applied: total, duplicate: total / 3 });
      const rows = await probeRows(world);
      expect(rows).toHaveLength(total);
      expect(new Set(rows)).toEqual(new Set(queue.map((change) => `probe.${change.opId}`)));
      // 180 s in CI, so a real slowdown fails there; 10 minutes on a slower local machine.
    },
    process.env.CI ? 180_000 : 600_000,
  );

  it('DEV-05 applies a record once when it is re-uploaded under a new opId', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-record-once' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const change = entry(world);
    const again = { ...change, opId: `${change.opId}-retry` };
    expect((await upload(device, [change])).body.results).toEqual([
      { opId: change.opId, status: 'applied' },
    ]);
    expect((await upload(device, [again])).body.results).toEqual([
      { opId: again.opId, status: 'duplicate' },
    ]);
    expect(applied.filter((id) => id === change.opId || id === again.opId)).toEqual([change.opId]);
    expect(await probeRows(world)).toEqual([`probe.${change.opId}`]);
    expect((await journal(world)).map((row) => row.op_id)).toEqual([change.opId]);
  });

  it('DEV-05 refuses a new record whose id is not a UUIDv7 made on the device, and keeps the refusal', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-bad-id' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const v4 = entry(world, { id: randomUUID() });
    const madeUp = entry(world, { id: 'shift-1' });
    const fine = entry(world);
    const { body } = await upload(device, [v4, madeUp, fine]);
    expect(body.results).toEqual([
      expect.objectContaining({ opId: v4.opId, status: 'rejected', code: INVALID_RECORD_ID }),
      expect.objectContaining({ opId: madeUp.opId, status: 'rejected', code: INVALID_RECORD_ID }),
      { opId: fine.opId, status: 'applied' },
    ]);
    expect(applied).not.toContain(v4.opId);
    expect(applied).not.toContain(madeUp.opId);
    expect((await journal(world)).map((row) => [row.op_id, row.status, row.code])).toEqual([
      [v4.opId, 'rejected', INVALID_RECORD_ID],
      [madeUp.opId, 'rejected', INVALID_RECORD_ID],
      [fine.opId, 'applied', null],
    ]);
  });

  it('DEV-05 lets a corrected re-upload of a refused record apply', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-record-retry' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const refused = entry(world, { data: { reject: true } });
    const corrected = { ...refused, opId: `${refused.opId}-fixed`, data: {} };
    expect((await upload(device, [refused])).body.results).toEqual([
      expect.objectContaining({ opId: refused.opId, status: 'rejected' }),
    ]);
    expect((await upload(device, [corrected])).body.results).toEqual([
      { opId: corrected.opId, status: 'applied' },
    ]);
    expect(await probeRows(world)).toEqual([`probe.${corrected.opId}`]);
  });

  it('DEV-09 keeps a refused change with its reason, rolls back its writes and applies the rest of the batch', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-refused' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const refused = entry(world, { data: { reject: true } });
    const unknown = entry(world, { table: 'no_such_table' });
    const forbidden = entry(world, { table: 'probe_managers' });
    const fine = entry(world);
    const { body } = await upload(device, [refused, unknown, forbidden, fine]);
    expect(body.results).toEqual([
      {
        opId: refused.opId,
        status: 'rejected',
        code: 'CLOSING_BELOW_OPENING',
        reason: 'Closing is below opening',
      },
      expect.objectContaining({ opId: unknown.opId, status: 'rejected', code: 'UNKNOWN_TABLE' }),
      expect.objectContaining({
        opId: forbidden.opId,
        status: 'rejected',
        code: 'PERMISSION_DENIED',
      }),
      { opId: fine.opId, status: 'applied' },
    ]);
    expect(applied).not.toContain(forbidden.opId);
    expect(await probeRows(world)).toEqual([`probe.${fine.opId}`]);
    const rows = await journal(world);
    expect(rows).toHaveLength(4);
    expect(rows.filter((row) => row.status === 'rejected')).toHaveLength(3);

    // A re-upload of a refused change is not tried again: the device keeps it in "needs attention".
    expect((await upload(device, [refused])).body.results).toEqual([
      { opId: refused.opId, status: 'duplicate' },
    ]);
  });

  it('DEV-02 lets a manager at the station apply what an attendant may not', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-manager' });
    const device = await deviceClient(baseUrl, world, world.manager);
    const change = entry(world, { table: 'probe_managers', createdBy: world.manager.userId });
    expect((await upload(device, [change])).body.results).toEqual([
      { opId: change.opId, status: 'applied' },
    ]);
  });

  it('DEV-05 takes a full batch of 100 shop sales of ten lines each in one upload', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-full' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const changes = Array.from({ length: 100 }, () =>
      entry(world, { data: { lines: 'x'.repeat(3_000) } }),
    );
    expect(JSON.stringify(changes).length).toBeGreaterThan(300_000);
    const { body } = await upload(device, changes);
    expect(body.results).toEqual(changes.map(({ opId }) => ({ opId, status: 'applied' })));
  });

  it('DEV-02 refuses an upload that is not a list of changes', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-invalid' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    expect((await device.post('/sync/upload', { entries: [] })).status).toBe(400);
    expect((await device.post('/sync/upload', { entries: [{ opId: 'x' }] })).status).toBe(400);
  });
});

async function auditFor(world: World, opId: string) {
  return withClient(adminUrl, async (admin) => {
    const result = await admin.query(
      `SELECT user_id, uploaded_by, device_id, device_at FROM audit_log
       WHERE tenant_id = $1 AND action = $2`,
      [world.tenantId, `probe.${opId}`],
    );
    return result.rows;
  });
}

describe('records made offline (DEV-03)', () => {
  it('DEV-03 names the creator as the actor and records the uploader and the device', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-creator' });
    // The attendant signs in on the device and makes a record; it uploads once the manager has
    // taken over the device.
    await deviceClient(baseUrl, world, world.attendant);
    const madeAt = new Date(Date.now() - 3600_000);
    const change = entry(world, { createdAt: madeAt.toISOString() });
    const manager = await deviceClient(baseUrl, world, world.manager);
    expect((await upload(manager, [change])).body.results).toEqual([
      { opId: change.opId, status: 'applied' },
    ]);
    expect(await auditFor(world, change.opId)).toEqual([
      {
        user_id: world.attendant.userId,
        uploaded_by: world.manager.userId,
        device_id: world.device.id,
        device_at: madeAt,
      },
    ]);
    const [row] = await withClient(adminUrl, (admin) =>
      admin
        .query(`SELECT user_id, created_by FROM sync_uploads WHERE op_id = $1`, [change.opId])
        .then((r) => r.rows),
    );
    expect(row).toEqual({ user_id: world.manager.userId, created_by: world.attendant.userId });
  });

  it("DEV-03 checks the creator's permission, not the uploader's", async () => {
    const world = await createWorld(adminUrl, { label: 'sync-creator-perm' });
    await deviceClient(baseUrl, world, world.attendant);
    const manager = await deviceClient(baseUrl, world, world.manager);
    // A manager may do this; the attendant who made it may not.
    const change = entry(world, { table: 'probe_managers' });
    expect((await upload(manager, [change])).body.results).toEqual([
      expect.objectContaining({ opId: change.opId, status: 'rejected', code: 'PERMISSION_DENIED' }),
    ]);
    expect(applied).not.toContain(change.opId);
  });

  it('DEV-03 refuses a record naming someone who never signed in on this device', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-creator-unknown' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    // The owner exists in the tenant but has never used this device; a stranger is not a member.
    const owner = entry(world, { createdBy: world.owner.userId });
    const stranger = entry(world, { createdBy: '0193f5d2-0000-4000-8000-0000000000ff' });
    expect((await upload(device, [owner, stranger])).body.results).toEqual([
      expect.objectContaining({ opId: owner.opId, status: 'rejected', code: 'UNKNOWN_CREATOR' }),
      expect.objectContaining({ opId: stranger.opId, status: 'rejected', code: 'UNKNOWN_CREATOR' }),
    ]);
    expect(await probeRows(world)).toEqual([]);
  });

  it('DEV-02 keeps the creator on a record from a removed device', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-revoked-creator' });
    await revoke(world, "now() - interval '1 hour'");
    const before = entry(world, { createdAt: new Date(Date.now() - 2 * 3600_000).toISOString() });
    await credentialClient(world).post('/sync/upload', { entries: [before] });
    const [row] = await withClient(adminUrl, (admin) =>
      admin
        .query(`SELECT user_id, created_by FROM sync_uploads WHERE op_id = $1`, [before.opId])
        .then((r) => r.rows),
    );
    expect(row).toEqual({ user_id: null, created_by: world.attendant.userId });
  });
});

describe('uploads while nobody is signed in (DEV-06, ADR 0010)', () => {
  it('DEV-06 a live device uploads with only its credential, each record as its creator, and shows the sync', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-signed-out' });
    await deviceClient(baseUrl, world, world.attendant);
    const before = Date.now();
    const change = entry(world);
    const status = { appVersion: '0.1.0', batteryPercent: 40, pendingUploads: 0 };
    const response = await credentialClient(world).post('/sync/upload', {
      entries: [change],
      status,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      deviceRevoked: false,
      results: [{ opId: change.opId, status: 'applied' }],
    });
    // Nobody uploaded it: the creator is the actor, and no one is named as the uploader.
    expect(await auditFor(world, change.opId)).toEqual([
      expect.objectContaining({ user_id: world.attendant.userId, uploaded_by: null }),
    ]);
    expect(await journal(world)).toEqual([
      expect.objectContaining({ op_id: change.opId, status: 'applied', user_id: null }),
    ]);
    // DEV-S3, DEV-10: the web shows the device synced, with what it reported.
    const web = await signIn(baseUrl, world.owner.email, world.tenantId);
    const devices = (await (await web.get('/devices')).json()) as Record<string, unknown>[];
    const row = devices.find((d) => d.id === world.device.id)!;
    expect(Date.parse(row.lastSyncedAt as string)).toBeGreaterThanOrEqual(before - 1000);
    expect([row.pendingUploads, row.appVersion, row.batteryPercent]).toEqual([0, '0.1.0', 40]);
  });

  it('DEV-06 a signed-in session that also sends the credential uploads as the person signed in', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-signed-in-and-credential' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const change = entry(world);
    const response = await device.request(
      'POST',
      '/sync/upload',
      { entries: [change] },
      { 'x-device-credential': world.device.credential },
    );
    expect(response.status).toBe(200);
    expect(await auditFor(world, change.opId)).toEqual([
      expect.objectContaining({
        user_id: world.attendant.userId,
        uploaded_by: world.attendant.userId,
      }),
    ]);
    expect(await journal(world)).toEqual([
      expect.objectContaining({ op_id: change.opId, user_id: world.attendant.userId }),
    ]);
  });

  it('DEV-06 the credential alone opens only the upload', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-signed-out-routes' });
    const device = credentialClient(world);
    expect((await device.post('/sync/token', {})).status).toBe(401);
    expect((await device.post('/sync/decisions', { opIds: ['op-1'] })).status).toBe(401);
    expect((await device.post('/notifications/push', { kind: 'app', token: 'x' })).status).toBe(
      401,
    );
  });

  it('DEV-06 DEV-03 a signed-out upload refuses anyone who never signed in on this device', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-signed-out-creator' });
    await deviceClient(baseUrl, world, world.attendant);
    const known = entry(world);
    const owner = entry(world, { createdBy: world.owner.userId });
    const response = await credentialClient(world).post('/sync/upload', {
      entries: [known, owner],
    });
    expect((await response.json()).results).toEqual([
      { opId: known.opId, status: 'applied' },
      expect.objectContaining({ opId: owner.opId, status: 'rejected', code: 'UNKNOWN_CREATOR' }),
    ]);
  });

  it('DEV-06 DEV-09 a lost answer to a signed-out upload is given again: the change was refused', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-signed-out-lost-refused' });
    await deviceClient(baseUrl, world, world.attendant);
    const change = entry(world, { data: { reject: true } });
    const first = await credentialClient(world).post('/sync/upload', { entries: [change] });
    const refusal = {
      opId: change.opId,
      status: 'rejected',
      code: 'CLOSING_BELOW_OPENING',
      reason: 'Closing is below opening',
    };
    expect((await first.json()).results).toEqual([refusal]);
    // The answer never reached the phone; it sends the change again.
    const again = await credentialClient(world).post('/sync/upload', { entries: [change] });
    expect((await again.json()).results).toEqual([refusal]);
    expect(applied.filter((opId) => opId === change.opId)).toHaveLength(1);
    expect(await journal(world)).toHaveLength(1);
  });

  it('DEV-06 DEV-09 a lost answer to a signed-out upload is given again: the change was held', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-signed-out-lost-held' });
    await deviceClient(baseUrl, world, world.attendant);
    const change = entry(world, { createdAt: new Date(Date.now() - 3600_000).toISOString() });
    await adminQuery('UPDATE memberships SET deactivated_at = now() WHERE id = $1', [
      world.attendant.membershipId,
    ]);
    const first = await credentialClient(world).post('/sync/upload', { entries: [change] });
    const held = (await first.json()).results;
    expect(held).toEqual([
      expect.objectContaining({ opId: change.opId, status: 'held', code: CREATOR_CHANGED }),
    ]);
    const again = await credentialClient(world).post('/sync/upload', { entries: [change] });
    expect((await again.json()).results).toEqual(held);
    expect(applied).not.toContain(change.opId);
    expect(await journal(world)).toHaveLength(1);
  });

  it('DEV-05 a signed-in device still hears "duplicate", and asks for the first outcome itself', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-signed-in-duplicate' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const change = entry(world, { data: { reject: true } });
    await upload(device, [change]);
    expect((await upload(device, [change])).body.results).toEqual([
      { opId: change.opId, status: 'duplicate' },
    ]);
  });
});

/** Runs SQL against the test database as the admin role. */
async function adminQuery(text: string, values: unknown[] = []) {
  return withClient(adminUrl, (admin) => admin.query(text, values));
}

describe("the creator's roles when the record was made (DEV-03, CTO decision 18 Dec 2026)", () => {
  const hourAgo = () => new Date(Date.now() - 3600_000).toISOString();

  it('DEV-03 holds a record whose creator has been deactivated since, without applying it', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-creator-gone' });
    await deviceClient(baseUrl, world, world.attendant);
    const change = entry(world, { createdAt: hourAgo() });
    await adminQuery('UPDATE memberships SET deactivated_at = now() WHERE id = $1', [
      world.attendant.membershipId,
    ]);
    const manager = await deviceClient(baseUrl, world, world.manager);
    expect((await upload(manager, [change])).body.results).toEqual([
      expect.objectContaining({ opId: change.opId, status: 'held', code: CREATOR_CHANGED }),
    ]);
    expect(applied).not.toContain(change.opId);
    expect(await probeRows(world)).toEqual([]);
    expect(await journal(world)).toEqual([
      expect.objectContaining({ op_id: change.opId, status: 'held', code: CREATOR_CHANGED }),
    ]);
  });

  it('DEV-03 holds a record whose creator has lost the role since', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-creator-demoted' });
    await deviceClient(baseUrl, world, world.attendant);
    const change = entry(world, { createdAt: hourAgo() });
    await adminQuery('UPDATE role_assignments SET revoked_at = now() WHERE membership_id = $1', [
      world.attendant.membershipId,
    ]);
    const manager = await deviceClient(baseUrl, world, world.manager);
    expect((await upload(manager, [change])).body.results).toEqual([
      expect.objectContaining({ opId: change.opId, status: 'held', code: CREATOR_CHANGED }),
    ]);
    expect(applied).not.toContain(change.opId);
  });

  it('DEV-03 refuses a record its creator was not allowed to make when they made it', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-creator-not-yet' });
    await deviceClient(baseUrl, world, world.attendant);
    // Made before the attendant was given the role (the fixture grants it 30 days ago).
    const early = entry(world, { createdAt: new Date(Date.now() - 60 * 86_400_000).toISOString() });
    // Made after the role was taken away and before it was given back.
    await adminQuery(
      `UPDATE role_assignments SET revoked_at = now() - interval '2 hours' WHERE membership_id = $1`,
      [world.attendant.membershipId],
    );
    await adminQuery(
      `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
       VALUES ($1, $2, 'pump_attendant', $3, now() - interval '30 minutes')`,
      [world.tenantId, world.attendant.membershipId, world.stationId],
    );
    const between = entry(world, { createdAt: hourAgo() });
    const now = entry(world);
    const device = await deviceClient(baseUrl, world, world.attendant);
    expect((await upload(device, [early, between, now])).body.results).toEqual([
      expect.objectContaining({ opId: early.opId, status: 'rejected', code: 'PERMISSION_DENIED' }),
      expect.objectContaining({
        opId: between.opId,
        status: 'rejected',
        code: 'PERMISSION_DENIED',
      }),
      { opId: now.opId, status: 'applied' },
    ]);
  });

  it('DEV-03 applies a record made while the role was held by someone who still holds it', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-creator-same' });
    await deviceClient(baseUrl, world, world.attendant);
    const change = entry(world, { createdAt: hourAgo() });
    const manager = await deviceClient(baseUrl, world, world.manager);
    expect((await upload(manager, [change])).body.results).toEqual([
      { opId: change.opId, status: 'applied' },
    ]);
  });
});

describe('device clock and last sync (DEV-04, DEV-S3)', () => {
  it('DEV-04 records the device clock offset and last sync, and answers with server time', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-clock' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    // The device clock is 7 minutes behind.
    const before = Date.now();
    const response = await device.post('/sync/token', {
      deviceTime: new Date(before - 7 * 60_000).toISOString(),
    });
    expect(response.status).toBe(200);
    const { serverTime } = (await response.json()) as { serverTime: string };
    expect(Date.parse(serverTime)).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(serverTime)).toBeLessThanOrEqual(Date.now() + 1000);

    const web = await signIn(baseUrl, world.owner.email, world.tenantId);
    const devices = (await (await web.get('/devices')).json()) as {
      id: string;
      lastSyncedAt: string | null;
      clockOffsetMs: number | null;
    }[];
    const row = devices.find((d) => d.id === world.device.id)!;
    expect(row.clockOffsetMs).toBeGreaterThanOrEqual(7 * 60_000 - 1000);
    expect(row.clockOffsetMs).toBeLessThanOrEqual(7 * 60_000 + 10_000);
    expect(Date.parse(row.lastSyncedAt!)).toBeGreaterThanOrEqual(before - 1000);
  });

  it('DEV-04 the last sync moves only with a sync token or an upload, not with other requests', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-clock-only' });
    const lastSync = async () => {
      const [row] = (await withClient(adminUrl, async (admin) => {
        const result = await admin.query('SELECT last_synced_at FROM devices WHERE id = $1', [
          world.device.id,
        ]);
        return result.rows;
      })) as { last_synced_at: Date | null }[];
      return row!.last_synced_at?.toISOString() ?? null;
    };
    const before = await lastSync();
    const device = await deviceClient(baseUrl, world, world.attendant);
    for (const path of ['/me', '/settings', '/stations', '/notifications'])
      expect([path, (await device.get(path)).status]).toEqual([path, 200]);
    await device.post('/sync/decisions', { opIds: ['op-not-held'] });
    expect(await lastSync()).toBe(before);

    await device.post('/sync/token');
    const atToken = await lastSync();
    expect(atToken).not.toBe(before);
    expect((await upload(device, [entry(world)])).status).toBe(200);
    expect(await lastSync()).not.toBe(atToken);
  });

  it('DEV-04 keeps the last known offset when a device sends no clock', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-clock-none' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    expect((await device.post('/sync/token')).status).toBe(200);
    const [row] = await withClient(adminUrl, (admin) =>
      admin
        .query(`SELECT clock_offset_ms, last_synced_at FROM devices WHERE id = $1`, [
          world.device.id,
        ])
        .then((r) => r.rows),
    );
    expect(row.clock_offset_ms).toBeNull();
    expect(row.last_synced_at).not.toBeNull();
  });
});

describe('minimum supported app version (DEV-12)', () => {
  const setMinimum = (version: string | null, effective = 'now()') =>
    adminQuery(
      `INSERT INTO min_app_versions (version, effective_at, reason) VALUES ($1, ${effective}, 'Test')`,
      [version],
    );
  const uploadFrom = async (device: ApiClient, version: string, entries: SyncUploadEntry[]) => {
    const headers = { 'x-app-version': version };
    const response = await device.request('POST', '/sync/upload', { entries }, headers);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const minimumAtToken = async (device: ApiClient) =>
    ((await (await device.post('/sync/token')).json()) as { minimumAppVersion: string | null })
      .minimumAppVersion;
  afterAll(() => setMinimum(null));

  it('DEV-12 blocks uploads from an older app, records nothing, and takes them after the update', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-min-version' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    expect(await minimumAtToken(device)).toBeNull();

    await setMinimum('0.2.0');
    const change = entry(world);
    // '' stands for a build from before the app sent its version.
    for (const old of ['0.1.9', '']) {
      const { status, body } = await uploadFrom(device, old, [change]);
      expect(status).toBe(426);
      expect(body).toMatchObject({ code: APP_UPDATE_REQUIRED, minimumAppVersion: '0.2.0' });
    }
    expect(await journal(world)).toEqual([]);
    expect(await probeRows(world)).toEqual([]);
    // It still signs in and downloads, and is told why its uploads wait.
    expect(await minimumAtToken(device)).toBe('0.2.0');

    // The same queued change, once the app is updated.
    const { status, body } = await uploadFrom(device, '0.2.0', [change]);
    expect(status).toBe(200);
    expect(body.results).toEqual([{ opId: change.opId, status: 'applied' }]);
    expect(await probeRows(world)).toHaveLength(1);
  });

  it('DEV-12 an older app gets no new data and learns why, and everything uploads after the update', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-min-version-data' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const tokenFor = async (version: string) =>
      (await (
        await device.request('POST', '/sync/token', {}, { 'x-app-version': version })
      ).json()) as SyncToken;
    const syncedAt = async () =>
      (await adminQuery('SELECT last_synced_at FROM devices WHERE id = $1', [world.device.id]))
        .rows[0];
    await setMinimum(null);
    const before = await tokenFor('0.1.0');
    expect(before.token).not.toBe('');
    expect(before.updateRequired).toBeUndefined();
    const last = await syncedAt();

    await setMinimum('0.2.0');
    const queue = Array.from({ length: 120 }, () => entry(world));
    for (const version of ['0.1.0', '']) {
      const answer = await tokenFor(version);
      expect(answer).toMatchObject({ token: '' });
      expect(answer.updateRequired).toMatchObject({ code: APP_UPDATE_REQUIRED, version: '0.2.0' });
      expect(answer.updateRequired!.message).toContain('Nothing is lost');
      // What it needs to go on working is still there.
      expect(answer.features['mart.pos']).toBeDefined();
      expect(answer.people).toHaveLength(1);
      expect((await uploadFrom(device, version, queue.slice(0, 50))).status).toBe(426);
    }
    // It has not synced, and the Devices page does not say so.
    expect(await syncedAt()).toEqual(last);
    expect(await journal(world)).toEqual([]);

    const updated = await tokenFor('0.2.0');
    expect(updated.token).not.toBe('');
    expect(updated.updateRequired).toBeUndefined();
    for (let i = 0; i < queue.length; i += 50) {
      const batch = queue.slice(i, i + 50);
      const { status, body } = await uploadFrom(device, '0.2.0', batch);
      expect(status).toBe(200);
      expect(body.results).toEqual(
        batch.map((change) => ({ opId: change.opId, status: 'applied' })),
      );
    }
    expect(await probeRows(world)).toHaveLength(queue.length);
  });

  it('DEV-12 a minimum counts from its effective time, and can be ended', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-min-version-later' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    await setMinimum(null);
    await setMinimum('0.3.0', "now() + interval '1 day'");
    expect(await minimumAtToken(device)).toBeNull();
    expect((await uploadFrom(device, '0.1.0', [entry(world)])).status).toBe(200);
  });

  it('DEV-12 the minimum is append-only, and the API may only read it', async () => {
    await setMinimum(null);
    for (const change of [
      "UPDATE min_app_versions SET version = '9.9.9'",
      'DELETE FROM min_app_versions',
      'TRUNCATE min_app_versions',
    ]) {
      await expect(adminQuery(change)).rejects.toThrow('append-only');
    }
    await expect(setMinimum('latest')).rejects.toThrow('min_app_versions_version_check');
    await expect(
      adminQuery(
        "SET ROLE app_user; INSERT INTO min_app_versions (version, reason) VALUES ('9.9.9', 'x')",
      ),
    ).rejects.toThrow('permission denied');
  });

  it("DEV-12 a removed device's last upload is kept whatever its version: it wipes itself after", async () => {
    const world = await createWorld(adminUrl, { label: 'sync-min-version-revoked' });
    const made = entry(world, { createdAt: new Date(Date.now() - 60_000).toISOString() });
    await setMinimum('0.2.0');
    await revoke(world);
    const response = await client(baseUrl).request(
      'POST',
      '/sync/upload',
      { entries: [made] },
      { 'x-device-credential': world.device.credential, 'x-app-version': '0.1.0' },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ results: [{ status: 'held' }] });
  });
});

describe('what the people on a device may do (ROLE-05)', () => {
  const tokenOf = async (device: ApiClient, body: object = {}) =>
    (await (await device.post('/sync/token', body)).json()) as SyncToken;
  const people = async (device: ApiClient) => (await tokenOf(device)).people!;
  const loseRole = (world: World) =>
    adminQuery('UPDATE role_assignments SET revoked_at = now() WHERE membership_id = $1', [
      world.attendant.membershipId,
    ]);

  const outcome = async (device: ApiClient, change: SyncUploadEntry) =>
    ((await upload(device, [change])).body.results as object[])[0];

  it('ROLE-05 PLT-06 PLT-10 a sync says what everybody who signed in on the device may do now', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-people' });
    const signedIn = (await (
      await deviceSignIn(baseUrl, world, world.attendant)
    ).json()) as DeviceSession;
    const device = await deviceClient(baseUrl, world, world.manager);
    // Nobody who has not signed in here: the owner and the others of the business are missing.
    const before = await people(device);
    expect(before.map((person) => person.userId).sort()).toEqual(
      [world.attendant.userId, world.manager.userId].sort(),
    );
    const attendant = () =>
      people(device).then((all) => all.find((each) => each.userId === world.attendant.userId)!);
    // The same as the answer to the PIN sign-in, which the offline copy is made of.
    expect(await attendant()).toMatchObject({
      name: signedIn.name,
      staffNumber: signedIn.staffNumber,
      permissions: signedIn.permissions,
      maySignIn: true,
      mustChangePin: false,
    });
    expect(JSON.stringify(before)).not.toContain('scrypt');

    const web = await signIn(baseUrl, world.owner.email, world.tenantId);
    await web.post(`/staff/${world.attendant.membershipId}/pin/reset`, { temporaryPin: '9182' });
    const reset = await attendant();
    expect(reset.mustChangePin).toBe(true);
    expect(Date.parse(reset.pinSetAt!)).toBeGreaterThan(Date.now() - 60_000);

    await loseRole(world);
    expect(await attendant()).toMatchObject({ maySignIn: false, permissions: [] });
  });

  it('ROLE-05 DEV-09 a record made after a right was taken away, which the device did not know, is kept for a manager', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-right-gone' });
    const attendant = await deviceClient(baseUrl, world, world.attendant);
    const manager = await deviceClient(baseUrl, world, world.manager);
    const known = (await tokenOf(attendant)).serverTime;
    await loseRole(world);
    const offline = entry(world);
    expect((await upload(manager, [offline])).body.results).toEqual([
      expect.objectContaining({ opId: offline.opId, status: 'held', code: CREATOR_CHANGED }),
    ]);
    // A list kept before the change says nothing else.
    await tokenOf(manager, { stored: { readOnly: false, peopleAt: known } });
    const second = entry(world);
    expect(await outcome(manager, second)).toMatchObject({ status: 'held' });

    // Approved, it counts.
    const web = await signIn(baseUrl, world.owner.email, world.tenantId);
    const held = (await (await web.get('/sync/attention')).json()) as SyncAttentionItem[];
    for (const item of held)
      expect((await web.post(`/sync/attention/${item.id}/approve`, {})).status).toBe(204);
    expect(applied).toContain(offline.opId);
    expect(applied).toContain(second.opId);

    // Once the device has kept the new list, what it records for them after that is refused, as before.
    const { serverTime } = await tokenOf(manager);
    await tokenOf(manager, { stored: { readOnly: false, peopleAt: serverTime } });
    const aware = entry(world);
    expect(await outcome(manager, aware)).toMatchObject({
      status: 'rejected',
      code: 'PERMISSION_DENIED',
    });
    // One from before the list still waits for a manager.
    const older = entry(world, {
      createdAt: new Date(Date.parse(serverTime) - 1).toISOString(),
    });
    expect(await outcome(manager, older)).toMatchObject({ status: 'held' });
  });

  it('ROLE-05 what somebody never had the right to do is still refused', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-never-right' });
    await deviceClient(baseUrl, world, world.attendant);
    const manager = await deviceClient(baseUrl, world, world.manager);
    const change = entry(world, { table: 'probe_managers' });
    expect(await outcome(manager, change)).toMatchObject({
      status: 'rejected',
      code: 'PERMISSION_DENIED',
    });
  });
});

describe('what a device reports (DEV-10)', () => {
  it('DEV-10 shows the manager pending uploads, app version and battery at last contact', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-status' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const web = await signIn(baseUrl, world.owner.email, world.tenantId);
    const listed = async () => {
      const devices = (await (await web.get('/devices')).json()) as Record<string, unknown>[];
      const row = devices.find((d) => d.id === world.device.id)!;
      return [row.pendingUploads, row.appVersion, row.batteryPercent];
    };
    expect(await listed()).toEqual([null, null, null]);

    const atToken = { appVersion: '0.1.0', batteryPercent: 64, pendingUploads: 2 };
    expect((await device.post('/sync/token', { status: atToken })).status).toBe(200);
    expect(await listed()).toEqual([2, '0.1.0', 64]);

    // The upload says what is left after it.
    const afterUpload = { appVersion: '0.1.0', batteryPercent: null, pendingUploads: 0 };
    const response = await device.post('/sync/upload', {
      entries: [entry(world), entry(world)],
      status: afterUpload,
    });
    expect(response.status).toBe(200);
    expect(await listed()).toEqual([0, '0.1.0', null]);

    // An older build reports nothing: the last known values stay.
    expect((await device.post('/sync/token')).status).toBe(200);
    expect(await listed()).toEqual([0, '0.1.0', null]);
  });

  it('DEV-10 refuses a battery level or count that cannot be right', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-status-bad' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const good = { appVersion: '0.1.0', batteryPercent: 64, pendingUploads: 2 };
    for (const bad of [{ batteryPercent: 101 }, { pendingUploads: -1 }, { appVersion: '' }]) {
      const response = await device.post('/sync/token', { status: { ...good, ...bad } });
      expect(response.status).toBe(400);
    }
  });
});

describe('needs attention on the web (DEV-09, CTO decision 18 Dec 2026)', () => {
  it("DEV-09 lists held and refused uploads to the station's managers, not to attendants", async () => {
    const world = await createWorld(adminUrl, { label: 'sync-attention' });
    await deviceClient(baseUrl, world, world.attendant);
    const refused = entry(world, { table: 'probe_managers' });
    const held = entry(world, { createdAt: new Date(Date.now() - 3600_000).toISOString() });
    const fine = entry(world);
    const manager = await deviceClient(baseUrl, world, world.manager);
    await upload(manager, [refused, fine]);
    // An attendant may not see the list.
    const attendant = await signIn(baseUrl, world.attendant.email, world.tenantId);
    expect((await attendant.get('/sync/attention')).status).toBe(403);
    await adminQuery('UPDATE memberships SET deactivated_at = now() WHERE id = $1', [
      world.attendant.membershipId,
    ]);
    await upload(manager, [held]);

    for (const person of [world.owner, world.manager]) {
      const web = await signIn(baseUrl, person.email, world.tenantId);
      const response = await web.get('/sync/attention');
      expect(response.status).toBe(200);
      const items = (await response.json()) as SyncAttentionItem[];
      expect(items.map((item) => [item.recordId, item.status, item.code])).toEqual([
        [held.id, 'held', CREATOR_CHANGED],
        [refused.id, 'rejected', 'PERMISSION_DENIED'],
      ]);
      expect(items[0]).toMatchObject({
        deviceName: 'Tablet',
        stationName: 'Main',
        createdBy: world.attendant.userId,
        createdByName: world.attendant.name,
      });
    }
  });
});

describe('marking entries dealt with (DEV-09, CTO 28 Dec 2026)', () => {
  const uploadIds = (opIds: string[]) =>
    withClient(adminUrl, async (admin) => {
      const { rows } = await admin.query<{ id: string; op_id: string }>(
        'SELECT id, op_id FROM sync_uploads WHERE op_id = ANY($1)',
        [opIds],
      );
      return opIds.map((opId) => rows.find((row) => row.op_id === opId)!.id);
    });

  it('DEV-09 a manager marks refused entries dealt with: a new audited record, the upload unchanged, the phone told', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-dealt' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const one = entry(world, { table: 'probe_managers' });
    const two = entry(world, { table: 'probe_managers' });
    const later = entry(world, { createdAt: new Date(Date.now() - 3600_000).toISOString() });
    expect((await upload(device, [one, two])).body.results).toEqual([
      expect.objectContaining({ status: 'rejected' }),
      expect.objectContaining({ status: 'rejected' }),
    ]);
    await adminQuery('UPDATE memberships SET deactivated_at = now() WHERE id = $1', [
      world.attendant.membershipId,
    ]);
    const managerDevice = await deviceClient(baseUrl, world, world.manager);
    await upload(managerDevice, [later]);
    const [oneId, twoId, heldId] = await uploadIds([one.opId, two.opId, later.opId]);
    const before = await journal(world);
    const web = await signIn(baseUrl, world.manager.email, world.tenantId);

    // A held one still needs approve or refuse, and then nothing is marked.
    const held = await web.post('/sync/attention/dealt', { ids: [oneId, heldId] });
    expect([held.status, ((await held.json()) as { code: string }).code]).toEqual([
      409,
      'STILL_HELD',
    ]);
    expect(await (await web.get('/sync/attention/summary')).json()).toEqual({ open: 3 });

    const marked = await web.post('/sync/attention/dealt', {
      ids: [oneId, twoId],
      note: 'Entered again on the web',
    });
    expect([marked.status, await marked.json()]).toEqual([200, { dealt: 2 }]);
    // Marked once: again it is a no-op.
    expect(await (await web.post('/sync/attention/dealt', { ids: [oneId] })).json()).toEqual({
      dealt: 0,
    });

    const open = (await (await web.get('/sync/attention')).json()) as SyncAttentionItem[];
    expect(open.map((item) => [item.id, item.dealtWith])).toEqual([[heldId, null]]);
    expect(await (await web.get('/sync/attention/summary')).json()).toEqual({ open: 1 });
    const dealt = (await (
      await web.get('/sync/attention?view=dealt')
    ).json()) as SyncAttentionItem[];
    expect(dealt.map((item) => item.id).sort()).toEqual([oneId, twoId].sort());
    expect(dealt[0]!.dealtWith).toMatchObject({
      byName: world.manager.name,
      note: 'Entered again on the web',
    });

    // DEV-09: the upload itself never changes; the mark is audited, once per entry.
    expect(await journal(world)).toEqual(before);
    const audit = await withClient(adminUrl, async (admin) => {
      const { rows } = await admin.query(
        `SELECT user_id, station_id, entity_id, reason FROM audit_log
         WHERE tenant_id = $1 AND action = 'sync.dealt_with' ORDER BY entity_id`,
        [world.tenantId],
      );
      return rows;
    });
    expect(audit).toEqual(
      [one, two]
        .map((change) => ({
          user_id: world.manager.userId,
          station_id: world.stationId,
          entity_id: change.id,
          reason: 'Entered again on the web',
        }))
        .sort((a, b) => a.entity_id.localeCompare(b.entity_id)),
    );

    // It leaves the phone's list too.
    const answer = (await (
      await managerDevice.post('/sync/decisions', { opIds: [one.opId, later.opId] })
    ).json()) as { decisions: { opId: string; dealtWith?: boolean }[] };
    expect(answer.decisions.map((d) => [d.opId, d.dealtWith ?? false]).sort()).toEqual(
      [
        [one.opId, true],
        [later.opId, false],
      ].sort(),
    );
  });

  it('DEV-09 ROLE-02 only holders of sync.attention.decide at the entry’s station mark it; the 200 limit counts open entries', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-dealt-limit' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const first = entry(world, { table: 'probe_managers' });
    await upload(device, [first]);
    const [firstId] = await uploadIds([first.opId]);
    const attendant = await signIn(baseUrl, world.attendant.email, world.tenantId);
    expect((await attendant.post('/sync/attention/dealt', { ids: [firstId] })).status).toBe(403);
    expect((await attendant.get('/sync/attention/summary')).status).toBe(403);
    const web = await signIn(baseUrl, world.owner.email, world.tenantId);
    // An unknown id: nothing is marked.
    expect((await web.post('/sync/attention/dealt', { ids: [firstId, randomUUID()] })).status).toBe(
      404,
    );
    expect((await web.post('/sync/attention/dealt', { ids: [] })).status).toBe(400);

    // 205 more refused entries: the list shows 200 of 206 open, and says how many there are.
    await adminQuery(
      `INSERT INTO sync_uploads (tenant_id, device_id, op_id, op, table_name, record_id, payload,
         client_created_at, created_by, status, code, reason)
       SELECT $1, $2, 'bulk-' || n, 'PUT', 'probe_managers', 'bulk-' || n, '{}', now(), $3,
         'rejected', 'PERMISSION_DENIED', 'x'
       FROM generate_series(1, 205) AS n`,
      [world.tenantId, world.device.id, world.attendant.userId],
    );
    const page = (await (await web.get('/sync/attention')).json()) as SyncAttentionItem[];
    expect(page).toHaveLength(200);
    expect(await (await web.get('/sync/attention/summary')).json()).toEqual({ open: 206 });
    expect(
      await (await web.post('/sync/attention/dealt', { ids: page.map((item) => item.id) })).json(),
    ).toEqual({ dealt: 200 });
    // Dealt-with entries no longer count: the other six come up.
    expect((await (await web.get('/sync/attention')).json()) as unknown[]).toHaveLength(6);
    expect(await (await web.get('/sync/attention/summary')).json()).toEqual({ open: 6 });
    expect(((await (await web.get('/sync/attention?view=dealt')).json()) as unknown[]).length).toBe(
      200,
    );
  });
});

describe('deciding held uploads (DEV-09, DEV-02, DEV-03)', () => {
  const hourAgo = () => new Date(Date.now() - 3600_000).toISOString();

  /** A change the attendant made an hour ago, held because they were deactivated since. */
  async function heldChange(label: string, overrides: Partial<SyncUploadEntry> = {}) {
    const world = await createWorld(adminUrl, { label });
    await deviceClient(baseUrl, world, world.attendant);
    const change = entry(world, { createdAt: hourAgo(), ...overrides });
    await adminQuery('UPDATE memberships SET deactivated_at = now() WHERE id = $1', [
      world.attendant.membershipId,
    ]);
    const device = await deviceClient(baseUrl, world, world.manager);
    expect((await upload(device, [change])).body.results).toEqual([
      expect.objectContaining({ status: 'held' }),
    ]);
    const web = await signIn(baseUrl, world.manager.email, world.tenantId);
    return { world, change, device, web, id: await idOf(change.opId) };
  }

  async function idOf(opId: string) {
    return withClient(adminUrl, async (admin) => {
      const { rows } = await admin.query<{ id: string }>(
        'SELECT id FROM sync_uploads WHERE op_id = $1',
        [opId],
      );
      return rows[0]!.id;
    });
  }

  async function auditOf(world: World, action: string) {
    return withClient(adminUrl, async (admin) => {
      const { rows } = await admin.query(
        `SELECT user_id, uploaded_by, station_id, entity_id, reason FROM audit_log
         WHERE tenant_id = $1 AND action = $2`,
        [world.tenantId, action],
      );
      return rows;
    });
  }

  const decisions = async (device: ApiClient, opIds: string[]) =>
    ((await (await device.post('/sync/decisions', { opIds })).json()) as { decisions: unknown[] })
      .decisions;

  it('DEV-09 applies a held record once when the manager approves it, as its creator, with an audit entry', async () => {
    const { world, change, device, web, id } = await heldChange('held-approve');
    expect(await decisions(device, [change.opId])).toEqual([
      expect.objectContaining({ opId: change.opId, status: 'held', code: CREATOR_CHANGED }),
    ]);
    // Two taps at once: one decides, the other is told so.
    const answers = await Promise.all([
      web.post(`/sync/attention/${id}/approve`, { reason: 'Checked the meter book' }),
      web.post(`/sync/attention/${id}/approve`, {}),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([204, 409]);
    expect(await auditOf(world, `probe.${change.opId}`)).toEqual([
      expect.objectContaining({
        user_id: world.attendant.userId,
        uploaded_by: world.manager.userId,
      }),
    ]);
    expect(await auditOf(world, 'sync.approve')).toEqual([
      expect.objectContaining({
        user_id: world.manager.userId,
        station_id: world.stationId,
        entity_id: change.id,
      }),
    ]);
    expect(await (await web.get('/sync/attention')).json()).toEqual([]);
    expect(await decisions(device, [change.opId])).toEqual([
      { opId: change.opId, status: 'applied' },
    ]);
    // The device sending it again changes nothing.
    expect((await upload(device, [change])).body.results).toEqual([
      { opId: change.opId, status: 'duplicate' },
    ]);
  });

  const asked = (world: World) =>
    withClient(adminUrl, async (admin) => {
      const { rows } = await admin.query<{ user_id: string; entity_id: string }>(
        `SELECT user_id, entity_id FROM notifications
         WHERE tenant_id = $1 AND type = 'approval_requested' AND entity_type = 'sync_upload'`,
        [world.tenantId],
      );
      return rows;
    });

  it('NOT-02 DEV-09 a held record asks the station’s managers and the owner to decide', async () => {
    const { world, change, device, id } = await heldChange('held-asks');
    const both = [world.manager.userId, world.owner.userId].sort();
    expect((await asked(world)).map((row) => row.user_id).sort()).toEqual(both);
    expect((await asked(world)).map((row) => row.entity_id)).toEqual([id, id]);
    // Sent again it is the same record.
    await upload(device, [change]);
    expect(await asked(world)).toHaveLength(2);
  });

  it('NOT-02 ROLE-03 a removed device’s records ask once per upload, and not the person who made them', async () => {
    const world = await createWorld(adminUrl, { label: 'held-asks-revoked' });
    await deviceClient(baseUrl, world, world.manager);
    const own = () => entry(world, { createdAt: hourAgo(), createdBy: world.manager.userId });
    await revoke(world);
    await credentialClient(world).post('/sync/upload', { entries: [own(), own(), own()] });
    expect((await asked(world)).map((row) => row.user_id)).toEqual([world.owner.userId]);
  });

  it('DEV-09 never applies a held record the manager refuses, and gives the device the reason', async () => {
    const { world, change, device, web, id } = await heldChange('held-refuse');
    expect((await web.post(`/sync/attention/${id}/refuse`, {})).status).toBe(400);
    expect(
      (await web.post(`/sync/attention/${id}/refuse`, { reason: 'Counted twice' })).status,
    ).toBe(204);
    expect(await probeRows(world)).toEqual([]);
    expect(await auditOf(world, 'sync.refuse')).toEqual([
      expect.objectContaining({ user_id: world.manager.userId, reason: 'Counted twice' }),
    ]);
    expect(await (await web.get('/sync/attention')).json()).toEqual([
      expect.objectContaining({ id, status: 'rejected', code: REFUSED_BY_MANAGER }),
    ]);
    expect(await decisions(device, [change.opId])).toEqual([
      {
        opId: change.opId,
        status: 'rejected',
        code: REFUSED_BY_MANAGER,
        reason: 'Counted twice',
      },
    ]);
    expect((await web.post(`/sync/attention/${id}/approve`, {})).status).toBe(409);
    expect(await probeRows(world)).toEqual([]);
  });

  it('DEV-09 keeps a record held, with nothing written, when it cannot be applied', async () => {
    const { world, web, id } = await heldChange('held-invalid', { data: { reject: true } });
    const response = await web.post(`/sync/attention/${id}/approve`, {});
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'CANNOT_APPLY',
      message: expect.stringContaining('Closing is below opening'),
    });
    expect(await probeRows(world)).toEqual([]);
    expect(await auditOf(world, 'sync.approve')).toEqual([]);
    expect(await journal(world)).toEqual([expect.objectContaining({ status: 'held' })]);
  });

  it('DEV-02 DEV-09 applies a removed device’s record on approval, still checking its creator', async () => {
    const world = await createWorld(adminUrl, { label: 'held-revoked' });
    await deviceClient(baseUrl, world, world.attendant);
    const fine = entry(world, { createdAt: hourAgo() });
    const notAllowed = entry(world, { createdAt: hourAgo(), table: 'probe_managers' });
    await revoke(world);
    await credentialClient(world).post('/sync/upload', { entries: [fine, notAllowed] });
    const web = await signIn(baseUrl, world.manager.email, world.tenantId);
    const approve = async (opId: string) =>
      (await web.post(`/sync/attention/${await idOf(opId)}/approve`, {})).status;
    expect(await approve(fine.opId)).toBe(204);
    expect(await approve(notAllowed.opId)).toBe(409);
    expect(await auditOf(world, `probe.${fine.opId}`)).toEqual([
      expect.objectContaining({ user_id: world.attendant.userId, uploaded_by: null }),
    ]);
    expect(await probeRows(world)).toEqual([`probe.${fine.opId}`]);
  });

  it('DEV-09 BR-APR-04 stops a manager approving their own record; an owner’s own is labelled', async () => {
    const world = await createWorld(adminUrl, { label: 'held-own' });
    await deviceClient(baseUrl, world, world.manager);
    const own = entry(world, { createdAt: hourAgo(), createdBy: world.manager.userId });
    await revoke(world);
    await credentialClient(world).post('/sync/upload', { entries: [own] });
    const id = await idOf(own.opId);
    const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
    const refusal = await manager.post(`/sync/attention/${id}/approve`, {});
    expect(refusal.status).toBe(403);
    expect(await refusal.json()).toMatchObject({ code: 'OWN_RECORD' });
    expect(await probeRows(world)).toEqual([]);

    // The same record, had the owner made it on this device.
    await adminQuery('UPDATE sync_uploads SET created_by = $1 WHERE id = $2', [
      world.owner.userId,
      id,
    ]);
    await adminQuery(
      `INSERT INTO audit_log (tenant_id, user_id, device_id, action, entity_type)
       VALUES ($1, $2, $3, 'device.sign_in', 'device')`,
      [world.tenantId, world.owner.userId, world.device.id],
    );
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    expect((await owner.post(`/sync/attention/${id}/approve`, {})).status).toBe(204);
    expect(await auditOf(world, 'sync.approve')).toEqual([
      expect.objectContaining({ reason: 'owner self-approved' }),
    ]);
  });

  it('ROLE-02 DEV-09 lets only managers of the device’s station decide', async () => {
    const { world, web, id } = await heldChange('held-station');
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    await adminQuery(
      `UPDATE role_assignments SET station_id =
         (SELECT id FROM stations WHERE tenant_id = $1 AND name = 'Other') WHERE membership_id = $2`,
      [world.tenantId, world.manager.membershipId],
    );
    for (const decision of ['approve', 'refuse']) {
      const response = await web.post(`/sync/attention/${id}/${decision}`, { reason: 'Not here' });
      expect(response.status).toBe(404);
    }
    expect((await owner.post(`/sync/attention/${id}/approve`, {})).status).toBe(204);
  });
});

/**
 * Moves the tenant to a new Starter version with mart.pos switched on or off.
 * Numbered below the real ones: the highest number is the version on sale, for every test on this database.
 */
async function martInPlan(world: World, enabled: boolean) {
  await withClient(adminUrl, async (admin) => {
    const version = randomUUID();
    await admin.query(
      `INSERT INTO plan_versions (id, plan_id, version, price_per_station_kobo)
       VALUES ($1, '00000000-0000-4000-8000-000000000001',
               (SELECT min(version) - 1 FROM plan_versions WHERE plan_id = '00000000-0000-4000-8000-000000000001'), 0)`,
      [version],
    );
    await admin.query(
      `INSERT INTO plan_version_features (plan_version_id, feature_key, enabled)
       VALUES ($1, 'forecourt.shifts', true), ($1, 'mart.pos', $2)`,
      [version, enabled],
    );
    await admin.query('UPDATE subscriptions SET plan_version_id = $1 WHERE tenant_id = $2', [
      version,
      world.tenantId,
    ]);
  });
}

async function handOvers(world: World) {
  return withClient(adminUrl, async (admin) => {
    const result = await admin.query<{ mart: boolean }>(
      `SELECT (features ->> 'mart.pos')::boolean AS mart FROM device_entitlement_syncs
       WHERE tenant_id = $1 AND device_id = $2 ORDER BY synced_at`,
      [world.tenantId, world.device.id],
    );
    return result.rows.map((row) => row.mart);
  });
}

describe('a feature removed from the plan (BR-SUB-09, BIL-08)', () => {
  it('BR-SUB-09 applies and flags a record made before the device was shown the removal, and refuses one made after', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-feature-off' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    await martInPlan(world, true);
    expect((await device.post('/sync/token')).status).toBe(200);
    // Asking again with nothing changed records nothing new.
    expect((await device.post('/sync/token')).status).toBe(200);
    expect(await handOvers(world)).toEqual([true]);

    // The plan drops the mart while the device is offline: what it makes meanwhile still counts.
    await martInPlan(world, false);
    const offline = entry(world, { table: 'probe_mart' });
    expect((await upload(device, [offline])).body.results).toEqual([
      expect.objectContaining({
        opId: offline.opId,
        status: 'applied',
        code: FEATURE_NOT_IN_PLAN,
      }),
    ]);
    expect(await probeRows(world)).toEqual([`probe.${offline.opId}`]);

    // The device reconnects and is shown the removal.
    const token = await device.post('/sync/token');
    expect(((await token.json()) as { features: Record<string, boolean> }).features).toMatchObject({
      'mart.pos': false,
    });
    expect(await handOvers(world)).toEqual([true, false]);
    const earlier = entry(world, {
      table: 'probe_mart',
      createdAt: new Date(Date.now() - 3600_000).toISOString(),
    });
    const later = entry(world, {
      table: 'probe_mart',
      createdAt: new Date(Date.now() + 5000).toISOString(),
    });
    expect((await upload(device, [earlier, later])).body.results).toEqual([
      expect.objectContaining({ opId: earlier.opId, status: 'applied', code: FEATURE_NOT_IN_PLAN }),
      expect.objectContaining({ opId: later.opId, status: 'rejected', code: FEATURE_NOT_IN_PLAN }),
    ]);
    expect(applied).not.toContain(later.opId);
    const flagged = await journal(world);
    expect(flagged.filter((row) => row.code === FEATURE_NOT_IN_PLAN)).toHaveLength(3);

    // Back in the plan, then out again: only the latest removal counts.
    await martInPlan(world, true);
    await device.post('/sync/token');
    await martInPlan(world, false);
    const again = entry(world, { table: 'probe_mart' });
    expect((await upload(device, [again])).body.results).toEqual([
      expect.objectContaining({ opId: again.opId, status: 'applied', code: FEATURE_NOT_IN_PLAN }),
    ]);
  });

  it('BR-SUB-09 a removal counts only once the device says it has kept it', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-answer-lost' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const ask = (mart: boolean) =>
      device.post('/sync/token', { stored: { readOnly: false, features: { 'mart.pos': mart } } });
    const later = () =>
      entry(world, {
        table: 'probe_mart',
        createdAt: new Date(Date.now() + 1000).toISOString(),
      });
    await martInPlan(world, true);
    await ask(true);
    await martInPlan(world, false);
    await ask(true);
    expect(await handOvers(world)).toEqual([true]);
    expect((await upload(device, [later()])).body.results).toEqual([
      expect.objectContaining({ status: 'applied', code: FEATURE_NOT_IN_PLAN }),
    ]);
    await ask(false);
    expect(await handOvers(world)).toEqual([true, false]);
    expect((await upload(device, [later()])).body.results).toEqual([
      expect.objectContaining({ status: 'rejected', code: FEATURE_NOT_IN_PLAN }),
    ]);
  });

  it('BR-SUB-09 the hand-over log is append-only', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-handover-log' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    await device.post('/sync/token');
    const refused = (statement: string) =>
      withClient(adminUrl, (admin) =>
        admin.query(statement).then(
          () => 'allowed',
          (error: Error) => error.message,
        ),
      );
    expect(await refused('UPDATE device_entitlement_syncs SET features = features')).toContain(
      'append-only',
    );
    expect(await refused('DELETE FROM device_entitlement_syncs')).toContain('append-only');
  });
});

describe('sync config (DEV-08, ADR 0003)', () => {
  const streamQueries = () => {
    const config = readFileSync(
      new URL('../../../../infra/powersync/sync-config.yaml', import.meta.url),
      'utf8',
    );
    return [...config.matchAll(/^\s*(?:query|- ):?\s*(SELECT[^\n]*)$/gim)].map((m) => m[1]!);
  };

  it('DEV-08 every sync stream filters on the token tenant', () => {
    const queries = streamQueries();
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      expect(query, query).toMatch(
        /tenant_id\s*=\s*auth\.parameter\('tenant_id'\)|\bid\s*=\s*auth\.parameter\('tenant_id'\)/,
      );
    }
  });

  it('DEV-08 every sync stream filters on the device station, apart from company-wide tables', () => {
    // Add a table here only when every station of the business should have all of its rows.
    const companyWide = [
      'tenants',
      'products',
      'product_units',
      'product_variants',
      'barcodes',
      'product_categories',
      'expense_categories',
    ];
    const queries = streamQueries();
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      const table = /\bFROM\s+(\w+)/i.exec(query)?.[1] ?? '';
      if (companyWide.includes(table)) continue;
      // PLT-10: the ids of deactivated people, and nothing else of staff.
      if (table === 'memberships') {
        expect(query).toMatch(
          /^SELECT id, tenant_id, user_id FROM .* AND deactivated_at IS NOT NULL$/,
        );
        continue;
      }
      // NOT-01: an inbox is its person's own, whichever station they are at.
      if (table === 'notifications' || table === 'notification_reads') {
        expect(query).toMatch(
          /WHERE tenant_id = auth\.parameter\('tenant_id'\) AND user_id = auth\.parameter\('user_id'\)( AND in_app = true)?$/,
        );
        continue;
      }
      // INV-03: the names of the business's suppliers, to receive from; never balances or bank details.
      if (table === 'suppliers') {
        expect(query).toBe(
          "SELECT id, tenant_id, name, archived_at FROM suppliers AS mart_suppliers WHERE tenant_id = auth.parameter('tenant_id')",
        );
        continue;
      }
      // INV-10: the names of the business's open stations, to send shop stock to; nothing else of them.
      if (table === 'stations' && /\bAS mart_transfer_stations\b/.test(query)) {
        expect(query).toBe(
          "SELECT id, tenant_id, name FROM stations AS mart_transfer_stations WHERE tenant_id = auth.parameter('tenant_id') AND archived_at IS NULL",
        );
        continue;
      }
      // INV-10: shop stock on the way reaches the receiving station too, with its lines, while it is on the way.
      if (
        (table === 'stock_transfers' || table === 'stock_transfer_lines') &&
        /\bto_station_id IN auth\.parameter\('station_ids'\)/.test(query)
      ) {
        expect(query, query).toMatch(/\bAND status = 'sent'\)?$/);
        continue;
      }
      // SET-10: company prices belong to no station.
      if (table === 'prices' && /\bstation_id IS NULL$/.test(query)) continue;
      // WET-13: a transfer reaches the receiving station too, and its arrival only there.
      if (
        (table === 'tank_transfers' || table === 'tank_transfer_arrivals') &&
        /\bto_station_id IN auth\.parameter\('station_ids'\)/.test(query)
      ) {
        expect(query, query).toMatch(/\bAND off_device_at IS NULL\)?$/);
        continue;
      }
      expect(query, query).toMatch(/\b(station_)?id\s+IN\s+auth\.parameter\('station_ids'\)/);
    }
  });

  it('INV-06 a phone counts blind: no books figure, and only its counter’s own figures', () => {
    const queries = streamQueries();
    const of = (table: string) =>
      queries.filter((query) => new RegExp(`\\bFROM ${table}\\b`).test(query));
    expect(of('stock_count_items')).toHaveLength(1);
    expect(of('stock_count_items')[0]).not.toMatch(/start_on_hand_milli/);
    expect(of('stock_count_lines')).toEqual([]);
    expect(of('stock_ledger')).toEqual([]);
    expect(of('stock_count_entries')).toHaveLength(1);
    expect(of('stock_count_entries')[0]).toMatch(
      /AND counted_by = auth\.parameter\('user_id'\) AND count_id IN \(SELECT id FROM stock_counts .* AND status = 'open'\)$/,
    );
  });

  it('INV-07 a phone gets its station’s write-offs waiting for approval, never their value', () => {
    const queries = streamQueries().filter((query) => /\bFROM stock_write_offs\b/.test(query));
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatch(/AND status = 'pending_approval'$/);
    expect(queries[0]).not.toMatch(/value_kobo|limit_kobo|unit_cost|decided/);
    expect(streamQueries().filter((query) => /\bstock_adjustment_settings\b/.test(query))).toEqual(
      [],
    );
  });

  it('INV-10 a phone gets goods on the way to and from its station, never their cost', () => {
    const queries = streamQueries();
    const of = (table: string) =>
      queries.filter((query) => /\bFROM\s+(\w+)/i.exec(query)?.[1] === table);
    expect(of('stock_transfers')).toHaveLength(2);
    expect(of('stock_transfer_lines')).toHaveLength(2);
    for (const query of [...of('stock_transfers'), ...of('stock_transfer_lines')]) {
      expect(query).toMatch(/AND status = 'sent'\)?$/);
      expect(query).not.toMatch(/cost|average|millikobo/);
    }
    // Arrivals go up from the phone; none come down, and no ledger.
    expect(of('stock_transfer_arrivals')).toEqual([]);
    expect(of('stock_transfer_arrival_lines')).toEqual([]);
    expect(of('stock_ledger')).toEqual([]);
  });

  it('INV-04 INV-05 a phone gets its station’s receipts waiting for approval, with or without an order', () => {
    const queries = streamQueries();
    const of = (table: string) =>
      queries.filter((query) => new RegExp(`\\bFROM ${table}\\b`).test(query));
    expect(
      of('goods_receipts').filter((query) =>
        /AND station_id IN auth\.parameter\('station_ids'\) AND status = 'pending_approval'$/.test(
          query,
        ),
      ),
    ).toHaveLength(1);
    expect(
      of('goods_receipt_lines').filter((query) =>
        /AND receipt_id IN \(SELECT id FROM goods_receipts WHERE .* AND status = 'pending_approval'\)$/.test(
          query,
        ),
      ),
    ).toHaveLength(1);
    // Costs typed on the phone come back to it; averages and the ledger never do.
    expect(of('goods_receipts').join(' ')).not.toMatch(/average|ledger/);
  });
});

describe('NFR-02 two phones at one station, each 8 hours without a connection', () => {
  const MINUTE = 60_000;
  const first = testNow() - 9 * 60 * MINUTE;
  /** One working day, whatever the hour the test runs at. */
  const start = first + minutesIntoOneDay(first, 0, 8 * 60) * MINUTE;
  const at = (minute: number) => start + minute * MINUTE;
  const day = tradingDayOf(new Date(at(8 * 60)), '06:00');

  /** A business whose attendant and manager each work 8 hours on a phone of their own: a shift and a till. */
  async function business() {
    const world = await createWorld(adminUrl, { label: 'two-phones' });
    const secret = `secret-${randomUUID()}`;
    const second = randomUUID();
    const sql = <T extends object>(text: string, values: unknown[]) =>
      withClient(adminUrl, async (admin) => (await admin.query<T>(text, values)).rows);
    await sql(
      'INSERT INTO devices (id, tenant_id, station_id, name, secret_hash) VALUES ($1, $2, $3, $4, $5)',
      [second, world.tenantId, world.stationId, 'Second phone', sha256(secret)],
    );
    for (const [person, role] of [
      [world.attendant, 'mart_cashier'],
      [world.manager, 'mart_cashier'],
      [world.manager, 'pump_attendant'],
    ] as const)
      await sql(
        `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
         VALUES ($1, $2, $3, $4, now() - interval '30 days')`,
        [world.tenantId, person.membershipId, role, world.stationId],
      );
    const owner = await signIn(baseUrl, world.owner.email, world.tenantId);
    const read = async <T>(path: string) => (await (await owner.get(path)).json()) as T;
    const made = async (path: string, body: object) => {
      const response = await owner.post(path, body);
      expect(response.status).toBe(201);
      return ((await response.json()) as { id: string }).id;
    };
    const { products } = await read<{ products: { id: string; presetKey: string }[] }>('/products');
    const pms = products.find((product) => product.presetKey === 'PMS')!.id;
    const station = `/stations/${world.stationId}`;
    const tankId = await made(`${station}/tanks`, {
      name: 'Tank 1',
      productId: pms,
      capacityMilli: '33000000',
    });
    await made(`${station}/pumps`, {
      name: 'Pump 1',
      nozzles: [
        { name: 'A', tankId, startingMeter: '1000' },
        { name: 'B', tankId, startingMeter: '2000' },
      ],
    });
    const { pumps } = await read<{ pumps: { nozzles: { id: string; name: string }[] }[] }>(station);
    const water = await made('/catalogue', {
      name: 'Eva water 75cl',
      unit: 'bottle',
      vatStatus: 'standard',
    });
    await sql(
      `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
       VALUES ($1, $2, 95000, $4, $5), ($1, $3, 107500, $4, $5)`,
      [world.tenantId, pms, water, new Date(start - 86_400_000), world.owner.userId],
    );
    const codes = await sql<{ id: string; station: string; device: number }>(
      `SELECT d.id, s.code AS station, d.code AS device
         FROM devices d JOIN stations s ON s.id = d.station_id WHERE d.tenant_id = $1`,
      [world.tenantId],
    );

    /** What one phone recorded in its 8 hours: 10 litres and a bottle an hour, then both counted. */
    const queue = (
      deviceId: string,
      person: World['attendant'],
      nozzle: string,
      opening: number,
      offset: number,
    ) => {
      const nozzleId = pumps[0]!.nozzles.find((each) => each.name === nozzle)!.id;
      const { station: stationCode, device } = codes.find((each) => each.id === deviceId)!;
      const entries: SyncUploadEntry[] = [];
      const put = (table: string, minute: number, data: Record<string, unknown>) => {
        const made = at(minute + offset);
        const id = uuidv7(made, randomBytes(10));
        const createdAt = new Date(made).toISOString();
        entries.push(entry(world, { table, id, data, createdAt, createdBy: person.userId }));
        return id;
      };
      const shiftId = put('shifts', 0, {
        attendant_id: person.userId,
        mode: 'per_transaction',
        nozzles: JSON.stringify([
          { nozzle_id: nozzleId, opening_meter: `${opening}`, previous_meter: `${opening}` },
        ]),
      });
      const tillId = put('till_sessions', 1, {
        cashier_id: person.userId,
        opening_float_kobo: '500000',
      });
      for (let hour = 0; hour < 7; hour++) {
        put('fuel_sales', hour * 60 + 10, {
          shift_id: shiftId,
          nozzle_id: nozzleId,
          entered_as: 'litres',
          quantity_milli: '10000',
          unit_price_kobo: '95000',
          amount_kobo: '950000',
          method: 'cash',
        });
        put('mart_sales', hour * 60 + 20, {
          till_session_id: tillId,
          receipt_no: `${stationCode}-${device}-${hour + 1}`,
          receipt_seq: hour + 1,
          sale_discount_kobo: '0',
          total_kobo: '107500',
          lines: JSON.stringify([
            {
              id: randomUUID(),
              product_id: water,
              unit_id: null,
              quantity_milli: '1000',
              unit_price_kobo: '107500',
              price_source: 'retail',
              line_discount_kobo: '0',
            },
          ]),
          payments: JSON.stringify([
            {
              id: randomUUID(),
              method: 'cash',
              amount_kobo: '107500',
              tendered_kobo: '107500',
              reference: null,
            },
          ]),
        });
      }
      put('till_closings', 470, {
        till_session_id: tillId,
        attempt: 1,
        declared_cash_kobo: String(500_000 + 7 * 107_500),
      });
      put('shift_closings', 471, {
        shift_id: shiftId,
        nozzles: JSON.stringify([{ nozzle_id: nozzleId, closing_meter: `${opening + 70}` }]),
        declared_cash_kobo: '6650000',
        expected_cash_kobo: '6650000',
      });
      return entries;
    };
    const one = {
      api: await deviceClient(baseUrl, world, world.attendant),
      entries: queue(world.device.id, world.attendant, 'A', 1000, 0),
    };
    const device = { id: second, secret, credential: `${world.tenantId}.${second}.${secret}` };
    const two = {
      api: await deviceClient(baseUrl, { ...world, device }, world.manager),
      entries: queue(second, world.manager, 'B', 2000, 3),
    };

    /** Every record the server has, without its ids, and what the owner sees of the day. */
    const result = async () => {
      const list = (text: string) => sql<Record<string, unknown>>(text, [world.tenantId]);
      const seen = `tradingDay=${day}`;
      const { totals, figures } = await read<Overview>(`/overview?${seen}`);
      const mix = await read<ReportDocument>(
        `/reports/payment-mix?stationId=${world.stationId}&from=${day}&to=${day}`,
      );
      return {
        shifts: await list(
          `SELECT status, opened_at, trading_day::text FROM shifts WHERE tenant_id = $1 ORDER BY opened_at`,
        ),
        fuel: await list(
          `SELECT sold_at, quantity_milli, amount_kobo FROM fuel_sales WHERE tenant_id = $1 ORDER BY sold_at`,
        ),
        counts: await list(
          `SELECT declared_at, attempt, expected_sales_kobo, expected_cash_kobo, variance_kobo, band
             FROM shift_declarations WHERE tenant_id = $1 ORDER BY declared_at`,
        ),
        shop: await list(
          `SELECT sold_at, receipt_seq, total_kobo, vat_kobo FROM mart_sales WHERE tenant_id = $1 ORDER BY sold_at`,
        ),
        tills: await list(
          `SELECT closed_at, expected_cash_kobo, variance_kobo, band FROM till_closings WHERE tenant_id = $1 ORDER BY closed_at`,
        ),
        stock: await list(`SELECT on_hand_milli FROM stock_positions WHERE tenant_id = $1`),
        fuels: totals.fuels.map(({ soldMilli }) => soldMilli),
        paid: totals.paid,
        sales: totals.salesKobo,
        figures,
        mix: mix.totals,
      };
    };
    return { one, two, result };
  }

  it('NFR-02 both phones sync in either order, and every record and total is there once, the same', async () => {
    const results = [];
    for (const order of [
      ['one', 'two'],
      ['two', 'one'],
    ] as const) {
      const made = await business();
      for (const phone of order) {
        const { api, entries } = made[phone];
        const { body } = await upload(api, entries);
        expect(body.results).toEqual(entries.map(({ opId }) => ({ opId, status: 'applied' })));
      }
      results.push(await made.result());
    }
    const [oneFirst, twoFirst] = results;
    expect(twoFirst).toEqual(oneFirst);
    expect(oneFirst!.fuel).toHaveLength(14);
    expect(oneFirst!.shop).toHaveLength(14);
    // 140 litres at ₦950, and 14 bottles at ₦1,075.
    expect(oneFirst).toMatchObject({
      fuels: ['140000'],
      sales: '13300000',
      stock: [{ on_hand_milli: '-14000' }],
      figures: { shopKobo: '1505000', cashDifferenceKobo: '0' },
      shifts: [{ status: 'closed' }, { status: 'closed' }],
    });
  });
});
