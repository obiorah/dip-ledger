// BIL-08, BR-SUB-09: what a business sees of the mart once its plan has it no more, and of one it never had.
import { randomUUID } from 'node:crypto';
import { expect, inject, it } from 'vitest';
import type { ReportDocument, ReportListItem } from '@dip-ledger/contracts';
import { tradingDayOf } from '@dip-ledger/domain';
import { at, cash, line, openTill, put, read, rows, sale, tillWorld } from '../mart/till-world.js';
import { planWith } from '../support/billing.js';
import { createWorld, signIn } from '../support/world.js';

const shop = tillWorld();
const plan = (features: Record<string, boolean>) =>
  planWith(inject('testDatabase').adminUrl, shop.world.tenantId, features);
const reports = async () =>
  (await read<ReportListItem[]>(await shop.owner.get('/reports'))).map((each) => each.key);
const day = tradingDayOf(at(10), '06:00');

it('BR-SUB-09 a mart taken out of the plan can still be read and exported, and takes nothing new', async () => {
  const till = await openTill(5);
  const total = '215000';
  const sold = sale(till, 1, [line(shop.water, '2000', '107500')], [cash(total)], total);
  expect(await put('mart_sales', 10, sold)).toMatchObject({ status: 'applied' });
  const query = `from=${day}&to=${day}&stationId=${shop.world.stationId}`;
  const report = async () =>
    read<ReportDocument>(await shop.owner.get(`/reports/shop-sales-by-item?${query}`));
  const before = { list: await reports(), rows: (await report()).rows };
  expect(before.rows).toHaveLength(1);

  await plan({ 'forecourt.shifts': true });
  expect(await reports()).toEqual(before.list);
  expect((await report()).rows).toEqual(before.rows);
  for (const format of ['xlsx', 'pdf']) {
    const file = await shop.owner.get(
      `/reports/shop-sales-by-item/export?${query}&format=${format}`,
    );
    expect([format, file.status]).toEqual([format, 200]);
  }
  const station = `stationId=${shop.world.stationId}`;
  for (const path of [
    `/mart/tills?${station}&tradingDay=${day}`,
    `/mart/tills/${till}`,
    `/mart/stock?${station}`,
    `/mart/purchase-orders?${station}`,
    '/mart/suppliers',
  ])
    expect([path, (await shop.owner.get(path)).status]).toEqual([path, 200]);

  for (const path of ['/mart/suppliers', '/mart/purchase-orders', '/mart/goods-receipts']) {
    const refused = await shop.owner.post(path, {});
    expect([path, refused.status, await read(refused)]).toEqual([
      path,
      403,
      expect.objectContaining({
        code: 'FEATURE_NOT_IN_PLAN',
        message: 'Your plan does not include Mart till.',
      }),
    ]);
  }
});

it('BIL-08 a mart the business never had has no reports and no pages', async () => {
  await plan({ 'forecourt.shifts': true });
  const list = await reports();
  expect(list).toContain('payment-mix');
  expect(list).not.toContain('shop-sales-by-item');
  const query = `from=${day}&to=${day}&stationId=${shop.world.stationId}`;
  for (const path of [
    `/reports/shop-sales-by-item?${query}`,
    `/reports/shop-sales-by-item/export?${query}&format=pdf`,
    '/mart/suppliers',
  ]) {
    const refused = await shop.owner.get(path);
    expect([path, refused.status, await read(refused)]).toEqual([
      path,
      403,
      expect.objectContaining({ code: 'FEATURE_NOT_IN_PLAN' }),
    ]);
  }
});

it('BIL-14 the billing page counts the bytes of the photos kept, and nothing of another business', async () => {
  const used = async (owner = shop.owner) =>
    (await read<{ storageBytes: string }>(await owner.get('/billing'))).storageBytes;
  expect(await used()).toBe('0');
  const till = await openTill(5);
  for (const bytes of [1_200_000_000, 300_000_001])
    await rows(
      `INSERT INTO documents (id, tenant_id, station_id, doc_type, entity_type, entity_id, object_path,
         content_type, size_bytes, created_by)
       VALUES ($2, $1, $3, 'terminal_summary', 'terminal_total', $4, 'documents/terminal_summary/' || $4::uuid || '/' || gen_random_uuid() || '.jpg', 'image/jpeg', $5, $6)`,
      [
        shop.world.tenantId,
        randomUUID(),
        shop.world.stationId,
        till,
        bytes,
        shop.world.manager.userId,
      ],
    );
  expect(await used()).toBe('1500000001');
  const other = await createWorld(inject('testDatabase').adminUrl);
  expect(await used(await signIn(shop.baseUrl, other.owner.email, other.tenantId))).toBe('0');
});
