// INV-08: the reorder list and the daily low-stock digest. INV-09: batches near expiry, first-expiry-first,
// carried across a transfer, and the Monday digest. Worked out on read from the stock ledger (ADR 0021).
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { NearExpiryList, ReorderList, StockTransferRow } from '@dip-ledger/contracts';
import { isMonday, nextStockDigest, tradingDayOf } from '@dip-ledger/domain';
import { DeliveryService } from '../../src/notifications/delivery.service.js';
import { JobsModule } from '../../src/worker.module.js';
import { signIn } from '../support/world.js';
import { deviceClient, read, rows, tillWorld, type ApiClient } from './till-world.js';

const t = tillWorld();
let worker: TestingModule;

beforeAll(async () => {
  worker = await Test.createTestingModule({ imports: [JobsModule] }).compile();
  await worker.init();
});
afterAll(() => worker?.close());

async function made<T>(as: ApiClient, path: string, body: object): Promise<T> {
  const response = await as.post(path, body);
  if (response.status !== 201 && response.status !== 200)
    throw new Error(`${response.status} ${await response.text()}`);
  return read<T>(response);
}

function dayAfter(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}
const today = () => tradingDayOf(new Date(), '06:00');

interface Line {
  productId: string;
  quantityMilli: string;
  unitId?: string | null;
  batchNo?: string;
  expiresOn?: string | null;
}

/** Goods received at the main station from a new supplier, without an order. */
async function received(lines: Line[], stationId = t.world.stationId) {
  const supplier = await made<{ id: string }>(t.owner, '/mart/suppliers', {
    name: `Chivita ${randomUUID().slice(0, 6)}`,
    contactName: '',
    phone: '',
    email: null,
    address: '',
    paymentTermsDays: 30,
    bankName: '',
    bankAccountNumber: '',
    bankAccountName: '',
  });
  await made(t.owner, '/mart/goods-receipts', {
    stationId,
    supplierId: supplier.id,
    orderId: null,
    supplierInvoiceNo: '',
    note: '',
    lines: lines.map((line) => ({
      orderLineId: null,
      unitId: null,
      batchNo: '',
      expiresOn: null,
      unitCostKobo: '20000',
      ...line,
    })),
  });
}

const levelOf = (productId: string, levelMilli: string) =>
  rows(
    `INSERT INTO product_reorder_levels (tenant_id, station_id, product_id, level_milli)
     VALUES ($1, $2, $3, $4)`,
    [t.world.tenantId, t.world.stationId, productId, levelMilli],
  );
const tracksExpiry = (productId: string) =>
  rows(`UPDATE products SET track_expiry = true WHERE tenant_id = $1 AND id = $2`, [
    t.world.tenantId,
    productId,
  ]);
const reorder = async (as: ApiClient = t.owner) =>
  read<ReorderList>(await as.get(`/mart/reorder?stationId=${t.world.stationId}`));
const nearExpiryAt = async (stationId: string) =>
  read<NearExpiryList>(await t.owner.get(`/mart/near-expiry?stationId=${stationId}`));
const told = (type: string) =>
  rows<{ user_id: string; station_id: string; dedupe_key: string; params: Record<string, string> }>(
    `SELECT user_id, station_id, dedupe_key, params FROM notifications
      WHERE tenant_id = $1 AND type = $2 ORDER BY user_id`,
    [t.world.tenantId, type],
  );

describe('low stock and reorder (INV-08)', () => {
  it('INV-08 lists the items at or below their reorder level, with whole packs to reach twice the level', async () => {
    // Water: a pack of 12 received, 12 bottles against a level of 12: low. Bread: none, level 5. Neither
    // item above its level is listed.
    await received([{ productId: t.water, unitId: t.crate, quantityMilli: '1000' }]);
    await levelOf(t.water, '12000');
    await levelOf(t.bread, '5000');
    const list = await reorder();
    expect(list.beingCounted).toBe(0);
    expect(list.rows.map((row) => row.productName)).toEqual(['Agege bread', 'Eva water 75cl']);
    const [bread, water] = list.rows;
    expect(water).toMatchObject({
      onHandMilli: '12000',
      reorderLevelMilli: '12000',
      targetLevelMilli: '24000',
      packName: 'Pack of 12',
      packFactorMilli: '12000',
      suggestedPacks: '1',
      suggestedBaseMilli: '12000',
      incomingMilli: '0',
    });
    expect(water!.lastSupplierName).toMatch(/^Chivita /);
    expect(bread).toMatchObject({
      onHandMilli: '0',
      packName: 'loaf',
      packFactorMilli: '1000',
      suggestedPacks: '10',
      suggestedBaseMilli: '10000',
      lastSupplierId: null,
    });

    // One more bottle above the level and water is off the list.
    await received([{ productId: t.water, quantityMilli: '1000' }]);
    expect((await reorder()).rows.map((row) => row.productName)).toEqual(['Agege bread']);
  });

  it('INV-08 sends the low-stock digest once a day, after the digest time, to whoever receives goods', async () => {
    await levelOf(t.bread, '5000');
    await levelOf(t.water, '1000');
    await received([{ productId: t.water, quantityMilli: '6000' }]);
    const due = new Date(nextStockDigest(new Date(), '06:00').getTime() + 60_000);
    const delivery = worker.get(DeliveryService);
    await delivery.tanks(t.world.tenantId, new Date(due.getTime() - 5 * 60_000));
    expect(await told('stock_low')).toEqual([]);

    await delivery.tanks(t.world.tenantId, due);
    await delivery.tanks(t.world.tenantId, new Date(due.getTime() + 60 * 60_000));
    const sent = await told('stock_low');
    // The station manager and the owner (goods.receive at the main station); once each.
    expect(sent.map((one) => one.user_id).sort()).toEqual(
      [t.world.manager.userId, t.world.owner.userId].sort(),
    );
    expect(sent[0]).toMatchObject({
      station_id: t.world.stationId,
      dedupe_key: `stock_low:${t.world.stationId}:${tradingDayOf(due, '06:00')}`,
      params: { count: '1', items: 'Agege bread 0 loaves' },
    });
  });

  it('INV-08 hides an item being counted from a counter who may not see counted stock', async () => {
    await levelOf(t.bread, '5000');
    await rows(
      `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
       VALUES ($1, $2, 'storekeeper', $3, now() - interval '30 days')`,
      [t.world.tenantId, t.world.attendant.membershipId, t.world.stationId],
    );
    const storekeeper = await deviceClient(t.baseUrl, t.world, t.world.attendant);
    expect((await reorder(storekeeper)).rows).toHaveLength(1);
    await made(t.owner, '/mart/stock-counts', {
      id: randomUUID(),
      stationId: t.world.stationId,
      kind: 'cycle',
      productIds: [t.bread],
      note: '',
    });
    expect(await reorder(storekeeper)).toMatchObject({ rows: [], beingCounted: 1 });
    expect((await reorder()).rows).toHaveLength(1);
  });
});

describe('near expiry (INV-09)', () => {
  it('INV-09 lists the batches within the window, first-expiry-first, and carries them across a transfer', async () => {
    await tracksExpiry(t.water);
    const soon = dayAfter(today(), 10);
    const later = dayAfter(today(), 90);
    await received([
      { productId: t.water, quantityMilli: '12000', batchNo: 'B-1', expiresOn: soon },
      { productId: t.water, quantityMilli: '12000', batchNo: 'B-2', expiresOn: later },
    ]);
    // Sending 8 takes them from the batch that expires first.
    const transfer = await made<StockTransferRow>(t.owner, '/mart/transfers', {
      id: randomUUID(),
      stationId: t.world.stationId,
      toStationId: t.world.otherStationId,
      note: '',
      lines: [{ productId: t.water, quantityMilli: '8000' }],
    });
    await made(t.owner, `/mart/transfers/${transfer.id}/arrival`, {
      id: randomUUID(),
      note: '',
      lines: [{ lineId: transfer.lines[0]!.id, receivedMilli: '8000' }],
    });
    const main = await nearExpiryAt(t.world.stationId);
    expect(main).toMatchObject({ today: today(), days: 30 });
    expect(main.rows).toEqual([
      {
        productId: t.water,
        productName: 'Eva water 75cl',
        unit: 'bottle',
        batchNo: 'B-1',
        expiresOn: soon,
        remainingMilli: '4000',
        expired: false,
      },
    ]);
    expect((await nearExpiryAt(t.world.otherStationId)).rows).toEqual([
      expect.objectContaining({ batchNo: 'B-1', expiresOn: soon, remainingMilli: '8000' }),
    ]);

    // A wider window (a company setting, audited) also shows the later batch.
    const patched = await t.owner.patch('/mart/stock-alert-settings', { nearExpiryDays: 100 });
    expect(await read(patched)).toEqual({ nearExpiryDays: 100 });
    expect((await nearExpiryAt(t.world.stationId)).rows.map((row) => row.batchNo)).toEqual([
      'B-1',
      'B-2',
    ]);
    const [audit] = await rows<{ before: object; after: object }>(
      `SELECT before, after FROM audit_log WHERE tenant_id = $1 AND action = 'settings.stock_alerts'`,
      [t.world.tenantId],
    );
    expect(audit).toMatchObject({ before: { nearExpiryDays: 30 }, after: { nearExpiryDays: 100 } });
  });

  it('INV-09 the window is set only with company settings, between 1 and 365 days', async () => {
    const manager = await signIn(t.baseUrl, t.world.manager.email, t.world.tenantId);
    expect((await manager.patch('/mart/stock-alert-settings', { nearExpiryDays: 10 })).status).toBe(
      403,
    );
    expect((await t.owner.patch('/mart/stock-alert-settings', { nearExpiryDays: 0 })).status).toBe(
      400,
    );
    expect(await read(await manager.get('/mart/stock-alert-settings'))).toEqual({
      nearExpiryDays: 30,
    });
  });

  it('INV-09 sends the near-expiry digest on Mondays only, and nothing when no batch is near expiry', async () => {
    await tracksExpiry(t.water);
    let due = new Date(nextStockDigest(new Date(), '06:00').getTime() + 60_000);
    while (isMonday(tradingDayOf(due, '06:00'))) due = new Date(due.getTime() + 86_400_000);
    const delivery = worker.get(DeliveryService);
    await delivery.tanks(t.world.tenantId, due);
    expect(await told('stock_near_expiry')).toEqual([]);

    let monday = due;
    while (!isMonday(tradingDayOf(monday, '06:00')))
      monday = new Date(monday.getTime() + 86_400_000);
    // Nothing near expiry yet: nothing is sent.
    await delivery.tanks(t.world.tenantId, monday);
    expect(await told('stock_near_expiry')).toEqual([]);

    await received([
      {
        productId: t.water,
        quantityMilli: '3000',
        batchNo: 'B-9',
        expiresOn: dayAfter(tradingDayOf(monday, '06:00'), 5),
      },
    ]);
    await delivery.tanks(t.world.tenantId, monday);
    const sent = await told('stock_near_expiry');
    expect(sent.map((one) => one.user_id).sort()).toEqual(
      [t.world.manager.userId, t.world.owner.userId].sort(),
    );
    expect(sent[0]!.params).toMatchObject({ count: '1' });
    expect(sent[0]!.params.items).toContain('Eva water 75cl 3 bottles expiring');
  });
});
