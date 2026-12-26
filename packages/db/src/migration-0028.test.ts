import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkRls } from './rls-check.js';
import { createTestDatabase, withClient, type TestDatabase } from './testing/index.js';

// Migration 0028 numbers the devices a database already has (POS-08). It runs as app_owner, which
// FORCE ROW LEVEL SECURITY filters like any other role, so the numbering must lift FORCE for itself.
// CI starts from an empty database, where the bug cannot show: these tests put devices back first.

let database: TestDatabase;
/** The statements of 0028 from the numbering to SET NOT NULL, as db:migrate runs them. */
let numbering: string[];

const tenants = [randomUUID(), randomUUID()];

beforeAll(async () => {
  database = await createTestDatabase();
  const sql = await readFile(new URL('../migrations/0028_mart_till.sql', import.meta.url), 'utf8');
  const start = sql.indexOf('ALTER TABLE devices NO FORCE ROW LEVEL SECURITY;');
  const end = sql.indexOf('ALTER TABLE devices ALTER COLUMN code SET NOT NULL;');
  expect(start).toBeGreaterThan(0);
  numbering = sql
    .slice(start, end + 'ALTER TABLE devices ALTER COLUMN code SET NOT NULL;'.length)
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean);
});
afterAll(() => database?.drop());

/** Puts devices back as they were before 0028's numbering: no code yet. Foreign keys off. */
beforeEach(async () => {
  await withClient(database.adminUrl, async (c) => {
    await c.query(`SET session_replication_role = replica`);
    await c.query(`TRUNCATE devices CASCADE`);
    // 0028 makes this trigger after the numbering, so it is not there yet.
    await c.query(`DROP TRIGGER IF EXISTS devices_code ON devices`);
    await c.query(`ALTER TABLE devices ALTER COLUMN code DROP NOT NULL`);
    for (const [index, tenantId] of [tenants[0], tenants[0], tenants[1]].entries()) {
      await c.query(
        `INSERT INTO devices (tenant_id, station_id, name, secret_hash, created_at, code)
         VALUES ($1, $2, $3, 'x', now() - make_interval(mins => $4), NULL)`,
        [tenantId, randomUUID(), `Phone ${index}`, 10 - index],
      );
    }
  });
});

/** Runs statements as app_owner in one transaction, as the migrator does. */
const runAsOwner = (statements: string[]) =>
  withClient(database.ownerUrl, async (c) => {
    await c.query('BEGIN');
    try {
      for (const statement of statements) await c.query(statement);
      await c.query('COMMIT');
    } catch (error) {
      await c.query('ROLLBACK');
      throw error;
    }
  });

describe('migration 0028', () => {
  it('POS-08 numbers the devices a database already has, in the order they were registered', async () => {
    await runAsOwner(numbering);

    const { rows } = await withClient(database.adminUrl, (c) =>
      c.query<{ tenant_id: string; name: string; code: number }>(
        `SELECT tenant_id, name, code FROM devices ORDER BY tenant_id, code`,
      ),
    );
    const codes = (tenantId: string | undefined) =>
      rows.filter((row) => row.tenant_id === tenantId).map((row) => [row.name, row.code]);
    expect(codes(tenants[0])).toEqual([
      ['Phone 0', 1],
      ['Phone 1', 2],
    ]);
    expect(codes(tenants[1])).toEqual([['Phone 2', 1]]);
  });

  it('PLT-02 puts FORCE ROW LEVEL SECURITY back on devices after the numbering', async () => {
    await runAsOwner(numbering);

    const { rows } = await withClient(database.adminUrl, (c) =>
      c.query<{ forced: boolean }>(
        `SELECT relforcerowsecurity AS forced FROM pg_class WHERE relname = 'devices'`,
      ),
    );
    expect(rows[0]?.forced).toBe(true);
    expect(await withClient(database.ownerUrl, (c) => checkRls(c))).toEqual([]);
  });

  it('POS-08 without lifting FORCE, the numbering sees no device and the migration stops', async () => {
    const withoutLift = numbering.filter(
      (statement) => !/FORCE ROW LEVEL SECURITY;$/.test(statement),
    );
    expect(withoutLift).toHaveLength(numbering.length - 2);

    await expect(runAsOwner(withoutLift)).rejects.toThrow(/contains null values/);
  });
});
