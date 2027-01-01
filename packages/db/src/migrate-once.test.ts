import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDatabase, OWNER_ROLE } from './migrate.js';
import { createTestDatabase, withClient, type TestDatabase } from './testing/index.js';

// Staging and production migrate in a container of their own. A second one may start beside it.

let first: TestDatabase;
const name = `dl_test_${randomBytes(6).toString('hex')}`;
const inEmpty = (url: string) => Object.assign(new URL(url), { pathname: `/${name}` }).toString();
const count = async (url: string) =>
  (
    await withClient(url, (client) =>
      client.query<{ n: number }>('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations'),
    )
  ).rows[0]!.n;

beforeAll(async () => {
  first = await createTestDatabase();
  await withClient(first.adminUrl, (client) => client.query(`CREATE DATABASE ${name}`));
});
afterAll(async () => {
  await withClient(first.adminUrl, (client) => client.query(`DROP DATABASE ${name} WITH (FORCE)`));
  await first.drop();
});

describe('migrating a server', () => {
  it('two containers that start together apply every migration once', async () => {
    // The roles are there already, as on every later deploy, so nothing but the lock spaces the two runs out.
    await withClient(inEmpty(first.adminUrl), (client) =>
      client.query(
        `ALTER SCHEMA public OWNER TO ${OWNER_ROLE}; GRANT CREATE ON DATABASE ${name} TO ${OWNER_ROLE}`,
      ),
    );
    const urls = { ownerUrl: inEmpty(first.ownerUrl), appUrl: inEmpty(first.appUrl) };
    await Promise.all([migrateDatabase(urls), migrateDatabase(urls)]);
    expect(await count(inEmpty(first.adminUrl))).toBe(await count(first.adminUrl));
  });

  it('an older version leaves a newer database as it is', async () => {
    const before = await count(first.adminUrl);
    await withClient(first.adminUrl, (client) =>
      client.query(
        `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('from a later version', 9999999999999)`,
      ),
    );
    await migrateDatabase(first);
    expect(await count(first.adminUrl)).toBe(before + 1);
  });
});
