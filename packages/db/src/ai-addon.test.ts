import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase, withClient, type TestDatabase } from './testing/index.js';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

it('BIL-13 seeds the AI add-on at 2,500,000 kobo per station on Starter and Growth', async () => {
  const { rows } = await withClient(database.appUrl, (c) =>
    c.query(`
      SELECT a.status, v.version, v.price_per_station_kobo AS price, l.value, l.follows_platform,
             (SELECT array_agg(p.key ORDER BY p.key) FROM addon_version_plans vp
                JOIN plans p ON p.id = vp.plan_id WHERE vp.addon_version_id = v.id) AS plans
        FROM addons a
        JOIN addon_versions v ON v.addon_id = a.id
        JOIN addon_version_limits l ON l.addon_version_id = v.id
                                     AND l.plan_id = (SELECT id FROM plans WHERE key = 'growth')
       WHERE a.key = 'ai'`),
  );
  expect(rows).toEqual([
    {
      status: 'draft',
      version: 1,
      price: '2500000',
      value: null,
      follows_platform: true,
      plans: ['growth', 'starter'],
    },
  ]);
});

it('BIL-13 takes a new AI add-on price as a new version, and never from app_user', async () => {
  const insert = `INSERT INTO addon_versions (addon_id, version, price_per_station_kobo)
                  SELECT id, 2, 3000000 FROM addons WHERE key = 'ai'`;
  await expect(withClient(database.appUrl, (c) => c.query(insert))).rejects.toThrow(
    'permission denied',
  );
  const added = await withClient(database.ownerUrl, (c) => c.query(insert));
  expect(added.rowCount).toBe(1);
});
