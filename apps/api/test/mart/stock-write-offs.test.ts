// INV-07, INV-06, ROLE-03, BR-MRT-05: stock written off with a reason, posted within the station's limit or
// approved by someone who did not ask; dated when it was asked for; the limit an owner's setting.
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type {
  DocumentUpload,
  StockAdjustmentLimitRow,
  StockCountDetail,
  StockLevelRow,
  StockWriteOffRow,
} from '@dip-ledger/contracts';
import { signIn } from '../support/world.js';
import { at, deviceClient, put, read, rows, tillWorld, type ApiClient } from './till-world.js';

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
async function received(productId: string, quantityMilli: string, unitCostKobo: string) {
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
    lines: [
      {
        orderLineId: null,
        unitId: null,
        batchNo: '',
        expiresOn: null,
        productId,
        quantityMilli,
        unitCostKobo,
      },
    ],
  });
}

const writeOff = (as: ApiClient, body: object) =>
  as.post('/mart/write-offs', {
    id: randomUUID(),
    stationId: t.world.stationId,
    note: '',
    ...body,
  });
const asked = async (as: ApiClient, body: object) => {
  const response = await writeOff(as, body);
  if (response.status !== 201) throw new Error(`${response.status} ${await response.text()}`);
  return read<StockWriteOffRow>(response);
};
const seen = async (as: ApiClient, id: string) =>
  read<StockWriteOffRow>(await as.get(`/mart/write-offs/${id}`));
const decide = (as: ApiClient, id: string, decision: 'approve' | 'reject', note = '') =>
  as.post(`/mart/write-offs/${id}/decide`, { decision, note });
const codeOf = async (response: Response) => (await read<{ code: string }>(response)).code;
const stockOf = async (productId: string) =>
  (
    await read<StockLevelRow[]>(await t.owner.get(`/mart/stock?stationId=${t.world.stationId}`))
  ).find((row) => row.productId === productId)!;
const ledgerOf = (productId: string) =>
  rows<{ entry_type: string; quantity_milli: string; occurred_at: Date; source_id: string }>(
    `SELECT entry_type, quantity_milli, occurred_at, source_id FROM stock_ledger
      WHERE tenant_id = $1 AND product_id = $2 AND entry_type <> 'receipt'
      ORDER BY occurred_at, entry_type`,
    [t.world.tenantId, productId],
  );

describe('write-offs', () => {
  it('INV-07 a write-off within the limit posts at once, dated when asked for; its value only with supplier.manage', async () => {
    await received(t.water, '24000', '20000');
    const phone = await storekeeper();
    // Two bottles at ₦200: ₦400, within ₦20,000.
    const done = await asked(phone, {
      productId: t.water,
      quantityMilli: '2000',
      reason: 'damaged',
      note: 'Dropped by the fridge',
    });
    expect(done).toMatchObject({
      status: 'posted',
      reason: 'damaged',
      quantityMilli: '2000',
      fromReturn: false,
      costMissing: false,
      valueKobo: null,
    });
    const [entry] = await ledgerOf(t.water);
    expect(entry).toMatchObject({
      entry_type: 'write_off',
      quantity_milli: '-2000',
      source_id: done.id,
    });
    expect(entry!.occurred_at.toISOString()).toBe(done.requestedAt);
    expect(await stockOf(t.water)).toMatchObject({ onHandMilli: '22000' });
    expect(await seen(t.owner, done.id)).toMatchObject({ valueKobo: '40000' });
    // "Other" says what happened.
    const silent = await writeOff(phone, {
      productId: t.water,
      quantityMilli: '1000',
      reason: 'other',
    });
    expect(silent.status).toBe(400);
  });

  it('INV-07 theft, a missing cost or a value above the limit waits; approvers are told; stock stays until approved', async () => {
    await received(t.water, '200000', '20000');
    const phone = await storekeeper();
    const theft = await asked(phone, {
      productId: t.water,
      quantityMilli: '1000',
      reason: 'theft',
    });
    // Bread was never received: its cost is missing, so its value is unknown.
    const bread = await asked(phone, {
      productId: t.bread,
      quantityMilli: '3000',
      reason: 'expired',
    });
    // 120 bottles at ₦200 are ₦24,000, above ₦20,000.
    const big = await asked(phone, {
      productId: t.water,
      quantityMilli: '120000',
      reason: 'damaged',
    });
    expect([theft.status, bread.status, big.status]).toEqual([
      'pending_approval',
      'pending_approval',
      'pending_approval',
    ]);
    expect(await seen(t.owner, bread.id)).toMatchObject({ costMissing: true, valueKobo: null });
    expect(await seen(t.owner, big.id)).toMatchObject({ valueKobo: '2400000' });
    expect(await ledgerOf(t.water)).toEqual([]);
    const told = await rows<{ user_id: string }>(
      `SELECT user_id FROM notifications WHERE tenant_id = $1 AND type = 'approval_requested'
        AND entity_id = $2`,
      [t.world.tenantId, big.id],
    );
    expect(told.map((row) => row.user_id).sort()).toEqual(
      [t.world.owner.userId, t.world.manager.userId].sort(),
    );

    const manager = await managerOf();
    const waiting = await read<StockWriteOffRow[]>(
      await manager.get(`/mart/write-offs/to-approve?stationId=${t.world.stationId}`),
    );
    expect(waiting.map((row) => row.id).sort()).toEqual([theft.id, bread.id, big.id].sort());
    // The storekeeper asks but does not approve; the manager only within the limit, with a cost.
    expect((await decide(phone, theft.id, 'approve')).status).toBe(403);
    expect(waiting.find((row) => row.id === big.id)).toMatchObject({ mayDecide: false });
    const above = await decide(manager, big.id, 'approve');
    expect(above.status).toBe(409);
    expect(await codeOf(above)).toBe('ABOVE_YOUR_LIMIT');
    expect(await codeOf(await decide(manager, bread.id, 'approve'))).toBe('ABOVE_YOUR_LIMIT');

    const approved = await read<StockWriteOffRow>(
      await decide(manager, theft.id, 'approve', 'Seen on camera'),
    );
    expect(approved).toMatchObject({ status: 'posted', decisionNote: 'Seen on camera' });
    const rejected = await read<StockWriteOffRow>(
      await decide(t.owner, big.id, 'reject', 'Count them first'),
    );
    expect(rejected.status).toBe('rejected');
    expect((await ledgerOf(t.water)).map((row) => [row.entry_type, row.quantity_milli])).toEqual([
      ['write_off', '-1000'],
    ]);
    expect(await stockOf(t.water)).toMatchObject({ onHandMilli: '199000' });
    const decided = await rows<{ user_id: string }>(
      `SELECT user_id FROM notifications WHERE tenant_id = $1 AND type = 'approval_decided'
        AND entity_id = $2`,
      [t.world.tenantId, theft.id],
    );
    expect(decided.map((row) => row.user_id)).toEqual([t.world.attendant.userId]);
  });

  it('INV-07 ROLE-03 BR-APR-04 whoever asked for a write-off does not decide it', async () => {
    await received(t.water, '24000', '20000');
    const manager = await managerOf();
    const own = await asked(manager, {
      productId: t.water,
      quantityMilli: '1000',
      reason: 'theft',
    });
    expect(own.mayDecide).toBe(false);
    const refused = await decide(manager, own.id, 'approve');
    expect(refused.status).toBe(409);
    expect(await codeOf(refused)).toBe('OWN_WRITE_OFF');
    expect(await seen(t.owner, own.id)).toMatchObject({ mayDecide: true });
    expect((await decide(t.owner, own.id, 'approve')).status).toBe(200);
  });

  it('PLT-11 INV-07 an approved and a refused write-off are audited, with who decided and why', async () => {
    await received(t.water, '24000', '20000');
    const phone = await storekeeper();
    const ask = () => asked(phone, { productId: t.water, quantityMilli: '1000', reason: 'theft' });
    const [lost, found] = [await ask(), await ask()];
    expect((await decide(t.owner, lost.id, 'approve', 'Seen on camera')).status).toBe(200);
    expect((await decide(t.owner, found.id, 'reject', 'It was behind the fridge')).status).toBe(
      200,
    );
    const entries = await rows(
      `SELECT action, entity_id, user_id, before, after, reason FROM audit_log
        WHERE tenant_id = $1 AND action IN ('stock_write_off.approve', 'stock_write_off.reject')
        ORDER BY seq`,
      [t.world.tenantId],
    );
    const before = { status: 'pending_approval' };
    const user_id = t.world.owner.userId;
    expect(entries).toEqual([
      {
        action: 'stock_write_off.approve',
        entity_id: lost.id,
        user_id,
        before,
        after: expect.objectContaining({ status: 'posted' }),
        reason: 'Seen on camera',
      },
      {
        action: 'stock_write_off.reject',
        entity_id: found.id,
        user_id,
        before,
        after: expect.objectContaining({ status: 'rejected' }),
        reason: 'It was behind the fridge',
      },
    ]);
  });

  it('INV-07 BR-MRT-05 a write-off counts at the time it was asked for, once approved: a count in between stands', async () => {
    await received(t.water, '24000', '20000');
    const phone = await storekeeper();
    // Three bottles stolen, asked for before the count; they are already off the shelf.
    const theft = await asked(phone, {
      productId: t.water,
      quantityMilli: '3000',
      reason: 'theft',
    });
    const count = await made<StockCountDetail>(t.owner, '/mart/stock-counts', {
      stationId: t.world.stationId,
      kind: 'cycle',
      productIds: [t.water],
    });
    const manager = await managerOf();
    await made(manager, `/mart/stock-counts/${count.id}/entries`, {
      entries: [{ id: randomUUID(), productId: t.water, countedMilli: '21000' }],
    });
    await made(t.owner, `/mart/stock-counts/${count.id}/submit`, {});
    expect(await stockOf(t.water)).toMatchObject({ onHandMilli: '21000' });

    expect((await decide(manager, theft.id, 'approve')).status).toBe(200);
    const ledger = await ledgerOf(t.water);
    expect(ledger.map((row) => [row.entry_type, row.quantity_milli])).toEqual([
      ['write_off', '-3000'],
      ['count', '-3000'],
      ['count_correction', '3000'],
    ]);
    expect(ledger[0]!.occurred_at.toISOString()).toBe(theft.requestedAt);
    // The count saw the bottles gone, so they are not taken off twice.
    expect(await stockOf(t.water)).toMatchObject({ onHandMilli: '21000' });
  });

  it('INV-07 a write-off asked for on the phone offline is dated when it was made there', async () => {
    await received(t.water, '24000', '20000');
    await storekeeper();
    const result = await put('stock_write_offs', 10, {
      product_id: t.water,
      quantity_milli: '1000',
      reason: 'expired',
      note: 'Past its date',
    });
    expect(result).toMatchObject({ status: 'applied' });
    const [stored] = await rows<{
      status: string;
      requested_at: Date;
      requested_by: string;
      device_id: string;
      value_kobo: string | null;
    }>(
      'SELECT status, requested_at, requested_by, device_id, value_kobo FROM stock_write_offs WHERE id = $1',
      [result.id],
    );
    // BR-MRT-01 by time: at minute 10 the water had not been received yet (the receipt is dated now), so
    // its cost was missing then, and a write-off without a cost always waits for approval.
    expect(stored).toMatchObject({
      status: 'pending_approval',
      value_kobo: null,
      requested_by: t.world.attendant.userId,
      device_id: t.world.device.id,
    });
    expect(stored!.requested_at.toISOString()).toBe(at(10).toISOString());
    // Without stock.writeoff.request, the upload is refused, never dropped (a cashier only).
    await rows(
      `DELETE FROM role_assignments WHERE tenant_id = $1 AND membership_id = $2 AND role = 'storekeeper'`,
      [t.world.tenantId, t.world.attendant.membershipId],
    );
    expect(
      await put('stock_write_offs', 11, {
        product_id: t.water,
        quantity_milli: '1000',
        reason: 'expired',
        note: '',
      }),
    ).toMatchObject({ status: 'rejected' });
  });

  it('INV-06 INV-07 only an owner sets the station limit, audited old and new; the limit when asked for decides', async () => {
    await received(t.water, '200000', '20000');
    const manager = await managerOf();
    const phone = await storekeeper();
    expect(
      await read<StockAdjustmentLimitRow>(
        await manager.get(`/mart/adjustment-limit?stationId=${t.world.stationId}`),
      ),
    ).toMatchObject({ limitKobo: '2000000', set: false });
    const body = { stationId: t.world.stationId, limitKobo: '3000000' };
    expect((await manager.request('PUT', '/mart/adjustment-limit', body)).status).toBe(403);
    const set = await t.owner.request('PUT', '/mart/adjustment-limit', body);
    expect(set.status).toBe(200);
    expect(await read<StockAdjustmentLimitRow>(set)).toMatchObject({
      limitKobo: '3000000',
      set: true,
    });
    const [audit] = await rows<{ before: object; after: object }>(
      `SELECT before, after FROM audit_log WHERE tenant_id = $1 AND action = 'stock_adjustment_limit.set'`,
    );
    expect(audit).toMatchObject({
      before: { limitKobo: '2000000' },
      after: { limitKobo: '3000000' },
    });

    // ₦24,000 now posts at once under ₦30,000, and the manager may approve up to it.
    const big = await asked(phone, {
      productId: t.water,
      quantityMilli: '120000',
      reason: 'damaged',
    });
    expect(big.status).toBe('posted');
    const theft = await asked(phone, {
      productId: t.water,
      quantityMilli: '125000',
      reason: 'theft',
    });
    // Lowered after it was asked for: the ₦30,000 in force then still decides it.
    expect(
      (await t.owner.request('PUT', '/mart/adjustment-limit', { ...body, limitKobo: '100000' }))
        .status,
    ).toBe(200);
    expect(await seen(manager, theft.id)).toMatchObject({ mayDecide: true });
    expect((await decide(manager, theft.id, 'approve')).status).toBe(200);
    // A count submitted now is judged by ₦1,000.
    const count = await made<StockCountDetail>(t.owner, '/mart/stock-counts', {
      stationId: t.world.stationId,
      kind: 'cycle',
      productIds: [t.water],
    });
    // The ledger says -45 bottles; 1 is found: +46 at ₦200 is ₦9,200, within ₦20,000 but not ₦1,000.
    await made(manager, `/mart/stock-counts/${count.id}/entries`, {
      entries: [{ id: randomUUID(), productId: t.water, countedMilli: '1000' }],
    });
    const submitted = await made<StockCountDetail>(
      t.owner,
      `/mart/stock-counts/${count.id}/submit`,
      {},
    );
    expect(submitted.status).toBe('pending_approval');
  });
});

describe('write-off photos', () => {
  const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);
  const photo = (writeOffId: string) => ({
    id: randomUUID(),
    docType: 'write_off_photo',
    entityId: writeOffId,
    nozzleId: null,
    contentType: 'image/jpeg',
    sizeBytes: JPEG.length,
  });

  it('INV-07 a photo of the goods is kept with the write-off, added by whoever may ask for write-offs there', async () => {
    await received(t.water, '24000', '20000');
    const ownersOne = await asked(t.owner, {
      productId: t.water,
      quantityMilli: '1000',
      reason: 'expired',
    });
    // The attendant does not keep the store yet: the write-off is not theirs to see.
    expect((await t.cashier.post('/documents/uploads', photo(ownersOne.id))).status).toBe(404);

    const phone = await storekeeper();
    const saved = await put(
      'stock_write_offs',
      5,
      {
        product_id: t.water,
        quantity_milli: '2000',
        reason: 'damaged',
        note: 'Crushed in the store',
      },
      t.world.attendant,
      phone,
    );
    expect(saved).toMatchObject({ status: 'applied' });
    const input = photo(saved.id);
    const answer = await read<DocumentUpload>(await phone.post('/documents/uploads', input));
    expect(answer.status).toBe('upload');
    if (answer.status !== 'upload') return;
    const sent = await fetch(answer.uploadUrl, {
      method: 'PUT',
      headers: answer.headers,
      body: Buffer.from(JPEG),
    });
    expect(sent.status).toBe(200);
    expect((await phone.post('/documents/stored', input)).status).toBe(204);
    expect(
      await rows<{ doc_type: string; entity_type: string; nozzle_id: string | null }>(
        'SELECT doc_type, entity_type, nozzle_id FROM documents WHERE id = $1',
        [input.id],
      ),
    ).toEqual([{ doc_type: 'write_off_photo', entity_type: 'write_off', nozzle_id: null }]);
    // The manager who decides sees it on the write-off.
    expect(await seen(await managerOf(), saved.id)).toMatchObject({ photoId: input.id });
  });
});
