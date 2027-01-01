// ADR 0031: what the console's own database role can and cannot do, tried on the database itself.
import { beforeAll, expect, inject, it } from 'vitest';
import { CONSOLE_READS } from '@dip-ledger/db';
import { withClient, type AdminClient } from '@dip-ledger/db/testing';
import { createWorld, type World } from '../support/world.js';

const { adminUrl, appUrl, consoleUrl } = inject('testDatabase');
let world: World;

beforeAll(async () => {
  world = await createWorld(adminUrl);
});
const asConsole = <T>(fn: (role: AdminClient) => Promise<T>) => withClient(consoleUrl, fn);

const DENIED = '42501';
const code = (client: AdminClient, text: string) =>
  client.query(text).then(
    () => 'allowed',
    (error: { code: string }) => error.code,
  );

it('ADM-03 PLT-02 the console’s role is no superuser and has no BYPASSRLS', () =>
  asConsole(async (role) => {
    const { rows } = await role.query(
      `SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows).toEqual([
      {
        rolname: 'app_console',
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
      },
    ]);
  }));

it('ADM-03 it can read no column of a tenant’s table that is not on the list', () =>
  asConsole(async (role) => {
    const columns = await withClient(adminUrl, async (admin) => {
      const { rows } = await admin.query<{ table: string; column: string }>(
        `SELECT c.table_name AS table, c.column_name AS column
         FROM information_schema.columns c
         JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
          AND c.table_name IN (SELECT table_name FROM information_schema.columns
                                WHERE table_schema = 'public' AND column_name = 'tenant_id')
        ORDER BY 1, 2`,
      );
      return rows;
    });
    const reads = CONSOLE_READS as Record<string, readonly string[] | undefined>;
    // The console's own log names the tenant an entry is about.
    const own = new Set(['platform_admin_log']);
    // ADR 0033: to wake the worker for a business it must find the business's row, and sees no time on it.
    const wakes = 'billing_schedule.tenant_id';
    // ONB-05 (ADR 0034): which businesses are samples, and for which business. Not for which person.
    const allowed = new Set([
      wakes,
      'sample_tenants.tenant_id',
      'sample_tenants.real_tenant_id',
      'sample_tenants.created_at',
    ]);
    const wrong: string[] = [];
    let refused = 0;
    for (const { table, column } of columns) {
      if (own.has(table)) continue;
      const answer = await code(role, `SELECT "${column}" FROM "${table}" LIMIT 1`);
      const listed = reads[table]?.includes(column) ?? allowed.has(`${table}.${column}`);
      if (answer !== (listed ? 'allowed' : DENIED)) wrong.push(`${table}.${column}: ${answer}`);
      if (answer === DENIED) refused += 1;
    }
    expect(wrong).toEqual([]);
    expect(refused).toBeGreaterThan(300);
  }));

it('ADM-03 of shifts and sales it can count the rows and nothing more', () =>
  asConsole(async (role) => {
    for (const table of ['shifts', 'fuel_sales', 'mart_sales']) {
      const count = `SELECT count(*) FROM ${table} WHERE tenant_id = '${world.tenantId}'`;
      expect(await code(role, count)).toBe('allowed');
      expect(await code(role, `SELECT * FROM ${table}`)).toBe(DENIED);
      expect(await code(role, `SELECT id FROM ${table}`)).toBe(DENIED);
    }
    // Nor what somebody did, only when somebody last did something.
    expect(await code(role, 'SELECT action FROM audit_log')).toBe(DENIED);
  }));

it('ADM-03 it cannot read how a tenant’s people sign in', () =>
  asConsole(async (role) => {
    for (const text of [
      'SELECT * FROM sessions',
      'SELECT password FROM accounts',
      'SELECT * FROM verifications',
      'SELECT failed_sign_in_count FROM users',
    ])
      expect([text, await code(role, text)]).toEqual([text, DENIED]);
  }));

it('ADM-04 it writes nothing of a tenant, whatever it says it is', () =>
  asConsole(async (role) => {
    await role.query(`SELECT set_config('app.tenant_id', $1, false)`, [world.tenantId]);
    for (const text of [
      `UPDATE subscriptions SET status = 'active'`,
      `UPDATE tenants SET name = 'x'`,
      `INSERT INTO stations (tenant_id, name) VALUES ('${world.tenantId}', 'x')`,
      `DELETE FROM billing_bills`,
      `UPDATE station_licences SET status = 'verified'`,
      `INSERT INTO tenant_overrides (tenant_id, kind, key, reason, created_by)
       VALUES ('${world.tenantId}', 'feature', 'mart.pos', 'x', '${world.tenantId}')`,
      `UPDATE plan_versions SET price_per_station_kobo = 1`,
      `UPDATE vat_rates SET rate_bp = 0`,
      `TRUNCATE platform_admin_log`,
    ])
      expect([text, await code(role, text)]).toEqual([text, DENIED]);
  }));

it('ADM-01 the tenants’ role sees no platform admin, and adds to the log without reading it', async () => {
  await withClient(appUrl, async (app) => {
    for (const table of [
      'platform_admins',
      'platform_admin_sessions',
      'platform_admin_accounts',
      'platform_admin_two_factors',
      'platform_admin_verifications',
      'platform_admin_log',
    ])
      expect([table, await code(app, `SELECT * FROM ${table}`)]).toEqual([table, DENIED]);
    expect(await code(app, `DELETE FROM platform_admin_log`)).toBe(DENIED);
  });
});

it('ADM-04 nobody changes the admin log, not even the database’s owner', async () => {
  await withClient(adminUrl, async (admin) => {
    await admin.query(
      `INSERT INTO platform_admin_log (action, entity_type) VALUES ('test', 'test')`,
    );
    for (const text of [
      `UPDATE platform_admin_log SET action = 'x'`,
      `DELETE FROM platform_admin_log`,
      `TRUNCATE platform_admin_log`,
    ])
      await expect(admin.query(text)).rejects.toThrow();
  });
});
