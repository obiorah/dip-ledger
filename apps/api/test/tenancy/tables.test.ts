// PLT-01 / PLT-02 cross-tenant suite for tables. Two tenants, every tenant table, as app_user.
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTenantDatabase, NON_TENANT_TABLES, type TenantDatabase } from '@dip-ledger/db';
import { withClient } from '@dip-ledger/db/testing';
import { AppModule } from '../../src/app.module.js';
import { isolationFailures, type BatteryContext } from './battery.js';
import { createRefs, TABLE_FIXTURES, type TableFixture, type TenantRefs } from './fixtures.js';

const urls = inject('testDatabase');
let db: TenantDatabase;
let ctx: BatteryContext;

beforeAll(async () => {
  db = createTenantDatabase(urls.appUrl);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const refs: Record<string, TenantRefs> = {};
  await withClient(urls.adminUrl, async (admin) => {
    for (const id of [tenantA, tenantB]) {
      const values = TABLE_FIXTURES.tenants!.values(id, undefined);
      await admin.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [values.id, values.name]);
      refs[id] = await createRefs(admin, id);
    }
  });
  ctx = { db, appUrl: urls.appUrl, adminUrl: urls.adminUrl, tenantA, tenantB, refs };
});

afterAll(() => db?.close());

describe('every tenant table', () => {
  it('PLT-01 has a cross-tenant fixture for every table in the migrated schema', async () => {
    const tables = await withClient(urls.ownerUrl, async (owner) => {
      const result = await owner.query<{ name: string }>(
        `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition`,
      );
      return result.rows.map((row) => row.name).filter((name) => !NON_TENANT_TABLES.has(name));
    });
    expect(tables.sort()).toEqual(Object.keys(TABLE_FIXTURES).sort());
  });

  // Tenants go first: the other tables' fixture rows reference them.
  for (const [table, fixture] of Object.entries(TABLE_FIXTURES)) {
    it(`PLT-01 ${table}: each tenant reads and writes only its own rows`, async () => {
      expect(await isolationFailures(ctx, { schema: 'public', name: table }, fixture)).toEqual([]);
    });
  }
});

describe('the battery itself', () => {
  // Probe tables in their own schema, so they never count as part of the migrated schema.
  const probe: TableFixture = {
    column: 'tenant_id',
    values: (tenantId) => ({ tenant_id: tenantId, label: 'probe' }),
  };

  beforeAll(() =>
    withClient(urls.ownerUrl, async (owner) => {
      await owner.query(`
        CREATE SCHEMA tenancy_probe;
        GRANT USAGE ON SCHEMA tenancy_probe TO app_user;
        CREATE TABLE tenancy_probe.isolated (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id uuid NOT NULL REFERENCES tenants (id),
          label text NOT NULL);
        SELECT app_private.enable_tenant_rls('tenancy_probe.isolated');
        CREATE TABLE tenancy_probe.no_rls (LIKE tenancy_probe.isolated INCLUDING DEFAULTS);
        CREATE TABLE tenancy_probe.extra_policy (LIKE tenancy_probe.isolated INCLUDING DEFAULTS);
        SELECT app_private.enable_tenant_rls('tenancy_probe.extra_policy');
        CREATE POLICY everyone_reads ON tenancy_probe.extra_policy FOR SELECT USING (true);`);
    }),
  );

  // `tenants` first: the probes refer to it. The real worker that queue.test.ts runs erases the sample of routes.test.ts
  // meanwhile: it holds `tenants` and then looks into the probes. The other way round the two wait for each other.
  afterAll(() =>
    withClient(urls.ownerUrl, async (owner) => {
      await owner.query('BEGIN');
      await owner.query('LOCK TABLE tenants IN ACCESS EXCLUSIVE MODE');
      await owner.query('DROP SCHEMA tenancy_probe CASCADE');
      await owner.query('COMMIT');
    }),
  );

  it('PLT-01 passes a table protected by enable_tenant_rls', async () => {
    expect(
      await isolationFailures(ctx, { schema: 'tenancy_probe', name: 'isolated' }, probe),
    ).toEqual([]);
  });

  it('PLT-01 catches a table without row-level security', async () => {
    const failures = await isolationFailures(
      ctx,
      { schema: 'tenancy_probe', name: 'no_rls' },
      probe,
    );
    expect(failures).toContain(
      `select: tenant ${ctx.tenantA.slice(0, 8)} sees ${ctx.tenantB.slice(0, 8)}'s rows`,
    );
    expect(failures).toContain('insert into another tenant: was allowed');
    expect(failures).toContain('no tenant context: rows are visible');
  });

  it('PLT-01 catches an extra policy that widens reads', async () => {
    const failures = await isolationFailures(
      ctx,
      { schema: 'tenancy_probe', name: 'extra_policy' },
      probe,
    );
    expect(failures).toContain(
      `select: tenant ${ctx.tenantA.slice(0, 8)} sees ${ctx.tenantB.slice(0, 8)}'s rows`,
    );
  });
});

describe('the application role', () => {
  it('PLT-02 the API role passes the safe-role check', async () => {
    await expect(db.assertSafeAppRole()).resolves.toBeUndefined();
  });

  it('PLT-02 the safe-role check rejects the migration owner and a superuser', async () => {
    for (const url of [urls.ownerUrl, urls.adminUrl]) {
      const other = createTenantDatabase(url, { max: 1 });
      try {
        await expect(other.assertSafeAppRole()).rejects.toThrow(/Unsafe database role/);
      } finally {
        await other.close();
      }
    }
  });

  it('PLT-02 the API refuses to start when DATABASE_URL can bypass RLS', async () => {
    const saved = process.env.DATABASE_URL;
    process.env.DATABASE_URL = urls.adminUrl;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
      const app = moduleRef.createNestApplication({ logger: false });
      await expect(app.init()).rejects.toThrow(/superuser/);
      await app.close().catch(() => undefined);
    } finally {
      process.env.DATABASE_URL = saved;
    }
  });

  it('PLT-01 withTenant refuses a missing or malformed tenant id', async () => {
    await expect(db.withTenant({ tenantId: '', userId: null }, async () => 1)).rejects.toThrow();
    await expect(
      db.withTenant({ tenantId: "x' OR true --", userId: null }, async () => 1),
    ).rejects.toThrow();
  });
});
