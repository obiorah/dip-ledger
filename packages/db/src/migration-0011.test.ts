import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkRls } from './rls-check.js';
import { createTestDatabase, withClient, type TestDatabase } from './testing/index.js';

let database: TestDatabase;
let migration: string;

const tenantId = randomUUID();
const userId = randomUUID();

/** Runs the migration as app_owner, as db:migrate does. */
const migrateAgain = () => withClient(database.ownerUrl, (c) => c.query(migration));

/** Test setup as the superuser, with foreign keys off: only sync_uploads' contents matter here. */
async function addUpload(recordId: string, status = 'applied', op = 'PUT'): Promise<string> {
  const id = randomUUID();
  await withClient(database.adminUrl, async (c) => {
    await c.query(`SET session_replication_role = replica`);
    await c.query(
      `INSERT INTO sync_uploads (id, tenant_id, device_id, op_id, op, table_name, record_id, payload, client_created_at, status)
       VALUES ($1, $2, $3, $4, $5, 'notes', $6, '{}', now(), $7)`,
      [id, tenantId, randomUUID(), randomUUID(), op, recordId, status],
    );
  });
  return id;
}

const setMember = (active: boolean) =>
  withClient(database.adminUrl, (c) =>
    c.query(`UPDATE memberships SET deactivated_at = ${active ? 'NULL' : 'now()'}`),
  );

const indexExists = () =>
  withClient(database.ownerUrl, async (c) => {
    const { rowCount } = await c.query(
      `SELECT 1 FROM pg_indexes WHERE indexname = 'sync_uploads_record_put_key'`,
    );
    return rowCount === 1;
  });

beforeAll(async () => {
  database = await createTestDatabase();
  migration = await readFile(
    new URL('../migrations/0011_sync_uploads_record_put_key.sql', import.meta.url),
    'utf8',
  );
  await withClient(database.adminUrl, async (c) => {
    await c.query(`SET session_replication_role = replica`);
    await c.query(`INSERT INTO users (id, name, email) VALUES ($1, 'Test', 'test@example.com')`, [
      userId,
    ]);
    await c.query(`INSERT INTO memberships (tenant_id, user_id) VALUES ($1, $2)`, [
      tenantId,
      userId,
    ]);
  });
});
afterAll(() => database?.drop());

beforeEach(async () => {
  await withClient(database.adminUrl, (c) =>
    // Marks of uploads dealt with (0036) point at sync_uploads; they go too, past their append-only guard.
    c.query(
      `SET session_replication_role = replica; DROP INDEX IF EXISTS sync_uploads_record_put_key; TRUNCATE sync_uploads CASCADE`,
    ),
  );
  await setMember(true);
});

describe('migration 0011', () => {
  it('DEV-05 stops and lists every duplicate upload', async () => {
    const first = [await addUpload('r-1'), await addUpload('r-1', 'held')];
    const second = [await addUpload('r-2'), await addUpload('r-2')];
    await addUpload('r-3');

    const error = await migrateAgain().then(
      () => null,
      (reason: Error) => reason,
    );
    expect(error?.message).toContain('Migration 0011 stopped: 2 record(s)');
    expect(error?.message).toContain(`tenant ${tenantId}, notes record r-1: uploads`);
    for (const id of [...first, ...second]) expect(error?.message).toContain(id);
    expect(error?.message).not.toContain('r-3');
    expect(await indexExists()).toBe(false);
  });

  it('DEV-05 ignores refused uploads and later changes of the same record', async () => {
    await addUpload('r-1', 'rejected');
    await addUpload('r-1');
    await addUpload('r-1', 'applied', 'PATCH');

    await migrateAgain();
    expect(await indexExists()).toBe(true);
    expect(await withClient(database.ownerUrl, (c) => checkRls(c))).toEqual([]);
  });

  it('DEV-05 still stops with a clear message when the tenant has no active member', async () => {
    await addUpload('r-1');
    await addUpload('r-1');
    await setMember(false);

    await expect(migrateAgain()).rejects.toThrow(
      'Migration 0011 stopped: sync_uploads holds duplicate',
    );
    expect(await indexExists()).toBe(false);
  });
});
