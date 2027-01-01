import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { CONSOLE_ROLE, KEYS_ROLE } from './migrate.js';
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
  /** Fails unless the connection's role is the expected one and RLS applies to it. */
  assertSafeRole(): Promise<void>;
  close(): Promise<void>;
}

export const createConsoleDatabase = (url: string): ConsoleDatabase =>
  databaseAs(CONSOLE_ROLE, url, 4);

/** ADR 0032: the connection that reads the Paystack and ZeptoMail settings, and can do nothing else. */
export const createKeysDatabase = (url: string): ConsoleDatabase => databaseAs(KEYS_ROLE, url, 2);

function databaseAs(role: string, url: string, max: number): ConsoleDatabase {
  const pool = new pg.Pool({ connectionString: url, max });
  const db = drizzle(pool, { schema });
  return {
    tx: (fn) => db.transaction(fn),
    db,
    async assertSafeRole() {
      const problems = await roleProblems(pool, role);
      if (problems.length > 0)
        throw new Error(`Unsafe database role for ${role}: ${problems.join('; ')}`);
    },
    close: () => pool.end(),
  };
}
