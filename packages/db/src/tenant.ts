import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema/index.js';
import { APP_ROLE } from './migrate.js';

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
  withTenant<T>(context: TenantContext, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  /** Fails unless the connection's role is one RLS applies to (PLT-02). Call it when the app starts. */
  assertSafeAppRole(): Promise<void>;
  close(): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Connects as the application role. The database handle itself is not exposed: callers get
 * `withTenant` and nothing that can run a query without a tenant set.
 */
export function createTenantDatabase(url: string, options: { max?: number } = {}): TenantDatabase {
  const pool = new pg.Pool({ connectionString: url, max: options.max ?? 10 });
  const db = drizzle(pool, { schema });

  return {
    async withTenant(context, fn) {
      if (!UUID.test(context.tenantId)) throw new Error('withTenant needs a tenant id (uuid).');
      if (context.userId !== null && !UUID.test(context.userId)) {
        throw new Error('withTenant needs a user id (uuid) or null.');
      }
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('app.tenant_id', ${context.tenantId}, true),
                     set_config('app.user_id', ${context.userId ?? ''}, true)`,
        );
        return fn(tx);
      });
    },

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
export async function appRoleProblems(client: pg.Pool | pg.Client): Promise<string[]> {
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
  if (role.rolname !== APP_ROLE)
    problems.push(`connected as ${role.rolname}, expected ${APP_ROLE}`);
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
