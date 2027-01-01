import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { CONSOLE_ROLE } from './migrate.js';
import * as schema from './schema/index.js';
import { roleProblems, type Schema } from './tenant.js';

export type ConsoleTx = Parameters<Parameters<NodePgDatabase<Schema>['transaction']>[0]>[0];

/**
 * ADR 0031: the platform console's own connection, as app_console. It reads across tenants, but only the columns
 * CONSOLE_READS names, and it changes no tenant's rows: that goes through withTenant like everything else.
 */
export interface ConsoleDatabase {
  tx<T>(fn: (tx: ConsoleTx) => Promise<T>): Promise<T>;
  /** For Better Auth's adapter: the admins' own accounts. */
  readonly db: NodePgDatabase<Schema>;
  /** Fails unless the connection's role is the console's and RLS applies to it. */
  assertSafeRole(): Promise<void>;
  close(): Promise<void>;
}

export function createConsoleDatabase(
  url: string,
  options: { max?: number } = {},
): ConsoleDatabase {
  const pool = new pg.Pool({ connectionString: url, max: options.max ?? 4 });
  const db = drizzle(pool, { schema });
  return {
    tx: (fn) => db.transaction(fn),
    db,
    async assertSafeRole() {
      const problems = await roleProblems(pool, CONSOLE_ROLE);
      if (problems.length > 0)
        throw new Error(`Unsafe database role for the console: ${problems.join('; ')}`);
    },
    close: () => pool.end(),
  };
}
