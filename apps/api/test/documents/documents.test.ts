// NFR-22, SHF-01, SHF-13 (P1.4): photos of shift records, through the file store and Postgres with RLS on.
import { randomBytes, randomUUID } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  DOCUMENT_TYPE_VALUES,
  PHOTO_MAX_BYTES,
  PHOTO_TYPE,
  type DocumentList,
  type DocumentUpload,
} from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import {
  DOCUMENT_TYPES,
  MAX_PHOTO_BYTES,
  PHOTO_CONTENT_TYPE,
  tradingDayOf,
  uuidv7,
} from '@dip-ledger/domain';
import {
  bootApp,
  createWorld,
  deviceClient,
  signIn,
  type ApiClient,
  type World,
} from '../support/world.js';
import { ROUTES } from '../tenancy/routes.js';

let app: INestApplication;
let baseUrl: string;
let adminUrl: string;
let world: World;
let owner: ApiClient;
let managerWeb: ApiClient;
let attendant: ApiClient;
let nozzleA: string;
let tankId: string;

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  adminUrl = inject('testDatabase').adminUrl;
});
afterAll(() => app?.close());

beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  managerWeb = await signIn(baseUrl, world.manager.email, world.tenantId);
  attendant = await deviceClient(baseUrl, world, world.attendant);
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  const pms = products.find((product) => product.presetKey === 'PMS')!.id;
  tankId = await made(`/stations/${world.stationId}/tanks`, {
    name: 'Tank 1',
    productId: pms,
    capacityMilli: '33000000',
  });
  await made(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [{ name: 'A', tankId, startingMeter: '1000' }],
  });
  const station = await read<{ pumps: { nozzles: { id: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzleA = station.pumps[0]!.nozzles[0]!.id;
  // SHF-01: no shift opens on a product with no price.
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 95000, $3, $4)`,
    [world.tenantId, pms, new Date(Date.now() - 86_400_000), world.owner.userId],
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

/** The attendant opens a shift on nozzle A from the station's device. */
async function openShift(): Promise<string> {
  const id = uuidv7(Date.now(), randomBytes(10));
  const response = await attendant.post('/sync/upload', {
    entries: [
      {
        opId: randomBytes(8).toString('hex'),
        op: 'PUT',
        table: 'shifts',
        id,
        data: {
          attendant_id: world.attendant.userId,
          mode: 'per_transaction',
          nozzles: JSON.stringify([
            { nozzle_id: nozzleA, opening_meter: '1000', previous_meter: '1000' },
          ]),
        },
        createdAt: new Date().toISOString(),
        createdBy: world.attendant.userId,
      },
    ],
  });
  expect((await read<{ results: { status: string }[] }>(response)).results[0]).toMatchObject({
    status: 'applied',
  });
  return id;
}

/** A manager enters POS 1's total for the station's day; its id is what a slip photo belongs to. */
async function terminalTotal(): Promise<string> {
  const response = await managerWeb.post('/shifts/terminal-totals', {
    stationId: world.stationId,
    shiftId: null,
    // A day that has started whatever the station's day start: yesterday.
    tradingDay: tradingDayOf(new Date(Date.now() - 86_400_000), '00:00'),
    label: 'POS 1',
    totalKobo: '500000',
  });
  expect(response.status).toBe(200);
  return (await read<{ id: string }>(response)).id;
}

const slip = (entityId: string, bytes: Uint8Array = JPEG, id = randomUUID()) => ({
  id,
  docType: 'terminal_summary',
  entityId,
  nozzleId: null,
  contentType: 'image/jpeg',
  sizeBytes: bytes.length,
});
const meter = (shiftId: string, nozzleId = nozzleA) => ({
  id: randomUUID(),
  docType: 'meter_photo',
  entityId: shiftId,
  nozzleId,
  contentType: 'image/jpeg',
  sizeBytes: JPEG.length,
});

/** Asks for the link, sends the bytes, and says they are stored. */
async function send(api: ApiClient, input: object, bytes: Uint8Array = JPEG) {
  const asked = await api.post('/documents/uploads', input);
  expect(asked.status).toBe(200);
  const answer = await read<DocumentUpload>(asked);
  if (answer.status === 'upload') {
    const put = await fetch(answer.uploadUrl, {
      method: 'PUT',
      headers: answer.headers,
      body: Buffer.from(bytes),
    });
    expect(put.status).toBe(200);
  }
  return api.post('/documents/stored', input);
}

describe('NFR-22 photos of shift records', () => {
  it('NFR-22 the contracts and the domain agree on the photo types and limits', () => {
    expect([...DOCUMENT_TYPE_VALUES]).toEqual([...DOCUMENT_TYPES]);
    expect(PHOTO_MAX_BYTES).toBe(MAX_PHOTO_BYTES);
    expect(PHOTO_TYPE).toBe(PHOTO_CONTENT_TYPE);
  });

  it('SHF-13 NFR-22 keeps a slip photo under the tenant prefix, counted, audited and opened by a short-lived link', async () => {
    const totalId = await terminalTotal();
    const input = slip(totalId);
    expect((await send(managerWeb, input)).status).toBe(204);

    const [row] = await rows<{ object_path: string; size_bytes: string; station_id: string }>(
      'SELECT object_path, size_bytes::text, station_id FROM documents WHERE tenant_id = $1',
    );
    expect(row).toEqual({
      object_path: `documents/terminal_summary/${totalId}/${input.id}.jpg`,
      size_bytes: String(JPEG.length),
      station_id: world.stationId,
    });
    expect(
      await rows(
        `SELECT 1 FROM audit_log WHERE tenant_id = $1 AND action = 'document.store' AND entity_id = $2`,
        [world.tenantId, totalId],
      ),
    ).toHaveLength(1);

    const list = await read<DocumentList>(
      await owner.get(`/documents?docType=terminal_summary&entityId=${totalId}`),
    );
    expect(list.documents).toHaveLength(1);
    expect(list.documents[0]).toMatchObject({ id: input.id, sizeBytes: String(JPEG.length) });
    expect(list.documents[0]!.url).toContain(`${world.tenantId}/documents/terminal_summary/`);
    expect(list.documents[0]!.url).toMatch(/X-Amz-Expires=300/);
    const opened = await fetch(list.documents[0]!.url);
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(JPEG);

    // Sent twice (a retry from the queue): kept once.
    const again = await managerWeb.post('/documents/uploads', input);
    expect(await read<DocumentUpload>(again)).toEqual({ status: 'stored' });
    expect((await managerWeb.post('/documents/stored', input)).status).toBe(204);
    expect(await rows('SELECT 1 FROM documents WHERE tenant_id = $1')).toHaveLength(1);
  });

  it('SHF-01 NFR-22 the attendant keeps the meter photo of their own shift, once the shift has arrived', async () => {
    const early = meter(randomUUID());
    expect((await attendant.post('/documents/uploads', early)).status).toBe(404);

    const shiftId = await openShift();
    expect((await send(attendant, meter(shiftId))).status).toBe(204);
    const list = await read<DocumentList>(
      await managerWeb.get(`/documents?docType=meter_photo&entityId=${shiftId}`),
    );
    expect(list.documents).toMatchObject([{ nozzleId: nozzleA, entityId: shiftId }]);

    // A nozzle the shift does not have is not its record.
    expect((await attendant.post('/documents/uploads', meter(shiftId, randomUUID()))).status).toBe(
      404,
    );
  });

  it('WET-01 NFR-22 keeps the photo of a dip for whoever records dips there, and not for an attendant', async () => {
    const dipId = randomUUID();
    const input = {
      id: randomUUID(),
      docType: 'dip_photo',
      entityId: dipId,
      nozzleId: null,
      contentType: 'image/jpeg',
      sizeBytes: JPEG.length,
    };
    // The dip has not arrived yet.
    expect((await managerWeb.post('/documents/uploads', input)).status).toBe(404);
    await rows(
      `INSERT INTO dips (id, tenant_id, station_id, tank_id, purpose, dip_mm, volume_milli, dipped_at,
         trading_day, created_by)
       VALUES ($2, $1, $3, $4, 'opening', 1000, 9000000, now(), current_date, $5)`,
      [world.tenantId, dipId, world.stationId, tankId, world.manager.userId],
    );
    // An attendant does not record dips (tank.dip.record), so the dip is not theirs to add to.
    expect((await attendant.post('/documents/uploads', input)).status).toBe(404);
    expect((await send(managerWeb, input)).status).toBe(204);
    const [row] = await rows<{ entity_type: string; object_path: string }>(
      `SELECT entity_type, object_path FROM documents WHERE tenant_id = $1 AND doc_type = 'dip_photo'`,
    );
    expect(row).toEqual({
      entity_type: 'dip',
      object_path: `documents/dip_photo/${dipId}/${input.id}.jpg`,
    });
    // A dip photo names no nozzle.
    expect(
      (
        await managerWeb.post('/documents/uploads', {
          ...input,
          id: randomUUID(),
          nozzleId: nozzleA,
        })
      ).status,
    ).toBe(400);
  });

  it('SHF-13 an attendant cannot add a terminal slip photo', async () => {
    const totalId = await terminalTotal();
    expect([403, 404]).toContain(
      (await attendant.post('/documents/uploads', slip(totalId))).status,
    );
  });

  it('NFR-22 keeps only the JPEG that was checked, and says when it has not arrived', async () => {
    const totalId = await terminalTotal();
    const notSent = slip(totalId);
    const missing = await managerWeb.post('/documents/stored', notSent);
    expect(missing.status).toBe(400);
    expect(await read<{ code: string }>(missing)).toMatchObject({ code: 'NOT_UPLOADED' });

    const png = slip(totalId, PNG);
    const refused = await send(managerWeb, png, PNG);
    expect(refused.status).toBe(400);
    expect((await read<{ message: string }>(refused)).message).toMatch(/JPEG/);

    // The link is signed for the size that was checked: another size is refused by storage.
    const sized = slip(totalId);
    const answer = await read<
      DocumentUpload & { uploadUrl: string; headers: Record<string, string> }
    >(await managerWeb.post('/documents/uploads', sized));
    const bigger = await fetch(answer.uploadUrl, {
      method: 'PUT',
      headers: answer.headers,
      body: Buffer.from(new Uint8Array(JPEG.length + 5).fill(0xff)),
    });
    expect(bigger.ok).toBe(false);
    expect((await managerWeb.post('/documents/stored', sized)).status).toBe(400);
    expect(await rows('SELECT 1 FROM documents WHERE tenant_id = $1')).toHaveLength(0);

    // One photo id cannot serve two records.
    const kept = slip(totalId);
    expect((await send(managerWeb, kept)).status).toBe(204);
    const reused = await managerWeb.post('/documents/uploads', {
      ...meter(await openShift()),
      id: kept.id,
    });
    expect(reused.status).toBe(409);
  });

  it('NFR-22 BR-SUB-04 refuses a photo when the plan’s storage is full, and the record stays saved', async () => {
    const totalId = await terminalTotal();
    // Growth keeps 25 GB: fill it with one file as if it had been kept before.
    await rows(
      `INSERT INTO documents (id, tenant_id, station_id, doc_type, entity_type, entity_id, object_path,
         content_type, size_bytes, created_by)
       VALUES ($2, $1, $3, 'terminal_summary', 'terminal_total', $4, $5, 'image/jpeg', 25000000000, $6)`,
      [
        world.tenantId,
        randomUUID(),
        world.stationId,
        totalId,
        `documents/terminal_summary/${totalId}/full.jpg`,
        world.manager.userId,
      ],
    );
    const refused = await managerWeb.post('/documents/uploads', slip(totalId));
    expect(refused.status).toBe(403);
    expect(await read<{ code: string; message: string }>(refused)).toMatchObject({
      code: 'PLAN_LIMIT_REACHED',
      message: expect.stringMatching(/record itself is saved/),
    });
    expect(
      await rows('SELECT 1 FROM terminal_totals WHERE tenant_id = $1 AND id = $2', [
        world.tenantId,
        totalId,
      ]),
    ).toHaveLength(1);
  });

  it('NFR-22 a kept photo is never changed or removed (append-only)', async () => {
    const totalId = await terminalTotal();
    expect((await send(managerWeb, slip(totalId))).status).toBe(204);
    const asApp = (text: string) =>
      withClient(inject('testDatabase').appUrl, async (db) => {
        await db.query('BEGIN');
        try {
          await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [world.tenantId]);
          return await db.query(text);
        } finally {
          await db.query('ROLLBACK');
        }
      });
    await expect(asApp(`UPDATE documents SET size_bytes = 1`)).rejects.toMatchObject({
      code: '42501',
    });
    await expect(asApp(`DELETE FROM documents`)).rejects.toMatchObject({ code: '42501' });
  });

  it('NFR-22 no route and no job takes a photo out of the store: only the files of exports, and of erased samples, are deleted', () => {
    // ROUTES is every route the API serves (PLT-01).
    expect(Object.keys(ROUTES).filter((route) => /^DELETE .*(document|photo)/.test(route))).toEqual(
      [],
    );
    const src = fileURLToPath(new URL('../../src/', import.meta.url));
    const calls = globSync('**/*.ts', { cwd: src }).flatMap((file) =>
      [
        ...readFileSync(src + file, 'utf8').matchAll(
          /storage\.remove\w*\(.*|new DeleteObject.*|new PutBucketLifecycle.*/g,
        ),
      ].map(([call]) => `${file}: ${call}`),
    );
    expect(calls.sort()).toEqual([
      // NFR-08 (ADR 0029): the file it made itself, after 7 days or when it broke half way.
      'business-export/business-exporter.ts: storage.remove(tenantId, businessExportPath(exportId));',
      'business-export/business-exporter.ts: storage.remove(tenantId, businessExportPath(id));',
      // ONB-05 (ADR 0034): a business made of sample data, once it is gone. Never a real one: sample.test.ts.
      'onboarding/sample/sample-eraser.worker.ts: storage.removeAll(sampleId);',
      'reports/report-exporter.ts: storage.remove(tenantId, exportPath(id, format));',
      'reports/report-exporter.ts: storage.remove(tenantId, exportPath(row.id, row.format));',
      'storage/storage.service.ts: new DeleteObjectCommand({ Bucket: this.config.bucket, Key }));',
      'storage/storage.service.ts: new DeleteObjectCommand({ Bucket: this.config.bucket, Key: this.objectKey(tenantId, path) }),',
    ]);
    const store = new URL('../../../../infra/file-store/start.mjs', import.meta.url);
    expect(readFileSync(store, 'utf8')).not.toMatch(
      /ttl|expir|lifecycle|fs\.rm|volume\.(delete|fsck)|bucket\.delete|s3\.clean/i,
    );
  });

  it('NFR-22 refuses a photo above the limit before any upload', async () => {
    const totalId = await terminalTotal();
    const response = await managerWeb.post('/documents/uploads', {
      ...slip(totalId),
      sizeBytes: PHOTO_MAX_BYTES + 1,
    });
    expect(response.status).toBe(400);
  });
});
