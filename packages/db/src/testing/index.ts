// Test support: a throwaway, fully migrated database per test run, on the local `postgres-test`
// server (TEST_DATABASE_* in .env) or, without those settings, the main DATABASE_* server (CI).
// Never import this from application code.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { loadRootEnv, requireEnv } from '../env.js';
import { CONSOLE_ROLE, KEYS_ROLE, migrateDatabase, SAMPLE_ERASER_ROLE } from '../migrate.js';

/** A connected superuser or role client, for test setup. */
export type AdminClient = pg.Client;

export interface TestDatabase {
  name: string;
  /** Superuser on the test database: for test setup that must step outside RLS, never for assertions. */
  adminUrl: string;
  /** app_owner on the test database. */
  ownerUrl: string;
  /** app_user on the test database: what every isolation assertion must use. */
  appUrl: string;
  /** app_console on the test database (ADR 0031). */
  consoleUrl: string;
  /** app_keys on the test database (ADR 0032). */
  keysUrl: string;
  /** app_sample_eraser on the test database (ADR 0034). */
  eraserUrl: string;
  drop(): Promise<void>;
}

/** The names createTestDatabase makes, and the only names the stale clean-up may drop. */
export const TEST_DATABASE_NAME = /^dl_test_[0-9a-f]{12}$/;

/**
 * Creates `dl_test_<random>`, creates the roles and applies every migration, using the
 * TEST_DATABASE_ADMIN_URL, TEST_DATABASE_OWNER_URL and TEST_DATABASE_URL credentials (or, when
 * TEST_DATABASE_ADMIN_URL is unset, DATABASE_ADMIN_URL, DATABASE_OWNER_URL and DATABASE_URL) with
 * the database name swapped. The first call in a process also drops this server's test databases
 * older than a day, which stopped runs leave behind.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  loadRootEnv();
  const server = testServer();
  staleCleanUp ??= dropStaleTestDatabases(server.adminUrl);
  await staleCleanUp;
  const name = `dl_test_${randomBytes(6).toString('hex')}`;

  await withClient(server.adminUrl, (client) => client.query(`CREATE DATABASE ${name}`));

  const database: TestDatabase = {
    name,
    adminUrl: withDatabase(server.adminUrl, name),
    ownerUrl: withDatabase(server.ownerUrl, name),
    appUrl: withDatabase(server.appUrl, name),
    consoleUrl: withDatabase(
      roleUrl(server.appUrl, CONSOLE_ROLE, process.env.DATABASE_CONSOLE_URL),
      name,
    ),
    keysUrl: withDatabase(roleUrl(server.appUrl, KEYS_ROLE, process.env.DATABASE_KEYS_URL), name),
    eraserUrl: withDatabase(
      roleUrl(server.appUrl, SAMPLE_ERASER_ROLE, process.env.DATABASE_ERASER_URL),
      name,
    ),
    drop: async () => {
      await withClient(server.adminUrl, (client) =>
        client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
      );
    },
  };
  try {
    await migrateDatabase(database);
  } catch (error) {
    await database.drop();
    throw error;
  }
  return database;
}

/**
 * app_console, app_keys or app_sample_eraser on the same server. Roles are shared by every database of a server, so where the tests share it with
 * the app they keep the app's password.
 */
function roleUrl(appUrl: string, role: string, configured: string | undefined): string {
  if (configured && !process.env.TEST_DATABASE_ADMIN_URL) return configured;
  const url = new URL(appUrl);
  url.username = role;
  url.password = `${role}_test`;
  return url.toString();
}

/** The server the test databases live on: the test server when .env names one, else the main one. */
export function testServer(): { adminUrl: string; ownerUrl: string; appUrl: string } {
  if (process.env.TEST_DATABASE_ADMIN_URL) {
    return {
      adminUrl: requireEnv('TEST_DATABASE_ADMIN_URL'),
      ownerUrl: requireEnv('TEST_DATABASE_OWNER_URL'),
      appUrl: requireEnv('TEST_DATABASE_URL'),
    };
  }
  return {
    adminUrl: requireEnv('DATABASE_ADMIN_URL'),
    ownerUrl: requireEnv('DATABASE_OWNER_URL'),
    appUrl: requireEnv('DATABASE_URL'),
  };
}

let staleCleanUp: Promise<string[]> | undefined;

/**
 * Drops the `dl_test_<12 hex>` databases on this server made more than a day ago (the age of the
 * database's PG_VERSION file, written when it was created). A database still in use is left alone:
 * the drop has no FORCE, so it fails and is skipped. A failed clean-up never fails the test run.
 * Returns the names dropped.
 */
export async function dropStaleTestDatabases(adminUrl: string): Promise<string[]> {
  const dropped: string[] = [];
  try {
    await withClient(adminUrl, async (client) => {
      const { rows } = await client.query<{ datname: string }>(
        `SELECT datname FROM pg_database
          WHERE datname ~ '^dl_test_[0-9a-f]{12}$'
            AND (pg_stat_file('base/' || oid || '/PG_VERSION')).modification < now() - interval '1 day'
          ORDER BY datname`,
      );
      for (const { datname } of rows) {
        if (!TEST_DATABASE_NAME.test(datname)) continue;
        try {
          await client.query(`DROP DATABASE IF EXISTS ${datname}`);
          dropped.push(datname);
        } catch {
          // In use by a run that is still going: leave it.
        }
      }
    });
  } catch (error) {
    console.warn(`Could not clear old test databases: ${(error as Error).message}`);
  }
  return dropped;
}

/** Runs `fn` with one connected client, then closes it. */
export async function withClient<T>(
  url: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}
