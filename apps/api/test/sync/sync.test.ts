// DEV-02 only registered, non-revoked devices sync or upload; DEV-05 idempotent uploads; DEV-09
// refused uploads are kept with their reason. The PowerSync token and its signing key (ADR 0003).
import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { DEVICE_REVOKED, type SyncUploadEntry } from '@dip-ledger/contracts';
import { auditLog, type TenantTx } from '@dip-ledger/db';
import { withClient } from '@dip-ledger/db/testing';
import {
  SyncHandlerRegistry,
  SyncRejection,
  type SyncContext,
} from '../../src/sync/sync-handlers.js';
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
    await tx.insert(auditLog).values({
      tenantId: context.tenantId,
      userId: context.userId,
      deviceId: context.deviceId,
      stationId: context.stationId,
      action: `probe.${entry.opId}`,
      entityType: 'probe',
    });
    if (entry.data.reject)
      throw new SyncRejection('CLOSING_BELOW_OPENING', 'Closing is below opening');
  };
  registry.register('probe', { permission: 'fuel.sale.record', apply: probe });
  registry.register('probe_managers', { permission: 'device.revoke', apply: probe });
});

afterAll(() => app?.close());

let ops = 0;
function entry(overrides: Partial<SyncUploadEntry> = {}): SyncUploadEntry {
  return {
    opId: `op-${Date.now()}-${++ops}`,
    op: 'PUT',
    table: 'probe',
    id: `rec-${ops}`,
    data: {},
    createdAt: new Date().toISOString(),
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
      `SELECT action FROM audit_log WHERE tenant_id = $1 AND entity_type = 'probe'`,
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
    const body = (await response.json()) as { token: string; expiresAt: string; endpoint: string };
    expect(body.endpoint).toBe(process.env.SYNC_URL);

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
    expect((await upload(web, [entry()])).status).toBe(403);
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
    const before = entry({ createdAt: new Date(Date.now() - 2 * 3600_000).toISOString() });
    const after = entry({ createdAt: new Date(Date.now() - 1800_000).toISOString() });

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
    expect((await client(baseUrl).post('/sync/upload', { entries: [entry()] })).status).toBe(401);
    // A live device still needs a signed-in staff member: the credential alone is not enough.
    expect(
      (await credentialClient(world).post('/sync/upload', { entries: [entry()] })).status,
    ).toBe(401);
    await revoke(world);
    const wrong = credentialClient(world, `${world.tenantId}.${world.device.id}.not-the-secret`);
    expect((await wrong.post('/sync/upload', { entries: [entry()] })).status).toBe(401);
    expect(await journal(world)).toEqual([]);
  });
});

describe('uploads from a registered device (DEV-05, DEV-09)', () => {
  it('DEV-05 applies an uploaded change once, however often it is re-uploaded', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-once' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const change = entry();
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

  it('DEV-09 keeps a refused change with its reason, rolls back its writes and applies the rest of the batch', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-refused' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    const refused = entry({ data: { reject: true } });
    const unknown = entry({ table: 'no_such_table' });
    const forbidden = entry({ table: 'probe_managers' });
    const fine = entry();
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
    const change = entry({ table: 'probe_managers' });
    expect((await upload(device, [change])).body.results).toEqual([
      { opId: change.opId, status: 'applied' },
    ]);
  });

  it('DEV-02 refuses an upload that is not a list of changes', async () => {
    const world = await createWorld(adminUrl, { label: 'sync-invalid' });
    const device = await deviceClient(baseUrl, world, world.attendant);
    expect((await device.post('/sync/upload', { entries: [] })).status).toBe(400);
    expect((await device.post('/sync/upload', { entries: [{ opId: 'x' }] })).status).toBe(400);
  });
});

describe('sync config (DEV-08, ADR 0003)', () => {
  it('DEV-08 every sync stream filters on the token tenant', () => {
    const config = readFileSync(
      new URL('../../../../infra/powersync/sync-config.yaml', import.meta.url),
      'utf8',
    );
    const queries = [...config.matchAll(/^\s*(?:query|- ):?\s*(SELECT[^\n]*)$/gim)].map(
      (m) => m[1]!,
    );
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      expect(query, query).toMatch(
        /tenant_id\s*=\s*auth\.parameter\('tenant_id'\)|\bid\s*=\s*auth\.parameter\('tenant_id'\)/,
      );
    }
  });
});
