import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createConsoleDatabase, createKeysDatabase } from './console.js';
import { createTenantDatabase } from './tenant.js';
import { createTestDatabase, withClient, type TestDatabase } from './testing/index.js';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

const endConnections = () =>
  withClient(database.adminUrl, (client) =>
    client.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> pg_backend_pid()`,
    ),
  );

// Postgres ends every connection when it restarts. Without a listener on the pool, Node ends the whole process
// for one that nobody was using at that moment; vitest reports that as an unhandled error and fails.
it('NFR-10 a restart of Postgres ends the connections, not the process', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const pools = [
    createTenantDatabase(database.appUrl),
    createConsoleDatabase(database.consoleUrl),
    createKeysDatabase(database.keysUrl),
  ] as const;
  const [tenant, platform, keys] = pools;
  const work = async () => {
    await tenant.assertSafeAppRole();
    await platform.assertSafeRole();
    await keys.assertSafeRole();
  };
  await work();

  await endConnections();
  await vi.waitFor(() => expect(logged).toHaveBeenCalledTimes(3));

  await work();
  await Promise.all(pools.map((pool) => pool.close()));
  logged.mockRestore();
});

it('NFR-10 a transaction that loses its connection between two queries fails by itself', async () => {
  const platform = createConsoleDatabase(database.consoleUrl);
  await expect(
    platform.tx(async (tx) => {
      await tx.execute('SELECT 1');
      await endConnections();
      await new Promise((resolve) => setTimeout(resolve, 200));
      await tx.execute('SELECT 1');
    }),
  ).rejects.toThrow();
  await platform.assertSafeRole();
  await platform.close();
});
