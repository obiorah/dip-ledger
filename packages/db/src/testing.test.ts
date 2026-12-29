import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  dropStaleTestDatabases,
  TEST_DATABASE_NAME,
  testServer,
  withClient,
  type TestDatabase,
} from './testing/index.js';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

describe('test databases', () => {
  it('the stale clean-up matches only the names createTestDatabase makes', () => {
    expect(TEST_DATABASE_NAME.test('dl_test_0123456789ab')).toBe(true);
    for (const name of [
      'dip_ledger',
      'dip_ledger_mart',
      'dl_test_0123456789ab_empty',
      'dl_test_role_01234567',
      'dl_test_0123456789AB',
      'x_dl_test_0123456789ab',
    ]) {
      expect(TEST_DATABASE_NAME.test(name), name).toBe(false);
    }
  });

  it('the stale clean-up keeps a test database made less than a day ago', async () => {
    const dropped = await dropStaleTestDatabases(testServer().adminUrl);
    expect(dropped).not.toContain(database.name);
    const { rows } = await withClient(testServer().adminUrl, (client) =>
      client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database.name]),
    );
    expect(rows).toHaveLength(1);
  });
});
