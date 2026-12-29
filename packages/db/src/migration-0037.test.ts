import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRESET_EXPENSE_CATEGORIES } from '@dip-ledger/domain';
import { createTestDatabase, withClient, type TestDatabase } from './testing/index.js';

// Migration 0037 gives every business the preset expense categories (EXP1-01): new ones by a trigger, the
// ones a database already has by a backfill. The backfill runs as app_owner, which FORCE ROW LEVEL SECURITY
// on tenants filters like any other role, so it must lift FORCE for itself. CI starts from an empty
// database, where that cannot show: this test puts a business back without its categories first.

let database: TestDatabase;
/** The statements of 0037 from lifting FORCE to putting it back, as db:migrate runs them. */
let backfill: string[];

beforeAll(async () => {
  database = await createTestDatabase();
  const sql = await readFile(new URL('../migrations/0037_expenses.sql', import.meta.url), 'utf8');
  const first = 'ALTER TABLE tenants NO FORCE ROW LEVEL SECURITY;';
  const last = 'ALTER TABLE tenants FORCE ROW LEVEL SECURITY;';
  const start = sql.indexOf(first);
  const end = sql.indexOf(last, start);
  expect(start).toBeGreaterThan(0);
  backfill = sql
    .slice(start, end + last.length)
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean);
});
afterAll(() => database?.drop());

const categoriesOf = (tenantId: string) =>
  withClient(database.adminUrl, async (c) => {
    const { rows } = await c.query<{ kind: string; name: string; preset_key: string }>(
      `SELECT kind, name, preset_key FROM expense_categories WHERE tenant_id = $1`,
      [tenantId],
    );
    return rows.sort((a, b) => a.preset_key.localeCompare(b.preset_key));
  });

const presets = [...PRESET_EXPENSE_CATEGORIES]
  .map((preset) => ({ kind: preset.kind, name: preset.name, preset_key: preset.key }))
  .sort((a, b) => a.preset_key.localeCompare(b.preset_key));

describe('migration 0037', () => {
  it('EXP1-01 a new business starts with the preset categories, as the domain names them', async () => {
    const tenantId = randomUUID();
    // As the seed and a sign-up make it: the app role, inside the new business's tenant context.
    await withClient(database.appUrl, async (c) => {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      await c.query(`INSERT INTO tenants (id, name) VALUES ($1, 'New business')`, [tenantId]);
      await c.query('COMMIT');
    });
    expect(await categoriesOf(tenantId)).toEqual(presets);
  });

  it('EXP1-01 PLT-02 gives a business the database already had its presets, and forces RLS again', async () => {
    const tenantId = randomUUID();
    // As before 0037: the trigger is skipped, so the business has no categories.
    await withClient(database.adminUrl, async (c) => {
      await c.query(`SET session_replication_role = replica`);
      await c.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Old business')`, [tenantId]);
    });
    expect(await categoriesOf(tenantId)).toEqual([]);

    await withClient(database.ownerUrl, async (c) => {
      await c.query('BEGIN');
      // In 0037 the backfill runs before expense_categories gets its RLS; replay it in that state.
      await c.query('ALTER TABLE expense_categories NO FORCE ROW LEVEL SECURITY');
      for (const statement of backfill) await c.query(statement);
      await c.query('ALTER TABLE expense_categories FORCE ROW LEVEL SECURITY');
      await c.query('COMMIT');
    });

    expect(await categoriesOf(tenantId)).toEqual(presets);
    const { rows } = await withClient(database.adminUrl, (c) =>
      c.query<{ forced: boolean }>(
        `SELECT relforcerowsecurity AS forced FROM pg_class WHERE relname = 'tenants'`,
      ),
    );
    expect(rows[0]?.forced).toBe(true);
  });
});
