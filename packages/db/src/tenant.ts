import { AsyncLocalStorage } from 'node:async_hooks';
import { eq, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import * as schema from './schema/index.js';
import { APP_ROLE } from './migrate.js';
import { openPool } from './pool.js';

export type Schema = typeof schema;
export type TenantTx = Parameters<Parameters<NodePgDatabase<Schema>['transaction']>[0]>[0];

export interface TenantContext {
  tenantId: string;
  /** The signed-in user, or null for work done by the system itself (jobs, webhooks). */
  userId: string | null;
}

export interface TenantDatabase {
  /**
   * The only way to query tenant data (PLT-01). Runs `fn` in one transaction with `app.tenant_id`
   * and `app.user_id` set for that transaction only, so row-level security limits every statement
   * to the tenant. The settings end with the transaction and never leak to the next pooled use.
   */
  withTenant<T>(
    context: TenantContext,
    fn: (tx: TenantTx) => Promise<T>,
    /** `snapshot`: read only, and every statement sees the same moment, for a long export. */
    options?: { snapshot?: boolean },
  ): Promise<T>;
  /**
   * For work before a tenant is chosen (PLT-08): signing in, listing the user's tenants, switching.
   * Runs `fn` in one transaction with `app.user_id` set (or empty for no user) and no tenant, so
   * tenant tables show nothing except the user's own memberships and their tenants (policies
   * own_memberships and member_tenants). Global tables (users, sessions, plans) are readable.
   */
  withUser<T>(userId: string | null, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  /**
   * DEV-01: which tenant a device registration code belongs to, asked before any tenant is known.
   * Runs with no tenant and no user and with `app.device_code_hash` set, so RLS shows only the
   * registration row with that hash (policy registration_code_lookup) and nothing else. Returns its
   * tenant id, or null. The caller then redeems the code inside withTenant.
   */
  tenantForRegistrationCode(codeHash: string): Promise<string | null>;
  /**
   * A Drizzle handle for Better Auth's adapter only. Every query on it runs in the transaction of
   * the withTenant or withUser call it is made inside, and throws outside one, so Better Auth gets
   * no route around the RLS context either.
   */
  readonly contextDb: NodePgDatabase<Schema>;
  /** Fails unless the connection's role is one RLS applies to (PLT-02). Call it when the app starts. */
  assertSafeAppRole(): Promise<void>;
  close(): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Connects as the application role. The database handle itself is not exposed: callers get
 * `withTenant` and nothing that can run a query without a tenant set.
 */
export function createTenantDatabase(url: string, options: { max?: number } = {}): TenantDatabase {
  const pool = openPool(url, options.max ?? 10);
  const db = drizzle(pool, { schema });
  const current = new AsyncLocalStorage<TenantTx>();

  const run = <T>(
    tenantId: string,
    userId: string,
    fn: (tx: TenantTx) => Promise<T>,
    snapshot = false,
  ) =>
    db.transaction(
      async (tx) => {
        await tx.execute(
          sql`SELECT set_config('app.tenant_id', ${tenantId}, true),
                   set_config('app.user_id', ${userId}, true)`,
        );
        return current.run(tx, () => fn(tx));
      },
      snapshot ? { isolationLevel: 'repeatable read', accessMode: 'read only' } : undefined,
    );

  const contextDb = new Proxy(db, {
    get(target, property) {
      // Table metadata the adapter reads when it is built; it runs no query.
      if (property === '_') return target._;
      const tx = current.getStore();
      if (!tx) {
        throw new Error(
          `Database used outside withTenant or withUser (${String(property)}): no RLS context is set.`,
        );
      }
      const value: unknown = Reflect.get(tx, property, tx);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(tx)
        : value;
    },
  });

  return {
    async withTenant(context, fn, options) {
      if (!UUID.test(context.tenantId)) throw new Error('withTenant needs a tenant id (uuid).');
      if (context.userId !== null && !UUID.test(context.userId)) {
        throw new Error('withTenant needs a user id (uuid) or null.');
      }
      return run(context.tenantId, context.userId ?? '', fn, options?.snapshot);
    },

    async withUser(userId, fn) {
      if (userId !== null && !UUID.test(userId)) {
        throw new Error('withUser needs a user id (uuid) or null.');
      }
      return run('', userId ?? '', fn);
    },

    async tenantForRegistrationCode(codeHash) {
      if (!SHA256_HEX.test(codeHash))
        throw new Error('tenantForRegistrationCode needs a sha256 digest.');
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('app.tenant_id', '', true),
                     set_config('app.user_id', '', true),
                     set_config('app.device_code_hash', ${codeHash}, true)`,
        );
        const rows = await tx
          .select({ tenantId: schema.deviceRegistrations.tenantId })
          .from(schema.deviceRegistrations)
          .where(eq(schema.deviceRegistrations.codeHash, codeHash));
        return rows[0]?.tenantId ?? null;
      });
    },

    contextDb,

    async assertSafeAppRole() {
      const problems = await appRoleProblems(pool);
      if (problems.length > 0) {
        throw new Error(`Unsafe database role for the app: ${problems.join('; ')}`);
      }
    },

    close: () => pool.end(),
  };
}

/** Why the current connection's role could see past row-level security, if it could. */
export const appRoleProblems = (client: pg.Pool | pg.Client) => roleProblems(client, APP_ROLE);

export async function roleProblems(
  client: pg.Pool | pg.Client,
  expected: string,
): Promise<string[]> {
  const { rows } = await client.query<{
    rolname: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
    member_of: string[];
    owned_tables: string[];
  }>(`
    SELECT r.rolname, r.rolsuper, r.rolbypassrls,
           ARRAY(SELECT g.rolname::text FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
                  WHERE m.member = r.oid) AS member_of,
           ARRAY(SELECT c.oid::regclass::text FROM pg_class c
                  WHERE c.relowner = r.oid AND c.relkind IN ('r', 'p')) AS owned_tables
      FROM pg_roles r WHERE r.rolname = current_user`);
  const role = rows[0];
  if (!role) return ['current_user not found in pg_roles'];
  const problems: string[] = [];
  if (role.rolname !== expected)
    problems.push(`connected as ${role.rolname}, expected ${expected}`);
  if (role.rolsuper) problems.push(`${role.rolname} is a superuser`);
  if (role.rolbypassrls) problems.push(`${role.rolname} has BYPASSRLS`);
  if (role.member_of.length > 0) {
    problems.push(`${role.rolname} is a member of ${role.member_of.join(', ')}`);
  }
  // A table's owner skips its policies unless FORCE is on; owning none removes the question.
  if (role.owned_tables.length > 0) {
    problems.push(`${role.rolname} owns ${role.owned_tables.join(', ')}`);
  }
  return problems;
}
