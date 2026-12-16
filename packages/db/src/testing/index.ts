// Test support: a throwaway, fully migrated database per test run, on the local compose Postgres
// or the CI Postgres service. Never import this from application code.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { loadRootEnv, requireEnv } from '../env.js';
import { migrateDatabase } from '../migrate.js';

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
  drop(): Promise<void>;
}

/**
 * Creates `dl_test_<random>`, creates the roles and applies every migration, using the
 * DATABASE_ADMIN_URL, DATABASE_OWNER_URL and DATABASE_URL credentials with the database name swapped.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  loadRootEnv();
  const baseAdminUrl = requireEnv('DATABASE_ADMIN_URL');
  const name = `dl_test_${randomBytes(6).toString('hex')}`;

  await withClient(baseAdminUrl, (client) => client.query(`CREATE DATABASE ${name}`));

  const database: TestDatabase = {
    name,
    adminUrl: withDatabase(baseAdminUrl, name),
    ownerUrl: withDatabase(requireEnv('DATABASE_OWNER_URL'), name),
    appUrl: withDatabase(requireEnv('DATABASE_URL'), name),
    drop: async () => {
      await withClient(baseAdminUrl, (client) =>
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
