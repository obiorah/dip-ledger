// NFR-08 (ADR 0029): an owner takes the whole business out as one ZIP, and nothing else is in it.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { strFromU8, unzipSync, type Unzipped } from 'fflate';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';
import type {
  BusinessExport,
  BusinessExportAsked,
  BusinessExportFile,
} from '@dip-ledger/contracts';
import { withClient } from '@dip-ledger/db/testing';
import { parseCsv } from '@dip-ledger/domain';
import { BusinessExporter } from '../../src/business-export/business-exporter.js';
import {
  EXPORTED_TABLES,
  exportColumns,
  isExported,
  LEFT_OUT_TABLES,
} from '../../src/business-export/export-tables.js';
import { MailService } from '../../src/mail/mail.service.js';
import { StorageService } from '../../src/storage/storage.service.js';
import { JobsModule } from '../../src/worker.module.js';
import { bootApp, createWorld, signIn, type ApiClient, type World } from '../support/world.js';
import { insertRow } from '../tenancy/battery.js';
import { createRefs, TABLE_FIXTURES } from '../tenancy/fixtures.js';

const { adminUrl } = inject('testDatabase');
const DAY_MS = 86_400_000;
let app: INestApplication;
let worker: TestingModule;
let baseUrl: string;
let world: World;
let owner: ApiClient;
let exporter: BusinessExporter;

beforeAll(async () => {
  ({ app, baseUrl } = await bootApp());
  worker = await Test.createTestingModule({ imports: [JobsModule] }).compile();
  await worker.init();
  exporter = worker.get(BusinessExporter);
});
afterAll(async () => {
  await worker?.close();
  await app?.close();
});
beforeEach(async () => {
  world = await createWorld(adminUrl);
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  worker.get(MailService).sent.length = 0;
});

const json = async <T>(response: Response) => (await response.json()) as T;
const admin = <T extends object>(text: string, values: unknown[] = []) =>
  withClient(adminUrl, async (client) => (await client.query<T>(text, values)).rows);
const list = async (client = owner) =>
  json<BusinessExport[]>(await client.get('/business-exports'));
async function asked(client = owner) {
  const response = await client.post('/business-exports', {});
  expect(response.status).toBe(202);
  return (await json<BusinessExportAsked>(response)).id;
}
const make = (exportId: string, tenantId = world.tenantId) => exporter.make({ tenantId, exportId });
async function unzip(id: string): Promise<Unzipped> {
  const response = await owner.post(`/business-exports/${id}/file`, {});
  expect(response.status).toBe(200);
  const { url } = await json<BusinessExportFile>(response);
  return unzipSync(new Uint8Array(await (await fetch(url)).arrayBuffer()));
}
const rowsOf = (files: Unzipped, name: string) => {
  const [heading, ...rows] = parseCsv(strFromU8(files[`records/${name}.csv`]!));
  return rows.map((row) => Object.fromEntries(heading!.map((key, n) => [key, row[n]])));
};

it('NFR-08 every table with records of a business is in the export, or left out with a reason', async () => {
  const tables = await admin<{ name: string }>(
    `SELECT DISTINCT c.table_name AS name FROM information_schema.columns c
       JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
        AND (c.column_name = 'tenant_id' OR c.table_name = 'tenants')`,
  );
  expect([...Object.keys(EXPORTED_TABLES), ...Object.keys(LEFT_OUT_TABLES)].sort()).toEqual(
    tables.map(({ name }) => name).sort(),
  );
});

it('NFR-08 every whole number in the export has a unit, or is a count', async () => {
  const columns = await admin<{ table: string; name: string; type: string }>(
    `SELECT table_name AS table, column_name AS name, data_type AS type
       FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'bigint'`,
  );
  const bare = columns
    .filter(({ table, name }) => table in EXPORTED_TABLES && isExported(table, name))
    .filter(({ table, name, type }) => !exportColumns(table, name, type)[0]!.heading.includes('('))
    .map(({ table, name }) => `${table}.${name}`);
  expect(bare.sort()).toEqual([
    'audit_log.seq',
    'billing_invoices.number',
    'devices.clock_offset_ms',
    'documents.size_bytes',
    'station_licences.size_bytes',
  ]);
});

it('NFR-08 holds nothing of another business, and no password, PIN or key', async () => {
  const other = await createWorld(adminUrl);
  // A row in every table for both, as the cross-tenant suite makes them.
  await withClient(adminUrl, async (client) => {
    for (const { tenantId } of [world, other]) {
      const refs = await createRefs(client, tenantId);
      // These businesses have their subscription already.
      const { rows } = await client.query<{ id: string }>(
        'SELECT id FROM subscriptions WHERE tenant_id = $1',
        [tenantId],
      );
      refs.subscriptionId = rows[0]!.id;
      for (const [table, fixture] of Object.entries(TABLE_FIXTURES))
        if (table !== 'tenants' && (table in EXPORTED_TABLES || table in LEFT_OUT_TABLES))
          await insertRow(
            client,
            { schema: 'public', name: table },
            fixture.values(tenantId, refs),
          ).catch((error: Error) => {
            // createRefs has made the one row that may be there.
            if (!/duplicate key|ON CONFLICT/.test(error.message)) throw error;
          });
    }
  });
  const storage = worker.get(StorageService);
  const photo = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
  await storage.put(world.tenantId, 'deliveries/ours.jpg', photo, 'image/jpeg');
  await storage.put(other.tenantId, 'deliveries/theirs.jpg', photo, 'image/jpeg');
  await storage.put(world.tenantId, 'report-exports/old.pdf', photo, 'application/pdf');

  const id = await asked();
  await make(id);
  const files = await unzip(id);
  expect(Object.keys(files).filter((name) => name.startsWith('files/'))).toEqual([
    'files/deliveries/ours.jpg',
  ]);
  expect(files['files/deliveries/ours.jpg']).toEqual(photo);
  expect(Object.keys(files).filter((name) => name.startsWith('records/'))).toHaveLength(
    Object.keys(EXPORTED_TABLES).length,
  );
  const text = Object.entries(files)
    .filter(([name]) => !name.startsWith('files/'))
    .map(([, bytes]) => strFromU8(bytes))
    .join('\n');
  // The search below finds what is there.
  expect(text).toContain(world.stationId);
  expect(text).toContain(world.owner.email);

  const columns = await admin<{ table: string; name: string; type: string }>(
    `SELECT table_name AS table, column_name AS name, data_type AS type
       FROM information_schema.columns WHERE table_schema = 'public'`,
  );
  const scoped = columns.filter(({ name }) => name === 'tenant_id').map(({ table }) => table);
  const found: string[] = [];
  let looked = 0;
  for (const table of scoped) {
    const ids = columns.some((c) => c.table === table && c.name === 'id' && c.type === 'uuid');
    for (const { id: theirs } of ids
      ? await admin<{ id: string }>(`SELECT id FROM "${table}" WHERE tenant_id = $1`, [
          other.tenantId,
        ])
      : []) {
      looked++;
      if (text.includes(theirs)) found.push(`a row of another business in ${table}`);
    }
    for (const { name } of columns.filter(
      (c) => c.table === table && /hash|secret|token|encrypted|p256dh|^auth$/.test(c.name),
    ))
      for (const { value } of await admin<{ value: string }>(
        `SELECT DISTINCT "${name}"::text AS value FROM "${table}" WHERE length("${name}"::text) > 8`,
      )) {
        looked++;
        if (text.includes(value)) found.push(`${table}.${name}`);
      }
  }
  for (const { password } of await admin<{ password: string }>(
    'SELECT password FROM accounts WHERE password IS NOT NULL',
  ))
    if (text.includes(password)) found.push('accounts.password');
  expect(looked).toBeGreaterThan(150);
  expect(text).not.toContain(other.tenantId);
  expect(text).not.toContain(other.owner.email);
  expect(text).not.toContain(world.device.secret);
  expect(found).toEqual([]);
}, 60_000);

it('NFR-08 is readable: names beside ids, naira, Lagos time, and no cell that runs as a formula', async () => {
  const expense = randomUUID();
  await admin(
    `WITH category AS (INSERT INTO expense_categories (tenant_id, kind, name)
       VALUES ($1, 'operational', 'Diesel for the generator') RETURNING id)
     INSERT INTO expenses (id, tenant_id, station_id, category_id, amount_kobo, payee, source, spent_on,
       made_at, trading_day, limit_kobo, created_by)
     SELECT $2, $1, $3, id, 1234567, '=HYPERLINK("http://x")', 'card', '2026-12-20',
       '2026-12-20T23:30:00Z', '2026-12-20', 0, $4 FROM category`,
    [world.tenantId, expense, world.stationId, world.manager.userId],
  );
  const id = await asked();
  await make(id);
  const files = await unzip(id);
  const row = rowsOf(files, 'expenses').find((each) => each.Id === expense)!;
  expect(row).toMatchObject({
    'Amount (naira)': '12345.67',
    'Made at (Lagos time)': '2026-12-21 00:30:00',
    Payee: '\'=HYPERLINK("http://x")',
    'Spent on': '2026-12-20',
  });
  expect(row['Station name']).toBeTruthy();
  expect(row['Created by name']).toBeTruthy();
  expect(rowsOf(files, 'memberships').map((each) => each.Email)).toContain(world.owner.email);
  expect(strFromU8(files['README.txt']!)).toContain('records/expenses.csv');
});

it('NFR-08 only an owner asks, sees and fetches, on the web, and each time is in the audit log', async () => {
  const id = await asked();
  // Pressed again while it is made: the same file.
  expect(await asked()).toBe(id);
  expect((await owner.post(`/business-exports/${id}/file`, {})).status).toBe(409);
  await make(id);
  // A job that runs twice sends nothing twice.
  await make(id);
  const mail = worker.get(MailService).sent;
  expect(mail.map(({ to }) => to)).toEqual([world.owner.email]);
  expect(mail[0]!.text).toContain(`${process.env.APP_URL}/settings#all-records`);
  expect(mail[0]!.text).not.toContain('X-Amz');
  await unzip(id);

  const manager = await signIn(baseUrl, world.manager.email, world.tenantId);
  expect((await manager.get('/business-exports')).status).toBe(403);
  expect((await manager.post('/business-exports', {})).status).toBe(403);
  expect((await manager.post(`/business-exports/${id}/file`, {})).status).toBe(403);
  const log = await admin<{ action: string; user_id: string }>(
    `SELECT action, user_id FROM audit_log
      WHERE tenant_id = $1 AND action LIKE 'business.export%' ORDER BY seq`,
    [world.tenantId],
  );
  expect(log).toEqual([
    { action: 'business.export', user_id: world.owner.userId },
    { action: 'business.export.download', user_id: world.owner.userId },
  ]);
});

it('NFR-08 makes nothing for somebody who is no longer an owner', async () => {
  const id = await asked();
  await admin('UPDATE role_assignments SET revoked_at = now() WHERE membership_id = $1', [
    world.owner.membershipId,
  ]);
  await make(id);
  expect(await admin('SELECT status FROM business_exports WHERE id = $1', [id])).toEqual([
    { status: 'failed' },
  ]);
  expect(worker.get(MailService).sent).toEqual([]);
});

it('NFR-08 works while the account is read-only', async () => {
  world = await createWorld(adminUrl, { status: 'read_only' });
  owner = await signIn(baseUrl, world.owner.email, world.tenantId);
  const id = await asked();
  await make(id);
  expect(Object.keys(await unzip(id))).toContain('README.txt');
});

it('NFR-08 deletes the file after 7 days, and says so', async () => {
  const id = await asked();
  await make(id);
  expect(await list()).toMatchObject([{ id, status: 'ready' }]);
  const response = await owner.post(`/business-exports/${id}/file`, {});
  const { url } = await json<BusinessExportFile>(response);
  expect((await fetch(url)).status).toBe(200);
  await exporter.sweep(world.tenantId, new Date(Date.now() + 7 * DAY_MS + 1_000));
  expect((await fetch(url)).status).toBe(404);
  expect(await list()).toMatchObject([{ id, status: 'expired' }]);
  expect((await owner.post(`/business-exports/${id}/file`, {})).status).toBe(410);
});

it('NFR-08 a file that breaks half way is not kept, and is tried again', async () => {
  const storage = worker.get(StorageService);
  await storage.put(world.tenantId, 'deliveries/one.jpg', new Uint8Array([1, 2, 3]), 'image/jpeg');
  const real = storage.getStream.bind(storage);
  storage.getStream = () => Promise.reject(new Error('The store is away'));
  const id = await asked();
  try {
    await expect(make(id)).rejects.toThrow('The store is away');
  } finally {
    storage.getStream = real;
  }
  expect(await storage.size(world.tenantId, `business-exports/${id}.zip`)).toBeNull();
  expect(await list()).toMatchObject([{ status: 'pending' }]);
  await make(id);
  expect(await list()).toMatchObject([{ status: 'ready' }]);
});
