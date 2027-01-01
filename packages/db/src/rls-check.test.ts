import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { migrateDatabase, REPLICATION_ROLE } from './migrate.js';
import { checkRls, expectedPolicyExpression } from './rls-check.js';
import { createTestDatabase, withClient, type TestDatabase } from './testing/index.js';

let database: TestDatabase;
const asOwner = (sqlText: string) => withClient(database.ownerUrl, (c) => c.query(sqlText));
const check = (appRole?: string) =>
  withClient(database.ownerUrl, (c) => checkRls(c, appRole ? { appRole } : {}));

beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

describe('check-rls', () => {
  it('PLT-01 passes the freshly migrated schema', async () => {
    expect(await check()).toEqual([]);
  });

  it('PLT-01 knows the exact expression enable_tenant_rls writes', async () => {
    const policy = await withClient(database.ownerUrl, async (c) => {
      const result = await c.query<{ qual: string; with_check: string }>(
        // The console's own policy (ADR 0031) is on this table too.
        `SELECT qual, with_check FROM pg_policies
          WHERE tablename = 'tenants' AND policyname = 'tenant_isolation'`,
      );
      return result.rows[0];
    });
    expect(policy).toEqual({
      qual: expectedPolicyExpression('id'),
      with_check: expectedPolicyExpression('id'),
    });
  });

  it('BR-NUM-01 no column of any table is floating point, and every amount, volume and quantity is a bigint', async () => {
    const columns = await withClient(database.ownerUrl, async (c) => {
      const result = await c.query<{ name: string; type: string }>(
        `SELECT format('%I.%I.%I', table_schema, table_name, column_name) AS name, data_type AS type
           FROM information_schema.columns
          WHERE table_schema NOT IN ('pg_catalog', 'information_schema')`,
      );
      return result.rows;
    });
    const inUnits = columns.filter(({ name }) => /_(kobo|ml|milli)$/.test(name));
    expect(inUnits.length).toBeGreaterThan(50);
    expect(inUnits.filter(({ type }) => type !== 'bigint')).toEqual([]);
    expect(
      columns.filter(({ type }) => ['real', 'double precision', 'money'].includes(type)),
    ).toEqual([]);
  });

  it('BR-NUM-04 every moment in any table is kept in UTC: no time without its zone', async () => {
    // drizzle: the migration tool's own list, which counts milliseconds.
    const times = await withClient(database.ownerUrl, async (c) => {
      const result = await c.query<{ name: string; type: string }>(
        `SELECT format('%I.%I.%I', table_schema, table_name, column_name) AS name, data_type AS type
           FROM information_schema.columns
          WHERE table_schema NOT IN ('pg_catalog', 'information_schema', 'drizzle')
            AND (data_type LIKE 'timestamp%' OR column_name LIKE '%\\_at')`,
      );
      return result.rows;
    });
    expect(times.length).toBeGreaterThan(50);
    expect(times.filter(({ type }) => type !== 'timestamp with time zone')).toEqual([]);
  });

  describe('fails CI on', () => {
    // Each case builds its bad table in a scratch schema that is dropped afterwards.
    beforeAll(() => asOwner('CREATE SCHEMA IF NOT EXISTS probe'));
    afterEach(() => asOwner('DROP SCHEMA probe CASCADE; CREATE SCHEMA probe'));
    afterAll(() => asOwner('DROP SCHEMA IF EXISTS probe CASCADE'));

    const goodTable = (name: string) => `
      CREATE TABLE probe.${name} (id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants (id));
      SELECT app_private.enable_tenant_rls('probe.${name}');`;

    it('PLT-01 a table without tenant_id', async () => {
      await asOwner('CREATE TABLE probe.loose (id uuid PRIMARY KEY)');
      expect(await check()).toContain(
        'probe.loose: has no tenant_id column (add one, or list the table in NON_TENANT_TABLES with a reason)',
      );
    });

    it('PLT-01 a nullable or non-uuid tenant_id', async () => {
      await asOwner(`
        CREATE TABLE probe.nullable (id uuid PRIMARY KEY, tenant_id uuid);
        SELECT app_private.enable_tenant_rls('probe.nullable');
        CREATE TABLE probe.texty (id uuid PRIMARY KEY, tenant_id text NOT NULL);`);
      const problems = await check();
      expect(problems).toContain('probe.nullable: tenant_id is nullable');
      expect(problems).toContain('probe.texty: tenant_id is text, not uuid');
    });

    it('PLT-01 RLS not enabled, or enabled but not forced', async () => {
      await asOwner(`
        CREATE TABLE probe.open (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);
        ${goodTable('unforced')}
        ALTER TABLE probe.unforced NO FORCE ROW LEVEL SECURITY;`);
      const problems = await check();
      expect(problems).toContain('probe.open: row-level security is not enabled');
      expect(problems).toContain('probe.open: no tenant_isolation policy');
      expect(problems).toContain('probe.unforced: row-level security is not forced');
    });

    it('PLT-01 a wrong policy expression', async () => {
      await asOwner(`
        CREATE TABLE probe.wrong (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);
        ALTER TABLE probe.wrong ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
        CREATE POLICY tenant_isolation ON probe.wrong USING (true);`);
      const problems = await check();
      expect(problems).toContain('probe.wrong: tenant_isolation USING is true');
      expect(problems).toContain('probe.wrong: tenant_isolation WITH CHECK is null');
    });

    it('PLT-01 an extra permissive policy, but not a restrictive one', async () => {
      await asOwner(`
        ${goodTable('widened')}
        CREATE POLICY peek ON probe.widened FOR SELECT USING (true);
        ${goodTable('narrowed')}
        CREATE POLICY only_mine ON probe.narrowed AS RESTRICTIVE USING (id IS NOT NULL);`);
      const problems = await check();
      expect(problems).toEqual(['probe.widened: extra permissive policy peek would widen access']);
    });

    it('PLT-01 a foreign key between tenant tables without tenant_id', async () => {
      await asOwner(`
        CREATE TABLE probe.parent (id uuid NOT NULL, tenant_id uuid NOT NULL REFERENCES tenants (id),
          PRIMARY KEY (id), UNIQUE (tenant_id, id));
        SELECT app_private.enable_tenant_rls('probe.parent');
        CREATE TABLE probe.bad_child (id uuid PRIMARY KEY, tenant_id uuid NOT NULL,
          parent_id uuid NOT NULL REFERENCES probe.parent (id));
        SELECT app_private.enable_tenant_rls('probe.bad_child');
        CREATE TABLE probe.good_child (id uuid PRIMARY KEY, tenant_id uuid NOT NULL,
          parent_id uuid NOT NULL, FOREIGN KEY (tenant_id, parent_id) REFERENCES probe.parent (tenant_id, id));
        SELECT app_private.enable_tenant_rls('probe.good_child');`);
      const problems = await check();
      expect(problems).toEqual([
        'probe.bad_child: foreign key bad_child_parent_id_fkey to probe.parent must include tenant_id → tenant_id',
      ]);
    });

    it('PLT-01 a view that runs with its owner rights', async () => {
      await asOwner(`
        CREATE VIEW probe.owner_view AS SELECT id FROM tenants;
        CREATE VIEW probe.invoker_view WITH (security_invoker = true) AS SELECT id FROM tenants;`);
      expect(await check()).toEqual(['probe.owner_view: view must set security_invoker = true']);
    });

    it('PLT-02 an application role that could bypass RLS', async () => {
      const role = `dl_test_role_${randomBytes(4).toString('hex')}`;
      await withClient(database.adminUrl, (c) =>
        c.query(`CREATE ROLE ${role} LOGIN BYPASSRLS; GRANT app_owner TO ${role}`),
      );
      try {
        const problems = await check(role);
        expect(problems).toContain(`${role} has BYPASSRLS`);
        expect(problems).toContain(`${role} is a member of app_owner`);
      } finally {
        await withClient(database.adminUrl, (c) => c.query(`DROP ROLE ${role}`));
      }
    });

    it('PLT-01 a database with no tenant root (not migrated)', async () => {
      const problems = await withClient(database.adminUrl, async (c) => {
        await c.query('CREATE DATABASE ' + database.name + '_empty');
        try {
          const url = new URL(database.adminUrl);
          url.pathname = `/${database.name}_empty`;
          return await withClient(url.toString(), (empty) => checkRls(empty));
        } finally {
          await c.query(`DROP DATABASE ${database.name}_empty WITH (FORCE)`);
        }
      });
      expect(problems).toContain(
        'tenants: the tenant root table is missing (has the database been migrated?)',
      );
    }, 120_000); // creating a database copies the template, which is slow on some disks

    it('PLT-02 a missing application role', async () => {
      expect(await check('dl_test_no_such_role')).toEqual([
        'role dl_test_no_such_role does not exist',
      ]);
    });
  });
});

describe('check-rls: auth tables (PLT-08, PLT-12)', () => {
  it('PLT-08 fails on an allow-listed policy whose expression was changed', async () => {
    await asOwner(`ALTER POLICY own_memberships ON memberships USING (true)`);
    try {
      expect(await check()).toContain('memberships: policy own_memberships USING is true');
    } finally {
      await asOwner(`ALTER POLICY own_memberships ON memberships
        USING (nullif(current_setting('app.tenant_id', true), '') IS NULL
               AND deactivated_at IS NULL
               AND user_id = nullif(current_setting('app.user_id', true), '')::uuid)`);
    }
    expect(await check()).toEqual([]);
  });

  it('PLT-12 fails when app_user can change the audit log', async () => {
    await asOwner('GRANT UPDATE, DELETE ON audit_log TO app_user');
    try {
      const problems = await check();
      expect(problems).toContain('audit_log: app_user has UPDATE');
      expect(problems).toContain('audit_log: app_user has DELETE');
    } finally {
      await asOwner('REVOKE UPDATE, DELETE ON audit_log FROM app_user');
    }
  });

  it('PLT-12 fails when the append-only trigger is dropped', async () => {
    await asOwner('DROP TRIGGER audit_log_append_only ON audit_log');
    try {
      expect(await check()).toContain(
        'audit_log: needs the refuse_change triggers for UPDATE/DELETE and TRUNCATE',
      );
    } finally {
      await asOwner(`CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
        FOR EACH ROW EXECUTE FUNCTION app_private.refuse_change()`);
    }
  });

  it('PLT-12 the audit log refuses UPDATE and DELETE even from its owner', async () => {
    // FORCE RLS binds the owner too, so act inside the tenant: otherwise the inserts are refused and the
    // UPDATE and DELETE would match no rows, proving nothing.
    await withClient(database.ownerUrl, async (c) => {
      await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [AUDIT_TENANT]);
      await c.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Audit probe')`, [AUDIT_TENANT]);
      await c.query(
        `INSERT INTO audit_log (tenant_id, action, entity_type) VALUES ($1, 'probe', 'probe')`,
        [AUDIT_TENANT],
      );
      await expect(c.query(`UPDATE audit_log SET action = 'x'`)).rejects.toThrow(/append-only/);
      await expect(c.query(`DELETE FROM audit_log`)).rejects.toThrow(/append-only/);
    });
    await expect(asOwner(`TRUNCATE audit_log`)).rejects.toThrow(/append-only/);
  });
});

const AUDIT_TENANT = '6a1f0000-0000-4000-8000-00000000a0d1';

describe('check-rls: the role that erases samples (ONB-05, ADR 0034)', () => {
  it('ONB-05 fails on a table it is not held to samples on, and on any other right of it', async () => {
    await asOwner(`
      DROP POLICY samples_only ON stock_ledger;
      ALTER POLICY samples_only ON tanks USING (true);
      GRANT UPDATE ON tanks TO app_sample_eraser;
      GRANT SELECT ON users TO app_sample_eraser;
      REVOKE SELECT ON first_steps FROM app_sample_eraser;
      REVOKE SELECT (tenant_id) ON first_steps FROM app_sample_eraser`);
    try {
      const problems = (await check()).join('\n');
      for (const table of ['stock_ledger', 'tanks'])
        expect(problems).toContain(`${table}: the samples_only policy is missing or changed`);
      expect(problems).toMatch(/tanks: app_sample_eraser has .*UPDATE/);
      expect(problems).toMatch(/users: app_sample_eraser can read .*email/);
      expect(problems).toContain('first_steps: app_sample_eraser can read no tenant_id');
    } finally {
      await asOwner(`
        DROP POLICY samples_only ON tanks;
        REVOKE UPDATE ON tanks FROM app_sample_eraser;
        REVOKE SELECT ON users FROM app_sample_eraser;
        GRANT SELECT (tenant_id) ON first_steps TO app_sample_eraser;
        SELECT app_private.let_samples_be_erased('stock_ledger'), app_private.let_samples_be_erased('tanks')`);
    }
    expect(await check()).toEqual([]);
  });
});

describe('check-rls: the PowerSync replication role (DEV-02, ADR 0003)', () => {
  // The role is cluster-wide: reuse the local stack's password if there is one, so it keeps working.
  const replicationUrl = () => {
    const url = new URL(database.ownerUrl);
    url.username = REPLICATION_ROLE;
    url.password =
      new URL(process.env.DATABASE_REPLICATION_URL ?? 'postgresql://x:test_only@h').password ||
      'test_only';
    return url.toString();
  };
  const canRead = (table: string) =>
    withClient(database.ownerUrl, async (c) => {
      const result = await c.query<{ ok: boolean }>(
        `SELECT has_table_privilege($1, $2, 'SELECT') AS ok`,
        [REPLICATION_ROLE, table],
      );
      return result.rows[0]!.ok;
    });

  beforeAll(() => migrateDatabase({ ...database, replicationUrl: replicationUrl() }));

  it('DEV-02 may read the published tables and nothing else, and passes the check', async () => {
    expect(await canRead('stations')).toBe(true);
    expect(await canRead('tenants')).toBe(true);
    expect(await canRead('staff_pins')).toBe(false);
    expect(await canRead('sync_uploads')).toBe(false);
    expect(await check()).toEqual([]);
  });

  it('DEV-02 fails when the replication role can read an unpublished table or write any', async () => {
    await asOwner(`GRANT SELECT ON staff_pins TO ${REPLICATION_ROLE}`);
    await asOwner(`GRANT INSERT ON stations TO ${REPLICATION_ROLE}`);
    try {
      const problems = await check();
      expect(problems).toContain(
        `staff_pins: ${REPLICATION_ROLE} can read a table not in the publication`,
      );
      expect(problems).toContain(`stations: ${REPLICATION_ROLE} has INSERT`);
    } finally {
      await asOwner(`REVOKE SELECT ON staff_pins FROM ${REPLICATION_ROLE}`);
      await asOwner(`REVOKE INSERT ON stations FROM ${REPLICATION_ROLE}`);
    }
  });
});
