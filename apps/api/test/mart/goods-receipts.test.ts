// INV-03, INV-04, BR-MRT-01, INV-11: goods received at a station, against an order (in parts) or without one,
// from a phone through /sync/upload or from the back office; approval above 10%; reversal; stock and cost.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type {
  GoodsReceiptRow,
  PurchaseOrderRow,
  RecentGoodsReceipts,
  StockCountDetail,
  StockLevelRow,
  SupplierPriceRow,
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

async function supplierId() {
  return (
    await made<{ id: string }>(t.owner, '/mart/suppliers', {
      name: 'Chivita Distributors',
      contactName: 'Ada Obi',
      phone: '08030000000',
      email: 'orders@chivita.example',
      address: '12 Oba Akran Avenue, Ikeja',
      paymentTermsDays: 30,
      bankName: 'Zenith Bank',
      bankAccountNumber: '1012345678',
      bankAccountName: 'Chivita Distributors Ltd',
    })
  ).id;
}

/** A sent order: 100 loaves at ₦250, 10 packs of 12 water at ₦2,400. */
async function sentOrder(supplier: string) {
  const draft = await made<PurchaseOrderRow>(t.owner, '/mart/purchase-orders', {
    stationId: t.world.stationId,
    supplierId: supplier,
    expectedOn: null,
    note: '',
    lines: [
      { productId: t.bread, unitId: null, quantityMilli: '100000', unitCostKobo: '25000' },
      { productId: t.water, unitId: t.crate, quantityMilli: '10000', unitCostKobo: '240000' },
    ],
  });
  const sent = await made<PurchaseOrderRow>(t.owner, `/mart/purchase-orders/${draft.id}/send`, {
    email: null,
  });
  const [bread, water] = sent.lines;
  return { order: sent, bread: bread!.id, water: water!.id };
}

const upload = (supplier: string, orderId: string | null, lines: object[], more: object = {}) => ({
  supplier_id: supplier,
  order_id: orderId,
  supplier_invoice_no: 'INV-889',
  note: '',
  lines: JSON.stringify(lines),
  ...more,
});
/** The upload as PowerSync sends it when these columns are null on the phone: without their keys. */
const leaveOut = (data: Record<string, unknown>, ...keys: string[]) =>
  Object.fromEntries(Object.entries(data).filter(([key]) => !keys.includes(key)));
const receiptLine = (
  orderLineId: string | null,
  productId: string,
  unitId: string | null,
  quantityMilli: string,
  unitCostKobo: string,
  more: object = {},
) => ({
  orderLineId,
  productId,
  unitId,
  quantityMilli,
  unitCostKobo,
  batchNo: '',
  expiresOn: null,
  ...more,
});

const stockOf = async (as: ApiClient, productId: string) =>
  (await read<StockLevelRow[]>(await as.get(`/mart/stock?stationId=${t.world.stationId}`))).find(
    (row) => row.productId === productId,
  )!;
const orderOf = async (id: string) =>
  read<PurchaseOrderRow>(await t.owner.get(`/mart/purchase-orders/${id}`));
const receiptOf = async (id: string) =>
  read<GoodsReceiptRow>(await t.owner.get(`/mart/goods-receipts/${id}`));

describe('receiving goods', () => {
  it('INV-03 BR-MRT-01 a phone receives an order in two parts; exactly 10% above needs no approval; stock and average follow', async () => {
    const phone = await storekeeper();
    const supplier = await supplierId();
    const { order, bread } = await sentOrder(supplier);

    const first = await put(
      'goods_receipts',
      5,
      upload(supplier, order.id, [receiptLine(bread, t.bread, null, '55000', '25000')]),
      t.world.attendant,
      phone,
    );
    expect(first).toMatchObject({ status: 'applied' });
    expect((await orderOf(order.id)).status).toBe('partly_received');

    // 55 + 55 = 110 of 100 ordered, and ₦275 against ₦250: both exactly 10% above.
    const second = await put(
      'goods_receipts',
      10,
      upload(supplier, order.id, [receiptLine(bread, t.bread, null, '55000', '27500')]),
      t.world.attendant,
      phone,
    );
    expect(second).toMatchObject({ status: 'applied' });
    const receipt = await receiptOf(second.id);
    expect(receipt).toMatchObject({
      status: 'posted',
      supplierInvoiceNo: 'INV-889',
      receivedBy: t.world.attendant.userId,
      totalKobo: '1512500',
    });
    expect(receipt.lines[0]).toMatchObject({ quantityOver: false, costOver: false });

    const after = await orderOf(order.id);
    expect(after.lines[0]).toMatchObject({ receivedBaseMilli: '110000', waitingBaseMilli: '0' });
    // The water line is not received yet.
    expect(after.status).toBe('partly_received');

    // 55 at ₦250 and 55 at ₦275: ₦262.50 a loaf, in millikobo, for the owner only.
    expect(await stockOf(t.owner, t.bread)).toMatchObject({
      onHandMilli: '110000',
      averageMillikobo: '26250000',
      costMissing: false,
    });
    const ledger = await rows<{ quantity_milli: string; occurred_at: Date }>(
      `SELECT quantity_milli, occurred_at FROM stock_ledger
        WHERE tenant_id = $1 AND product_id = $2 AND entry_type = 'receipt' ORDER BY occurred_at`,
      [t.world.tenantId, t.bread],
    );
    expect(ledger.map((row) => row.quantity_milli)).toEqual(['55000', '55000']);
    // Dated when the goods came in on the phone, not when they synced.
    expect(ledger.map((row) => row.occurred_at.toISOString())).toEqual([
      at(5).toISOString(),
      at(10).toISOString(),
    ]);
  });

  it('INV-03 the phone reads the station’s recent receipts live, whoever received them, with no costs or quantities', async () => {
    // Found on the walk (1 Jan): the sync rules send a device only its own receipts.
    const phone = await storekeeper();
    const supplier = await supplierId();
    const { order, bread } = await sentOrder(supplier);
    const fromPhone = await put(
      'goods_receipts',
      5,
      upload(supplier, order.id, [receiptLine(bread, t.bread, null, '10000', '25000')]),
      t.world.attendant,
      phone,
    );
    expect(fromPhone).toMatchObject({ status: 'applied' });
    // Then the owner receives goods without an order in the back office.
    const byOwner = await made<GoodsReceiptRow>(t.owner, '/mart/goods-receipts', {
      stationId: t.world.stationId,
      supplierId: supplier,
      orderId: null,
      supplierInvoiceNo: '',
      note: '',
      lines: [
        {
          orderLineId: null,
          productId: t.water,
          unitId: null,
          quantityMilli: '6000',
          unitCostKobo: '20000',
          batchNo: '',
          expiresOn: null,
        },
        {
          orderLineId: null,
          productId: t.bread,
          unitId: null,
          quantityMilli: '1000',
          unitCostKobo: '25000',
          batchNo: '',
          expiresOn: null,
        },
      ],
    });
    const response = await phone.get(`/mart/goods-receipts/recent?stationId=${t.world.stationId}`);
    expect(response.status).toBe(200);
    const recent = await read<RecentGoodsReceipts>(response);
    expect(
      recent.receipts.map((one) => [one.id, one.orderNumber, one.status, one.lineCount]),
    ).toEqual([
      [byOwner.id, null, 'posted', 2],
      [fromPhone.id, order.number, 'posted', 1],
    ]);
    expect(recent.receipts[0]!.supplierName).toMatch(/^Chivita/);
    expect(JSON.stringify(recent)).not.toMatch(/cost|Kobo|quantity/i);
    // Another station: it does not exist for them.
    expect(
      (await phone.get(`/mart/goods-receipts/recent?stationId=${t.world.otherStationId}`)).status,
    ).toBe(404);
  });

  it('INV-03 a phone leaves out the columns that are null: no note, no invoice number, no order', async () => {
    // PowerSync sends no key for a column that is null on the device (found on the phone walk, 30 Dec).
    const phone = await storekeeper();
    const supplier = await supplierId();
    const { order, bread } = await sentOrder(supplier);
    const againstOrder = leaveOut(
      upload(supplier, order.id, [receiptLine(bread, t.bread, null, '10000', '25000')]),
      'note',
      'supplier_invoice_no',
    );
    const first = await put('goods_receipts', 5, againstOrder, t.world.attendant, phone);
    expect(first).toMatchObject({ status: 'applied' });
    expect(await receiptOf(first.id)).toMatchObject({
      status: 'posted',
      orderId: order.id,
      supplierInvoiceNo: null,
      note: null,
    });

    const withoutOrder = leaveOut(
      upload(supplier, null, [receiptLine(null, t.bread, null, '2000', '25000')]),
      'order_id',
      'note',
      'supplier_invoice_no',
    );
    const second = await put('goods_receipts', 6, withoutOrder, t.world.attendant, phone);
    expect(second).toMatchObject({ status: 'applied' });
    expect(await receiptOf(second.id)).toMatchObject({ status: 'posted', orderId: null });
    expect((await stockOf(t.owner, t.bread)).onHandMilli).toBe('12000');
  });

  it('INV-03 BR-MRT-01 a pack is received in its base unit; the cost is the pack cost over its factor; never received shows Cost missing', async () => {
    const supplier = await supplierId();
    const manager = await managerOf();
    const done = await made<GoodsReceiptRow>(manager, '/mart/goods-receipts', {
      stationId: t.world.stationId,
      supplierId: supplier,
      orderId: null,
      supplierInvoiceNo: '',
      note: 'No order',
      lines: [receiptLine(null, t.water, t.crate, '2000', '240000')],
    });
    expect(done.status).toBe('posted');
    // Two packs of 12: 24 bottles at ₦200.
    expect(await stockOf(t.owner, t.water)).toMatchObject({
      onHandMilli: '24000',
      averageMillikobo: '20000000',
    });
    // A manager sees the stock, not the average (supplier.manage).
    expect(await stockOf(manager, t.water)).toMatchObject({
      onHandMilli: '24000',
      averageMillikobo: null,
      costMissing: false,
    });
    expect(await stockOf(t.owner, t.bread)).toMatchObject({
      onHandMilli: '0',
      averageMillikobo: null,
      costMissing: true,
    });
  });

  it('INV-04 above 10% the goods wait on the premises, not in stock, until someone other than the receiver approves', async () => {
    const phone = await storekeeper();
    const manager = await managerOf();
    const supplier = await supplierId();
    const { order, water } = await sentOrder(supplier);

    // 12 packs of 10 ordered: 20% above.
    const over = await put(
      'goods_receipts',
      5,
      upload(supplier, order.id, [receiptLine(water, t.water, t.crate, '12000', '240000')]),
      t.world.attendant,
      phone,
    );
    expect(over).toMatchObject({ status: 'applied' });
    expect((await receiptOf(over.id)).status).toBe('pending_approval');
    expect(await stockOf(t.owner, t.water)).toMatchObject({ onHandMilli: '0', costMissing: true });
    expect((await orderOf(order.id)).lines[1]).toMatchObject({
      receivedBaseMilli: '0',
      waitingBaseMilli: '144000',
    });

    const asked = await rows<{ user_id: string; record: string }>(
      `SELECT user_id, params->>'record' AS record FROM notifications
        WHERE tenant_id = $1 AND type = 'approval_requested' AND entity_id = $2`,
      [t.world.tenantId, over.id],
    );
    expect(asked.map((row) => row.user_id).sort()).toEqual(
      [t.world.owner.userId, t.world.manager.userId].sort(),
    );
    expect(asked.every((row) => row.record === 'goods_receipt')).toBe(true);

    const waiting = await read<GoodsReceiptRow[]>(
      await manager.get(`/mart/goods-receipts/to-approve?stationId=${t.world.stationId}`),
    );
    expect(waiting.map((row) => row.id)).toEqual([over.id]);

    // A rejection needs a reason.
    expect(
      (await manager.post(`/mart/goods-receipts/${over.id}/decide`, { decision: 'reject' })).status,
    ).toBe(400);
    const approved = await made<GoodsReceiptRow>(
      manager,
      `/mart/goods-receipts/${over.id}/decide`,
      { decision: 'approve', note: 'Supplier sent two extra, we keep them' },
    );
    expect(approved).toMatchObject({ status: 'posted', decisionNote: expect.any(String) });
    expect(await stockOf(t.owner, t.water)).toMatchObject({
      onHandMilli: '144000',
      averageMillikobo: '20000000',
    });
    expect((await orderOf(order.id)).lines[1]).toMatchObject({
      receivedBaseMilli: '144000',
      waitingBaseMilli: '0',
    });
    const told = await rows<{ user_id: string }>(
      `SELECT user_id FROM notifications
        WHERE tenant_id = $1 AND type = 'approval_decided' AND entity_id = $2`,
      [t.world.tenantId, over.id],
    );
    expect(told.map((row) => row.user_id)).toEqual([t.world.attendant.userId]);
    // Twice is refused.
    expect(
      (await t.owner.post(`/mart/goods-receipts/${over.id}/decide`, { decision: 'approve' }))
        .status,
    ).toBe(409);
  });

  it('INV-04 ROLE-03 BR-APR-04 nobody approves goods they received; the check counts what came before on the line', async () => {
    const manager = await managerOf();
    const supplier = await supplierId();
    const { order, water } = await sentOrder(supplier);
    const receive = (quantityMilli: string, unitCostKobo = '240000') =>
      made<GoodsReceiptRow>(manager, '/mart/goods-receipts', {
        stationId: t.world.stationId,
        supplierId: supplier,
        orderId: order.id,
        supplierInvoiceNo: '',
        note: '',
        lines: [receiptLine(water, t.water, t.crate, quantityMilli, unitCostKobo)],
      });
    expect((await receive('10000')).status).toBe('posted');
    // 1.5 packs more is 115% of the line with what came before.
    const extra = await receive('1500');
    expect(extra.status).toBe('pending_approval');
    expect(extra.lines[0]).toMatchObject({ quantityOver: true, costOver: false });

    const own = await manager.post(`/mart/goods-receipts/${extra.id}/decide`, {
      decision: 'approve',
    });
    expect(own.status).toBe(409);
    expect(await read<{ code: string }>(own)).toMatchObject({ code: 'OWN_RECEIPT' });
    expect(
      (await t.owner.post(`/mart/goods-receipts/${extra.id}/decide`, { decision: 'approve' }))
        .status,
    ).toBe(200);
  });

  it('INV-04 a cost more than 10% above the order line waits for approval', async () => {
    const manager = await managerOf();
    const supplier = await supplierId();
    const { order, bread } = await sentOrder(supplier);
    const done = await made<GoodsReceiptRow>(manager, '/mart/goods-receipts', {
      stationId: t.world.stationId,
      supplierId: supplier,
      orderId: order.id,
      supplierInvoiceNo: '',
      note: '',
      // ₦275.01 against ₦250.
      lines: [receiptLine(bread, t.bread, null, '10000', '27501')],
    });
    expect(done.status).toBe('pending_approval');
    expect(done.lines[0]).toMatchObject({ quantityOver: false, costOver: true });
  });

  it('INV-03 a wrong receipt is reversed whole with a reason, at the time it came in; the order and stock go back', async () => {
    const phone = await storekeeper();
    const supplier = await supplierId();
    const { order, bread } = await sentOrder(supplier);
    const got = await put(
      'goods_receipts',
      5,
      upload(supplier, order.id, [receiptLine(bread, t.bread, null, '40000', '25000')]),
      t.world.attendant,
      phone,
    );
    expect(got).toMatchObject({ status: 'applied' });
    expect(
      (await t.owner.post(`/mart/goods-receipts/${got.id}/reverse`, { reason: '' })).status,
    ).toBe(400);
    const reversed = await made<GoodsReceiptRow>(
      t.owner,
      `/mart/goods-receipts/${got.id}/reverse`,
      { reason: 'Entered against the wrong order' },
    );
    expect(reversed).toMatchObject({
      status: 'reversed',
      reverseReason: 'Entered against the wrong order',
    });
    expect(await stockOf(t.owner, t.bread)).toMatchObject({ onHandMilli: '0' });
    const order2 = await orderOf(order.id);
    expect(order2.status).toBe('sent');
    expect(order2.lines[0]).toMatchObject({ receivedBaseMilli: '0' });
    const entries = await rows<{ entry_type: string; quantity_milli: string; same: boolean }>(
      `SELECT r.entry_type, r.quantity_milli, r.occurred_at = o.occurred_at AS same
         FROM stock_ledger r JOIN stock_ledger o ON o.id = r.reverses_id
        WHERE r.tenant_id = $1 AND r.entry_type = 'reversal'`,
    );
    expect(entries).toEqual([{ entry_type: 'reversal', quantity_milli: '-40000', same: true }]);
    const [audit] = await rows<{ reason: string }>(
      `SELECT reason FROM audit_log WHERE tenant_id = $1 AND action = 'goods_receipt.reverse'`,
    );
    expect(audit!.reason).toBe('Entered against the wrong order');
    // Only once.
    expect(
      (await t.owner.post(`/mart/goods-receipts/${got.id}/reverse`, { reason: 'Again' })).status,
    ).toBe(409);
  });

  it('INV-03 INV-09 an item that tracks expiry needs its expiry date; others keep no batch', async () => {
    const phone = await storekeeper();
    const supplier = await supplierId();
    await rows(`UPDATE products SET track_expiry = true WHERE tenant_id = $1 AND id = $2`, [
      t.world.tenantId,
      t.bread,
    ]);
    const missing = await put(
      'goods_receipts',
      5,
      upload(supplier, null, [receiptLine(null, t.bread, null, '10000', '25000')]),
      t.world.attendant,
      phone,
    );
    expect(missing).toMatchObject({ status: 'rejected', code: 'EXPIRY_MISSING' });
    const ok = await put(
      'goods_receipts',
      6,
      upload(supplier, null, [
        receiptLine(null, t.bread, null, '10000', '25000', {
          batchNo: 'B-17',
          expiresOn: '2027-01-04',
        }),
        receiptLine(null, t.water, null, '6000', '20000', {
          batchNo: 'W-1',
          expiresOn: '2027-06-01',
        }),
      ]),
      t.world.attendant,
      phone,
    );
    expect(ok).toMatchObject({ status: 'applied' });
    const lines = (await receiptOf(ok.id)).lines;
    expect(lines[0]).toMatchObject({ batchNo: 'B-17', expiresOn: '2027-01-04' });
    expect(lines[1]).toMatchObject({ batchNo: null, expiresOn: null });
  });

  it('INV-03 INV-02 a receipt needs a sent order of its supplier, and an order with goods received cannot be cancelled', async () => {
    const manager = await managerOf();
    const supplier = await supplierId();
    const draft = await made<PurchaseOrderRow>(t.owner, '/mart/purchase-orders', {
      stationId: t.world.stationId,
      supplierId: supplier,
      expectedOn: null,
      note: '',
      lines: [{ productId: t.bread, unitId: null, quantityMilli: '1000', unitCostKobo: '25000' }],
    });
    const body = (orderId: string, orderLineId: string) => ({
      stationId: t.world.stationId,
      supplierId: supplier,
      orderId,
      supplierInvoiceNo: '',
      note: '',
      lines: [receiptLine(orderLineId, t.bread, null, '1000', '25000')],
    });
    const early = await manager.post('/mart/goods-receipts', body(draft.id, draft.lines[0]!.id));
    expect(early.status).toBe(400);
    expect(await read<{ code: string }>(early)).toMatchObject({ code: 'ORDER_NOT_SENT' });

    const { order, bread } = await sentOrder(supplier);
    // A line of the order with another item is refused.
    expect(
      (
        await manager.post('/mart/goods-receipts', {
          ...body(order.id, bread),
          lines: [receiptLine(bread, t.water, null, '1000', '20000')],
        })
      ).status,
    ).toBe(400);
    // Goods waiting for approval count as received: 120 of 100 loaves.
    const waiting = await made<GoodsReceiptRow>(manager, '/mart/goods-receipts', {
      ...body(order.id, bread),
      lines: [receiptLine(bread, t.bread, null, '120000', '25000')],
    });
    expect(waiting.status).toBe('pending_approval');
    expect((await orderOf(order.id)).status).toBe('sent');
    expect(
      (await t.owner.post(`/mart/purchase-orders/${order.id}/cancel`, { reason: 'Changed mind' }))
        .status,
    ).toBe(409);
  });

  it('INV-04 a receipt against an order refuses a line that names no order line, so nothing escapes the 10%', async () => {
    const manager = await managerOf();
    const supplier = await supplierId();
    const { order, bread } = await sentOrder(supplier);
    // 100 loaves on the order's line and 500 more, at ₦900, on a line without one.
    const lines = [
      receiptLine(bread, t.bread, null, '100000', '25000'),
      receiptLine(null, t.bread, null, '500000', '90000'),
    ];
    const refused = await manager.post('/mart/goods-receipts', {
      stationId: t.world.stationId,
      supplierId: supplier,
      orderId: order.id,
      supplierInvoiceNo: '',
      note: '',
      lines,
    });
    expect(refused.status).toBe(400);
    expect(await read<{ code: string }>(refused)).toMatchObject({ code: 'NOT_ON_ORDER' });
    // From a phone, too: the upload is refused and kept, never dropped.
    const phone = await storekeeper();
    const result = await put(
      'goods_receipts',
      5,
      upload(supplier, order.id, lines),
      t.world.attendant,
      phone,
    );
    expect(result).toMatchObject({ status: 'rejected', code: 'NOT_ON_ORDER' });
    expect(await stockOf(t.owner, t.bread)).toMatchObject({ onHandMilli: '0' });
  });

  it('INV-04 INV-09 one delivery brings an order line with two expiry dates; the 10% is checked on their sum', async () => {
    const phone = await storekeeper();
    const supplier = await supplierId();
    await rows(`UPDATE products SET track_expiry = true WHERE tenant_id = $1 AND id = $2`, [
      t.world.tenantId,
      t.bread,
    ]);
    const parts = (first: string, second: string) => [
      receiptLine(null, t.bread, null, first, '25000', { batchNo: 'B-1', expiresOn: '2027-01-04' }),
      receiptLine(null, t.bread, null, second, '25000', {
        batchNo: 'B-2',
        expiresOn: '2027-01-06',
      }),
    ];
    const onLine = (lines: object[], orderLineId: string) =>
      lines.map((line) => ({ ...line, orderLineId }));

    // 60 + 50 = 110 of 100 ordered: exactly 10% above, so it posts, as two batches.
    const one = await sentOrder(supplier);
    const fits = await put(
      'goods_receipts',
      5,
      upload(supplier, one.order.id, onLine(parts('60000', '50000'), one.bread)),
      t.world.attendant,
      phone,
    );
    expect(fits).toMatchObject({ status: 'applied' });
    const posted = await receiptOf(fits.id);
    expect(posted.status).toBe('posted');
    expect(posted.lines.map((line) => line.expiresOn)).toEqual(['2027-01-04', '2027-01-06']);
    expect((await orderOf(one.order.id)).lines[0]).toMatchObject({ receivedBaseMilli: '110000' });

    // 60 + 51 = 111: the second part takes the line above 10%, so the receipt waits.
    const two = await sentOrder(supplier);
    const over = await put(
      'goods_receipts',
      6,
      upload(supplier, two.order.id, onLine(parts('60000', '51000'), two.bread)),
      t.world.attendant,
      phone,
    );
    const waiting = await receiptOf(over.id);
    expect(waiting.status).toBe('pending_approval');
    expect(waiting.lines.map((line) => line.quantityOver)).toEqual([false, true]);

    // Twice with the same expiry, or an item that does not track expiry twice, is refused.
    const same = await put(
      'goods_receipts',
      7,
      upload(supplier, two.order.id, [
        receiptLine(two.bread, t.bread, null, '1000', '25000', { expiresOn: '2027-01-04' }),
        receiptLine(two.bread, t.bread, null, '1000', '25000', { expiresOn: '2027-01-04' }),
      ]),
      t.world.attendant,
      phone,
    );
    expect(same).toMatchObject({ status: 'rejected' });
    const water = await put(
      'goods_receipts',
      8,
      upload(supplier, two.order.id, [
        receiptLine(two.water, t.water, t.crate, '1000', '240000', { expiresOn: '2027-01-04' }),
        receiptLine(two.water, t.water, t.crate, '1000', '240000', { expiresOn: '2027-02-04' }),
      ]),
      t.world.attendant,
      phone,
    );
    expect(water).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
  });

  it('INV-04 a phone that was offline received against an order cancelled meanwhile: the receipt waits, the order stays cancelled', async () => {
    const phone = await storekeeper();
    const manager = await managerOf();
    const supplier = await supplierId();
    const { order, bread } = await sentOrder(supplier);
    const cancelled = await t.owner.post(`/mart/purchase-orders/${order.id}/cancel`, {
      reason: 'Supplier out of stock',
    });
    expect(cancelled.status).toBe(200);

    const result = await put(
      'goods_receipts',
      5,
      upload(supplier, order.id, [receiptLine(bread, t.bread, null, '50000', '25000')]),
      t.world.attendant,
      phone,
    );
    expect(result).toMatchObject({ status: 'applied' });
    const receipt = await receiptOf(result.id);
    expect(receipt).toMatchObject({ status: 'pending_approval', orderCancelled: true });
    expect(receipt.lines[0]).toMatchObject({ quantityOver: false, costOver: false });
    expect(await stockOf(t.owner, t.bread)).toMatchObject({ onHandMilli: '0' });

    // The back office still may not receive against the cancelled order.
    const office = await manager.post('/mart/goods-receipts', {
      stationId: t.world.stationId,
      supplierId: supplier,
      orderId: order.id,
      supplierInvoiceNo: '',
      note: '',
      lines: [receiptLine(bread, t.bread, null, '1000', '25000')],
    });
    expect(office.status).toBe(400);
    expect(await read<{ code: string }>(office)).toMatchObject({ code: 'ORDER_NOT_SENT' });

    const approved = await manager.post(`/mart/goods-receipts/${result.id}/decide`, {
      decision: 'approve',
      note: '',
    });
    expect(approved.status).toBeLessThan(300);
    expect(await stockOf(t.owner, t.bread)).toMatchObject({ onHandMilli: '50000' });
    expect((await orderOf(order.id)).status).toBe('cancelled');
  });

  it('INV-11 a supplier’s prices come from goods in stock, for supplier.manage only', async () => {
    const manager = await managerOf();
    const supplier = await supplierId();
    await made<GoodsReceiptRow>(manager, '/mart/goods-receipts', {
      stationId: t.world.stationId,
      supplierId: supplier,
      orderId: null,
      supplierInvoiceNo: '',
      note: '',
      lines: [receiptLine(null, t.water, t.crate, '1000', '250000')],
    });
    const prices = await read<SupplierPriceRow[]>(
      await t.owner.get(`/mart/suppliers/${supplier}/prices`),
    );
    expect(prices).toEqual([
      expect.objectContaining({
        productId: t.water,
        unitName: 'Pack of 12',
        unitCostKobo: '250000',
      }),
    ]);
    expect((await manager.get(`/mart/suppliers/${supplier}/prices`)).status).toBe(403);
  });

  it('INV-03 NFR-03 the list gives the newest receipts asked for, at most 300', async () => {
    const supplier = await supplierId();
    for (const note of ['first', 'second'])
      await made<GoodsReceiptRow>(t.owner, '/mart/goods-receipts', {
        stationId: t.world.stationId,
        supplierId: supplier,
        orderId: null,
        supplierInvoiceNo: '',
        note,
        lines: [receiptLine(null, t.water, t.crate, '1000', '250000')],
      });
    const ask = (limit: number) =>
      t.owner.get(`/mart/goods-receipts?stationId=${t.world.stationId}&limit=${limit}`);
    const newest = await read<GoodsReceiptRow[]>(await ask(1));
    expect(newest.map((row) => [row.note, row.lines.length])).toEqual([['second', 1]]);
    expect((await ask(301)).status).toBe(400);
  });

  it('INV-03 PLT-01 a station of another business is not found', async () => {
    const response = await t.owner.get(
      '/mart/goods-receipts?stationId=00000000-0000-4000-8000-000000000000',
    );
    expect(response.status).toBe(404);
  });
});

describe('goods waiting for approval during a count', () => {
  it('INV-04 INV-05 the count shows what waits, and both approvals warn of the overlap with both quantities', async () => {
    const manager = await managerOf();
    const phone = await storekeeper();
    const supplier = await supplierId();
    const { order, bread } = await sentOrder(supplier);
    const receive = (quantityMilli: string) =>
      made<GoodsReceiptRow>(manager, '/mart/goods-receipts', {
        stationId: t.world.stationId,
        supplierId: supplier,
        orderId: order.id,
        supplierInvoiceNo: '',
        note: '',
        lines: [receiptLine(bread, t.bread, null, quantityMilli, '25000')],
      });
    expect((await receive('100000')).status).toBe('posted');
    // 120 loaves more than the order: they wait, and are not in stock.
    const extra = await receive('120000');
    expect(extra.status).toBe('pending_approval');

    const count = await made<StockCountDetail>(phone, '/mart/stock-counts', {
      stationId: t.world.stationId,
      kind: 'cycle',
      productIds: [t.bread],
    });
    expect(count.items.find((item) => item.productId === t.bread)).toMatchObject({
      waitingMilli: '120000',
    });
    // The counter counts the waiting loaves too: 120 more than the books, ₦30,000, so it waits.
    const entries = await phone.post(`/mart/stock-counts/${count.id}/entries`, {
      entries: [{ id: randomUUID(), productId: t.bread, countedMilli: '220000' }],
    });
    expect(entries.status).toBe(200);
    const submitted = await made<StockCountDetail>(
      phone,
      `/mart/stock-counts/${count.id}/submit`,
      {},
    );
    expect(submitted.status).toBe('pending_approval');

    const overlap = {
      productId: t.bread,
      receiptId: extra.id,
      countId: count.id,
      waitingMilli: '120000',
      countedMilli: '220000',
    };
    // At the receipt's approval.
    expect((await receiptOf(extra.id)).overlaps).toEqual([expect.objectContaining(overlap)]);
    expect(
      (await read<GoodsReceiptRow>(await manager.get(`/mart/goods-receipts/${extra.id}`))).overlaps,
    ).toEqual([expect.objectContaining(overlap)]);
    const asStorekeeper = await phone.get(`/mart/goods-receipts/${extra.id}`);
    if (asStorekeeper.status === 200)
      expect((await read<GoodsReceiptRow>(asStorekeeper)).overlaps).toEqual([]);
    // At the count's approval.
    const forOwner = await read<StockCountDetail>(
      await t.owner.get(`/mart/stock-counts/${count.id}`),
    );
    expect(forOwner.overlaps).toEqual([expect.objectContaining(overlap)]);
    expect(
      (await read<StockCountDetail>(await phone.get(`/mart/stock-counts/${count.id}`))).overlaps,
    ).toEqual([]);

    // Once the receipt is approved, the count's approver is still warned: the goods came in after the figure.
    expect(
      (await t.owner.post(`/mart/goods-receipts/${extra.id}/decide`, { decision: 'approve' }))
        .status,
    ).toBe(200);
    expect(
      (await read<StockCountDetail>(await t.owner.get(`/mart/stock-counts/${count.id}`))).overlaps,
    ).toEqual([expect.objectContaining(overlap)]);
  });
});
