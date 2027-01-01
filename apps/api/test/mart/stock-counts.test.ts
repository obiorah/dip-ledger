// INV-05, INV-06, BR-MRT-05: stock counts at a station: full, cycle or opening; blind and double counts;
// differences posted when each item was counted; a late sale corrected; approval above the limit.
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { StockCountDetail, StockCountRow, StockLevelRow } from '@dip-ledger/contracts';
import { signIn } from '../support/world.js';
import {
  cash,
  deviceClient,
  line,
  openTill,
  put,
  read,
  rows,
  sale,
  tillWorld,
  type ApiClient,
} from './till-world.js';

const t = tillWorld();

async function made<T>(as: ApiClient, path: string, body: object): Promise<T> {
  const response = await as.post(path, body);
  if (response.status !== 201 && response.status !== 200)
    throw new Error(`${response.status} ${await response.text()}`);
  return read<T>(response);
}

/** The attendant also keeps the store here (ROLE-02: roles add up), on the station's phone. */
async function storekeeper() {
  await rows(
    `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
     VALUES ($1, $2, 'storekeeper', $3, now() - interval '30 days')`,
    [t.world.tenantId, t.world.attendant.membershipId, t.world.stationId],
  );
  return deviceClient(t.baseUrl, t.world, t.world.attendant);
}
const managerOf = () => signIn(t.baseUrl, t.world.manager.email, t.world.tenantId);

/** Goods received without an order, at a cost, so the items have stock and an average. */
async function received(
  lines: { productId: string; quantityMilli: string; unitCostKobo: string }[],
) {
  const supplier = await made<{ id: string }>(t.owner, '/mart/suppliers', {
    name: 'Chivita Distributors',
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
    stationId: t.world.stationId,
    supplierId: supplier.id,
    orderId: null,
    supplierInvoiceNo: '',
    note: '',
    lines: lines.map((each) => ({
      orderLineId: null,
      unitId: null,
      batchNo: '',
      expiresOn: null,
      ...each,
    })),
  });
}

const start = (as: ApiClient, body: object = {}) =>
  made<StockCountDetail>(as, '/mart/stock-counts', {
    stationId: t.world.stationId,
    kind: 'full',
    ...body,
  });
const enter = (as: ApiClient, countId: string, entries: object[]) =>
  as.post(`/mart/stock-counts/${countId}/entries`, {
    entries: entries.map((entry) => ({ id: randomUUID(), ...entry })),
  });
const entered = async (as: ApiClient, countId: string, entries: object[]) => {
  const response = await enter(as, countId, entries);
  if (response.status !== 200) throw new Error(`${response.status} ${await response.text()}`);
  return read<StockCountDetail>(response);
};
const countOf = async (as: ApiClient, id: string) =>
  read<StockCountDetail>(await as.get(`/mart/stock-counts/${id}`));
const itemOf = (count: StockCountDetail, productId: string) =>
  count.items.find((item) => item.productId === productId)!;
const stockOf = async (productId: string) =>
  (
    await read<StockLevelRow[]>(await t.owner.get(`/mart/stock?stationId=${t.world.stationId}`))
  ).find((row) => row.productId === productId)!;
const ledgerOf = (productId: string) =>
  rows<{
    entry_type: string;
    quantity_milli: string;
    occurred_at: Date;
    count_line_id: string | null;
  }>(
    `SELECT entry_type, quantity_milli, occurred_at, count_line_id FROM stock_ledger
      WHERE tenant_id = $1 AND product_id = $2 AND entry_type <> 'receipt'
      ORDER BY occurred_at, entry_type`,
    [t.world.tenantId, productId],
  );

describe('stock counts', () => {
  it('INV-05 INV-06 a full count is blind while open, posts its differences when each item was counted, and stock becomes what was counted', async () => {
    await received([
      { productId: t.water, quantityMilli: '24000', unitCostKobo: '20000' },
      { productId: t.bread, quantityMilli: '10000', unitCostKobo: '25000' },
    ]);
    const manager = await managerOf();
    const count = await start(t.owner);
    expect(count).toMatchObject({ status: 'open', kind: 'full', itemCount: 2, countedCount: 0 });

    await entered(manager, count.id, [
      { productId: t.water, countedMilli: '23000' },
      { productId: t.bread, countedMilli: '10000' },
    ]);
    // Blind: the counter sees their own figures, never the ledger's; the owner sees no figure at all.
    const mine = itemOf(await countOf(manager, count.id), t.water);
    expect(mine).toMatchObject({ state: 'ready', counters: 1, systemMilli: null });
    expect(mine.mine.map((entry) => entry.countedMilli)).toEqual(['23000']);
    const theirs = itemOf(await countOf(t.owner, count.id), t.water);
    expect(theirs).toMatchObject({ mine: [], countedMilli: null, systemMilli: null });

    // ₦200 of differences: within the limit, so it posts at once.
    const posted = await made<StockCountDetail>(
      t.owner,
      `/mart/stock-counts/${count.id}/submit`,
      {},
    );
    expect(posted).toMatchObject({ status: 'posted', valueKobo: '20000', costMissing: false });
    expect(itemOf(posted, t.water)).toMatchObject({
      countedMilli: '23000',
      systemMilli: '24000',
      differenceMilli: '-1000',
    });
    const [entry] = await ledgerOf(t.water);
    expect(entry).toMatchObject({ entry_type: 'count', quantity_milli: '-1000' });
    expect(entry!.occurred_at.toISOString()).toBe(itemOf(posted, t.water).countedAt);
    // No entry for an item that matched.
    expect(await ledgerOf(t.bread)).toEqual([]);
    expect(await stockOf(t.water)).toMatchObject({ onHandMilli: '23000' });
    // A manager sees the differences, never their value (supplier.manage).
    expect(await countOf(manager, count.id)).toMatchObject({ valueKobo: null });
  });

  it('INV-06 a sale made before an item was counted but synced after the count posted gets a correction in the same transaction', async () => {
    await received([{ productId: t.water, quantityMilli: '24000', unitCostKobo: '20000' }]);
    const till = await openTill(0);
    const manager = await managerOf();
    const count = await start(t.owner, { kind: 'cycle', productIds: [t.water] });
    // The shelf already lacks the bottle sold 5 minutes ago on the phone, which has not synced yet.
    await entered(manager, count.id, [{ productId: t.water, countedMilli: '23000' }]);
    await made(t.owner, `/mart/stock-counts/${count.id}/submit`, {});
    expect(await stockOf(t.water)).toMatchObject({ onHandMilli: '23000' });

    const late = await put(
      'mart_sales',
      55,
      sale(till, 1, [line(t.water, '1000', '107500')], [cash('107500')], '107500'),
    );
    expect(late).toMatchObject({ status: 'applied' });
    const ledger = await ledgerOf(t.water);
    expect(ledger.map((row) => [row.entry_type, row.quantity_milli])).toEqual([
      ['sale', '-1000'],
      ['count', '-1000'],
      ['count_correction', '1000'],
    ]);
    // The correction sits at the moment of the count, against its line, so the count still stands.
    expect(ledger[2]!.occurred_at).toEqual(ledger[1]!.occurred_at);
    expect(ledger[2]!.count_line_id).toBe(ledger[1]!.count_line_id);
    expect(await stockOf(t.water)).toMatchObject({ onHandMilli: '23000' });
  });

  it('BR-MRT-05 INV-06 the limit is the sum of the differences without their signs; a manager approves within it only', async () => {
    await received([
      { productId: t.water, quantityMilli: '24000', unitCostKobo: '20000' },
      { productId: t.bread, quantityMilli: '100000', unitCostKobo: '25000' },
    ]);
    const phone = await storekeeper();
    const manager = await managerOf();
    const count = await start(phone);
    // 60 bottles more (₦12,000) and 40 loaves fewer (₦10,000): ₦2,000 net but ₦22,000 without signs.
    await entered(phone, count.id, [
      { productId: t.water, countedMilli: '84000' },
      { productId: t.bread, countedMilli: '60000' },
    ]);
    const waiting = await made<StockCountDetail>(
      phone,
      `/mart/stock-counts/${count.id}/submit`,
      {},
    );
    expect(waiting.status).toBe('pending_approval');
    expect(await countOf(t.owner, count.id)).toMatchObject({ valueKobo: '2200000' });
    expect(await ledgerOf(t.water)).toEqual([]);

    const asked = await rows<{ user_id: string }>(
      `SELECT user_id FROM notifications WHERE tenant_id = $1 AND type = 'approval_requested'
        AND entity_id = $2`,
      [t.world.tenantId, count.id],
    );
    expect(asked.map((row) => row.user_id).sort()).toEqual(
      [t.world.owner.userId, t.world.manager.userId].sort(),
    );
    const list = await read<StockCountRow[]>(
      await manager.get(`/mart/stock-counts/to-approve?stationId=${t.world.stationId}`),
    );
    expect(list.map((row) => row.id)).toEqual([count.id]);

    // The storekeeper counts but does not approve; the manager only up to ₦20,000.
    expect(
      (await phone.post(`/mart/stock-counts/${count.id}/decide`, { decision: 'approve' })).status,
    ).toBe(403);
    const above = await manager.post(`/mart/stock-counts/${count.id}/decide`, {
      decision: 'approve',
    });
    expect(above.status).toBe(409);
    expect(await read<{ code: string }>(above)).toMatchObject({ code: 'ABOVE_YOUR_LIMIT' });

    const approved = await made<StockCountDetail>(
      t.owner,
      `/mart/stock-counts/${count.id}/decide`,
      { decision: 'approve', note: 'Checked the back room' },
    );
    expect(approved).toMatchObject({ status: 'posted', decisionNote: 'Checked the back room' });
    expect((await ledgerOf(t.water))[0]).toMatchObject({
      entry_type: 'count',
      quantity_milli: '60000',
    });
    expect((await ledgerOf(t.bread))[0]).toMatchObject({ quantity_milli: '-40000' });
    expect(await stockOf(t.bread)).toMatchObject({ onHandMilli: '60000' });
  });

  it('INV-06 BR-APR-04 an item with no cost waits for approval; whoever counted it may not decide it; rejected, stock stays', async () => {
    const manager = await managerOf();
    const count = await start(manager, { kind: 'cycle', productIds: [t.bread] });
    await entered(manager, count.id, [{ productId: t.bread, countedMilli: '5000' }]);
    const waiting = await made<StockCountDetail>(
      manager,
      `/mart/stock-counts/${count.id}/submit`,
      {},
    );
    expect(waiting.status).toBe('pending_approval');
    expect(await countOf(t.owner, count.id)).toMatchObject({ costMissing: true });
    expect(itemOf(await countOf(t.owner, count.id), t.bread)).toMatchObject({
      costMissing: true,
      valueKobo: null,
    });

    const own = await manager.post(`/mart/stock-counts/${count.id}/decide`, {
      decision: 'approve',
    });
    expect(own.status).toBe(409);
    expect(await read<{ code: string }>(own)).toMatchObject({ code: 'OWN_COUNT' });

    const rejected = await made<StockCountDetail>(
      t.owner,
      `/mart/stock-counts/${count.id}/decide`,
      { decision: 'reject', note: 'Count it again tomorrow' },
    );
    expect(rejected.status).toBe('rejected');
    expect(await ledgerOf(t.bread)).toEqual([]);
    const told = await rows<{ user_id: string }>(
      `SELECT user_id FROM notifications WHERE tenant_id = $1 AND type = 'approval_decided'
        AND entity_id = $2`,
      [t.world.tenantId, count.id],
    );
    expect(told.map((row) => row.user_id)).toEqual([t.world.manager.userId]);
  });

  it('PLT-11 INV-06 an approved and a refused count are audited, with who decided and why', async () => {
    const manager = await managerOf();
    const decided = async (decision: string, note: string) => {
      const count = await start(manager, { kind: 'cycle', productIds: [t.bread] });
      await entered(manager, count.id, [{ productId: t.bread, countedMilli: '5000' }]);
      await made(manager, `/mart/stock-counts/${count.id}/submit`, {});
      await made(t.owner, `/mart/stock-counts/${count.id}/decide`, { decision, note });
      return count.id;
    };
    const refused = await decided('reject', 'Count it again');
    const approved = await decided('approve', 'Counted twice');
    const entries = await rows(
      `SELECT action, entity_id, user_id, before, after, reason FROM audit_log
        WHERE tenant_id = $1 AND action IN ('stock_count.approve', 'stock_count.reject')
        ORDER BY seq`,
      [t.world.tenantId],
    );
    const before = { status: 'pending_approval' };
    const user_id = t.world.owner.userId;
    expect(entries).toEqual([
      {
        action: 'stock_count.reject',
        entity_id: refused,
        user_id,
        before,
        after: expect.objectContaining({ status: 'rejected' }),
        reason: 'Count it again',
      },
      {
        action: 'stock_count.approve',
        entity_id: approved,
        user_id,
        before,
        after: expect.objectContaining({ status: 'posted' }),
        reason: 'Counted twice',
      },
    ]);
  });

  it('INV-06 ROLE-03 a manager may not approve a count with a cost missing: its value is unknown, so an owner decides', async () => {
    const phone = await storekeeper();
    const manager = await managerOf();
    const count = await start(phone, { kind: 'cycle', productIds: [t.bread] });
    // 5,000 loaves found of an item never received: no cost, so no value.
    await entered(phone, count.id, [{ productId: t.bread, countedMilli: '5000000' }]);
    await made(phone, `/mart/stock-counts/${count.id}/submit`, {});
    expect(await countOf(manager, count.id)).toMatchObject({ mayDecide: false, costMissing: true });
    const refused = await manager.post(`/mart/stock-counts/${count.id}/decide`, {
      decision: 'approve',
    });
    expect(refused.status).toBe(409);
    expect(await read<{ code: string; message: string }>(refused)).toMatchObject({
      code: 'ABOVE_YOUR_LIMIT',
      message: expect.stringContaining('no cost'),
    });
    expect(await ledgerOf(t.bread)).toEqual([]);
    expect(await countOf(t.owner, count.id)).toMatchObject({ mayDecide: true });
    const posted = await made<StockCountDetail>(t.owner, `/mart/stock-counts/${count.id}/decide`, {
      decision: 'approve',
    });
    expect(posted.status).toBe('posted');
  });

  it('INV-06 ROLE-03 an opening count cannot take stock away unasked: valued at the average, not at a low cost typed', async () => {
    // 1,000 bottles in stock at ₦200.
    await received([{ productId: t.water, quantityMilli: '1000000', unitCostKobo: '20000' }]);
    const phone = await storekeeper();
    const manager = await managerOf();
    const count = await start(phone, { opening: true });
    // 10 bottles typed at ₦0.01: 990 bottles, worth ₦198,000 at the average, would go.
    await entered(phone, count.id, [
      { productId: t.water, countedMilli: '10000', unitCostKobo: '1' },
    ]);
    const waiting = await made<StockCountDetail>(
      phone,
      `/mart/stock-counts/${count.id}/submit`,
      {},
    );
    expect(waiting.status).toBe('pending_approval');
    expect(await ledgerOf(t.water)).toEqual([]);
    expect(await stockOf(t.water)).toMatchObject({ onHandMilli: '1000000' });
    const seen = await countOf(t.owner, count.id);
    expect(seen.valueKobo).toBe('19800000');
    // The approver sees the cost typed beside the item's average; the counter sees neither.
    expect(itemOf(seen, t.water)).toMatchObject({ typedCostKobo: '1', averageKobo: '20000' });
    expect(itemOf(await countOf(phone, count.id), t.water)).toMatchObject({
      typedCostKobo: null,
      averageKobo: null,
      valueKobo: null,
    });
    const above = await manager.post(`/mart/stock-counts/${count.id}/decide`, {
      decision: 'approve',
    });
    expect(await read<{ code: string }>(above)).toMatchObject({ code: 'ABOVE_YOUR_LIMIT' });
    expect(await ledgerOf(t.water)).toEqual([]);
  });

  it('INV-06 an opening count of 1,000 bottles typed at ₦0.01 waits too: it would set the average', async () => {
    const phone = await storekeeper();
    const count = await start(phone, { opening: true });
    await entered(phone, count.id, [
      { productId: t.water, countedMilli: '1000000', unitCostKobo: '1' },
    ]);
    const waiting = await made<StockCountDetail>(
      phone,
      `/mart/stock-counts/${count.id}/submit`,
      {},
    );
    expect(waiting.status).toBe('pending_approval');
    expect(await ledgerOf(t.water)).toEqual([]);
    expect(itemOf(await countOf(t.owner, count.id), t.water)).toMatchObject({
      typedCostKobo: '1',
      averageKobo: null,
    });
  });

  it('INV-06 a double count: two counters are blind to each other; figures that differ are counted again before it can be submitted', async () => {
    await received([{ productId: t.water, quantityMilli: '24000', unitCostKobo: '20000' }]);
    const phone = await storekeeper();
    const manager = await managerOf();
    const count = await start(t.owner, {
      kind: 'cycle',
      productIds: [t.water],
      doubleCount: true,
    });
    await entered(manager, count.id, [{ productId: t.water, countedMilli: '24000' }]);
    expect(itemOf(await countOf(manager, count.id), t.water)).toMatchObject({
      state: 'second_count',
      counters: 1,
    });
    const early = await t.owner.post(`/mart/stock-counts/${count.id}/submit`, {});
    expect(await read<{ code: string }>(early)).toMatchObject({ code: 'COUNT_NOT_DONE' });
    const noRecount = await enter(manager, count.id, [
      { productId: t.water, countedMilli: '24000', round: 2 },
    ]);
    expect(await read<{ code: string }>(noRecount)).toMatchObject({ code: 'NO_RECOUNT' });

    // The second counter sees only their own figure, not the first one's.
    const second = await entered(phone, count.id, [{ productId: t.water, countedMilli: '20000' }]);
    expect(itemOf(second, t.water)).toMatchObject({ state: 'recount', counters: 2 });
    expect(itemOf(second, t.water).mine.map((entry) => entry.countedMilli)).toEqual(['20000']);

    await entered(t.owner, count.id, [{ productId: t.water, countedMilli: '24000', round: 2 }]);
    const posted = await made<StockCountDetail>(
      t.owner,
      `/mart/stock-counts/${count.id}/submit`,
      {},
    );
    expect(posted.status).toBe('posted');
    expect(itemOf(posted, t.water)).toMatchObject({ countedMilli: '24000', differenceMilli: '0' });
    expect(await ledgerOf(t.water)).toEqual([]);
  });

  it('INV-05 INV-06 an opening count waits for approval, then brings in first stock at the cost typed; a cost is typed on an opening count only', async () => {
    const phone = await storekeeper();
    const notFull = await t.owner.post('/mart/stock-counts', {
      stationId: t.world.stationId,
      kind: 'cycle',
      opening: true,
      productIds: [t.water],
    });
    expect(notFull.status).toBe(400);

    const count = await start(phone, { opening: true, note: 'Opening stock' });
    expect(count.opening).toBe(true);
    await entered(phone, count.id, [
      { productId: t.water, countedMilli: '48000', unitCostKobo: '20000' },
      { productId: t.bread, countedMilli: '10000', unitCostKobo: '25000' },
    ]);
    // 48 × ₦200 + 10 × ₦250 = ₦12,100: within the limit, but an opening count always waits (CTO, 29 Dec).
    const waiting = await made<StockCountDetail>(
      phone,
      `/mart/stock-counts/${count.id}/submit`,
      {},
    );
    expect(waiting.status).toBe('pending_approval');
    expect(await ledgerOf(t.water)).toEqual([]);
    // A manager may approve it: within the limit, and every cost is known.
    const posted = await made<StockCountDetail>(
      await managerOf(),
      `/mart/stock-counts/${count.id}/decide`,
      { decision: 'approve' },
    );
    expect(posted.status).toBe('posted');
    expect((await ledgerOf(t.water))[0]).toMatchObject({
      entry_type: 'opening',
      quantity_milli: '48000',
    });
    expect(await stockOf(t.water)).toMatchObject({
      onHandMilli: '48000',
      averageMillikobo: '20000000',
      costMissing: false,
    });

    const later = await start(phone, { kind: 'cycle', productIds: [t.water] });
    const costed = await enter(phone, later.id, [
      { productId: t.water, countedMilli: '48000', unitCostKobo: '20000' },
    ]);
    expect(costed.status).toBe(400);
  });

  it('INV-05 a cycle count by category covers that category; the same items cannot be counted twice at once; cancelled, nothing posts', async () => {
    const categoryId = (
      await made<{ id: string }>(t.owner, '/catalogue/categories', { name: 'Drinks' })
    ).id;
    const juice = (
      await made<{ id: string }>(t.owner, '/catalogue', {
        name: 'Chivita 1L',
        unit: 'carton',
        categoryId,
        vatStatus: 'standard',
      })
    ).id;
    const count = await start(t.owner, { kind: 'cycle', categoryId });
    expect(count.items.map((item) => item.productId)).toEqual([juice]);

    const again = await t.owner.post('/mart/stock-counts', {
      stationId: t.world.stationId,
      kind: 'full',
    });
    expect(await read<{ code: string }>(again)).toMatchObject({ code: 'COUNT_OPEN' });
    // Starting the same count again gives it back (the id is the maker's).
    expect((await start(t.owner, { id: count.id, kind: 'cycle', categoryId })).id).toBe(count.id);

    await entered(t.owner, count.id, [{ productId: juice, countedMilli: '6000' }]);
    const cancelled = await made<StockCountDetail>(
      t.owner,
      `/mart/stock-counts/${count.id}/cancel`,
      { reason: 'Started at the wrong station' },
    );
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      decisionNote: 'Started at the wrong station',
    });
    expect(await ledgerOf(juice)).toEqual([]);
    const late = await enter(t.owner, count.id, [{ productId: juice, countedMilli: '6000' }]);
    expect(await read<{ code: string }>(late)).toMatchObject({ code: 'COUNT_NOT_OPEN' });
    // Now the full count may start.
    expect((await start(t.owner)).itemCount).toBe(3);
  });

  it('INV-05 a storekeeper, shut out of the catalogue set-up, still gets the categories to count', async () => {
    await made(t.owner, '/catalogue/categories', { name: 'Snacks' });
    // A cashier alone may not; the same person once they also keep the store may (ROLE-02).
    expect((await t.cashier.get('/mart/stock-counts/categories')).status).toBe(403);
    const phone = await storekeeper();
    expect((await phone.get('/catalogue/options')).status).toBe(403);
    const response = await phone.get('/mart/stock-counts/categories');
    expect(response.status).toBe(200);
    expect((await read<{ name: string }[]>(response)).map((each) => each.name)).toContain('Snacks');
  });

  it('INV-06 a phone counts through /sync/upload: the figure is the signed-in counter’s, dated when typed; refusals are kept', async () => {
    await received([{ productId: t.water, quantityMilli: '24000', unitCostKobo: '20000' }]);
    const count = await start(t.owner, { kind: 'cycle', productIds: [t.water] });
    const figure = (product: string, counted: string, more: object = {}) => ({
      count_id: count.id,
      product_id: product,
      round: 1,
      counted_milli: counted,
      counted_at: new Date().toISOString(),
      unit_cost_kobo: null,
      // Only shows the phone its own figure: the server takes whoever was signed in (DEV-03).
      counted_by: t.world.manager.userId,
      ...more,
    });

    // A cashier may not count (the matrix gives stock.count to managers and storekeepers).
    const cashier = await put('stock_count_entries', 60, figure(t.water, '1000'));
    expect(cashier).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });

    const phone = await storekeeper();
    const countedAt = new Date().toISOString();
    const typed = await put(
      'stock_count_entries',
      60,
      figure(t.water, '22000', { counted_at: countedAt }),
      t.world.attendant,
      phone,
    );
    expect(typed).toMatchObject({ status: 'applied' });
    const [row] = await rows<{ counted_by: string; device_id: string | null; counted_at: Date }>(
      'SELECT counted_by, device_id, counted_at FROM stock_count_entries WHERE id = $1',
      [typed.id],
    );
    expect(row!.counted_by).toBe(t.world.attendant.userId);
    expect(row!.device_id).not.toBeNull();
    expect(row!.counted_at.toISOString()).toBe(countedAt);
    expect(itemOf(await countOf(phone, count.id), t.water).mine.map((e) => e.countedMilli)).toEqual(
      ['22000'],
    );

    // An item outside the count, and a cost on a count that is not an opening one, are refused and kept.
    expect(
      await put('stock_count_entries', 60, figure(t.bread, '1000'), t.world.attendant, phone),
    ).toMatchObject({ status: 'rejected', code: 'NOT_IN_COUNT' });
    expect(
      await put(
        'stock_count_entries',
        60,
        figure(t.water, '1000', { unit_cost_kobo: '20000' }),
        t.world.attendant,
        phone,
      ),
    ).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });

    const posted = await made<StockCountDetail>(
      t.owner,
      `/mart/stock-counts/${count.id}/submit`,
      {},
    );
    expect(itemOf(posted, t.water)).toMatchObject({
      countedMilli: '22000',
      countedAt,
      differenceMilli: '-2000',
    });
    // A figure typed offline that arrives after the count closed waits in "Needs attention".
    expect(
      await put('stock_count_entries', 60, figure(t.water, '23000'), t.world.attendant, phone),
    ).toMatchObject({ status: 'rejected', code: 'COUNT_NOT_OPEN' });
  });

  it('INV-06 DEV-03 a phone clock up to 5 minutes behind is taken, dated at the start of the count', async () => {
    await received([{ productId: t.water, quantityMilli: '24000', unitCostKobo: '20000' }]);
    const count = await start(t.owner, { kind: 'cycle', productIds: [t.water] });
    const started = new Date(count.startedAt).getTime();
    const phone = await storekeeper();
    const figure = (minutesBefore: number) => ({
      count_id: count.id,
      product_id: t.water,
      round: 1,
      counted_milli: '22000',
      counted_at: new Date(started - minutesBefore * 60_000).toISOString(),
      unit_cost_kobo: null,
      counted_by: t.world.attendant.userId,
    });
    const behind = await put('stock_count_entries', 60, figure(4), t.world.attendant, phone);
    expect(behind).toMatchObject({ status: 'applied' });
    const [row] = await rows<{ counted_at: Date }>(
      'SELECT counted_at FROM stock_count_entries WHERE id = $1',
      [behind.id],
    );
    expect(row!.counted_at.toISOString()).toBe(count.startedAt);
    const tooEarly = await put('stock_count_entries', 61, figure(6), t.world.attendant, phone);
    expect(tooEarly).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
  });

  it('INV-05 the Stock page shows Being counted, not the quantity, to those who do not approve counts', async () => {
    await received([
      { productId: t.water, quantityMilli: '24000', unitCostKobo: '20000' },
      { productId: t.bread, quantityMilli: '10000', unitCostKobo: '25000' },
    ]);
    await storekeeper();
    const keeper = await signIn(t.baseUrl, t.world.attendant.email, t.world.tenantId);
    const manager = await managerOf();
    const levels = async (as: ApiClient) =>
      read<StockLevelRow[]>(await as.get(`/mart/stock?stationId=${t.world.stationId}`));
    const row = (all: StockLevelRow[], productId: string) =>
      all.find((each) => each.productId === productId)!;

    const count = await start(t.owner, { kind: 'cycle', productIds: [t.water] });
    const seen = await levels(keeper);
    expect(row(seen, t.water)).toMatchObject({ onHandMilli: null, beingCounted: true });
    expect(row(seen, t.bread)).toMatchObject({ onHandMilli: '10000', beingCounted: false });
    // A holder of stock.adjustment.approve still sees the quantity.
    expect(row(await levels(manager), t.water)).toMatchObject({
      onHandMilli: '24000',
      beingCounted: true,
    });

    await entered(t.owner, count.id, [{ productId: t.water, countedMilli: '24000' }]);
    await made(t.owner, `/mart/stock-counts/${count.id}/submit`, {});
    expect(row(await levels(keeper), t.water)).toMatchObject({
      onHandMilli: '24000',
      beingCounted: false,
    });
  });

  it('INV-05 a cashier may neither start a count nor see one', async () => {
    expect(
      (await t.cashier.post('/mart/stock-counts', { stationId: t.world.stationId, kind: 'full' }))
        .status,
    ).toBe(403);
    const count = await start(t.owner);
    expect((await t.cashier.get(`/mart/stock-counts/${count.id}`)).status).toBe(403);
  });
});
