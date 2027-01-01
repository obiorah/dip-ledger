// INV-10, ADR 0021 point 5: shop stock sent between the business's stations. It leaves the sender when it
// is sent and enters the receiver when it arrives, at the sender's average when it left; on the way it shows
// at both; a difference tells both stations' managers.
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { StockLevelRow, StockTransferRow, StockValuation } from '@dip-ledger/contracts';
import { signIn } from '../support/world.js';
import { at, deviceClient, put, read, rows, tillWorld, type ApiClient } from './till-world.js';

const t = tillWorld();

async function made<T>(as: ApiClient, path: string, body: object): Promise<T> {
  const response = await as.post(path, body);
  if (response.status !== 201 && response.status !== 200)
    throw new Error(`${response.status} ${await response.text()}`);
  return read<T>(response);
}

/** The attendant also keeps the store at the main station (ROLE-02), on its phone. */
async function storekeeper() {
  await rows(
    `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
     VALUES ($1, $2, 'storekeeper', $3, now() - interval '30 days')`,
    [t.world.tenantId, t.world.attendant.membershipId, t.world.stationId],
  );
  return deviceClient(t.baseUrl, t.world, t.world.attendant);
}
const managerOf = () => signIn(t.baseUrl, t.world.manager.email, t.world.tenantId);

/** Goods received at a station without an order, at a cost. */
async function received(
  stationId: string,
  productId: string,
  quantityMilli: string,
  unitCostKobo: string,
) {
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

const send = (as: ApiClient, body: object) =>
  as.post('/mart/transfers', {
    id: randomUUID(),
    stationId: t.world.stationId,
    toStationId: t.world.otherStationId,
    note: '',
    ...body,
  });
const sent = async (as: ApiClient, body: object) =>
  made<StockTransferRow>(as, '/mart/transfers', {
    id: randomUUID(),
    stationId: t.world.stationId,
    toStationId: t.world.otherStationId,
    note: '',
    ...body,
  });
const arrive = (as: ApiClient, id: string, lines: { lineId: string; receivedMilli: string }[]) =>
  as.post(`/mart/transfers/${id}/arrival`, { id: randomUUID(), note: '', lines });
const codeOf = async (response: Response) => (await read<{ code: string }>(response)).code;
const stockAt = async (stationId: string, productId: string) =>
  (await read<StockLevelRow[]>(await t.owner.get(`/mart/stock?stationId=${stationId}`))).find(
    (row) => row.productId === productId,
  )!;
const ledgerOf = (productId: string) =>
  rows<{ station_id: string; entry_type: string; quantity_milli: string; occurred_at: Date }>(
    `SELECT station_id, entry_type, quantity_milli, occurred_at FROM stock_ledger
      WHERE tenant_id = $1 AND product_id = $2 AND entry_type IN ('transfer_out', 'transfer_in')
      ORDER BY occurred_at, entry_type`,
    [t.world.tenantId, productId],
  );

describe('transfers between stations', () => {
  it('INV-13 INV-10 goods on the way are in the sender’s valuation as a separate line outside the total', async () => {
    await received(t.world.stationId, t.bread, '10000', '30000');
    const transfer = await sent(t.owner, {
      lines: [{ productId: t.bread, quantityMilli: '4000' }],
    });
    const valuationAt = async (stationId: string) =>
      read<StockValuation>(await t.owner.get(`/mart/valuation?stationId=${stationId}`));
    const before = await valuationAt(t.world.stationId);
    // 6 loaves left at ₦300 in the total; 4 on the way at the ₦300 they left with, outside it.
    expect(before.totalValueKobo).toBe('180000');
    expect(before.onTheWay).toMatchObject({
      totalValueKobo: '120000',
      costMissing: 0,
      rows: [{ productId: t.bread, quantityMilli: '4000', valueKobo: '120000' }],
    });
    expect((await valuationAt(t.world.otherStationId)).onTheWay.rows).toEqual([]);

    await arrive(t.owner, transfer.id, [{ lineId: transfer.lines[0]!.id, receivedMilli: '4000' }]);
    const after = await valuationAt(t.world.stationId);
    expect(after.onTheWay).toEqual({ totalValueKobo: '0', costMissing: 0, rows: [] });
    expect((await valuationAt(t.world.otherStationId)).totalValueKobo).toBe('120000');
  });

  it('INV-10 stock leaves on sending, is on the way at both stations, and enters on arrival at the sender average', async () => {
    await received(t.world.stationId, t.water, '24000', '20000');
    const transfer = await sent(t.owner, {
      lines: [{ productId: t.water, quantityMilli: '6000' }],
      note: 'For the weekend',
    });
    expect(transfer).toMatchObject({
      status: 'sent',
      fromStationId: t.world.stationId,
      toStationId: t.world.otherStationId,
      toStationName: 'Other',
      arrivedAt: null,
      lines: [{ productId: t.water, quantityMilli: '6000', receivedMilli: null }],
    });
    // Out of the sender at once; on the way at both; not yet in the receiver's stock.
    expect(await stockAt(t.world.stationId, t.water)).toMatchObject({
      onHandMilli: '18000',
      outgoingMilli: '6000',
      incomingMilli: '0',
    });
    expect(await stockAt(t.world.otherStationId, t.water)).toMatchObject({
      onHandMilli: '0',
      incomingMilli: '6000',
      outgoingMilli: '0',
      costMissing: true,
    });

    const done = await read<StockTransferRow>(
      await arrive(t.owner, transfer.id, [
        { lineId: transfer.lines[0]!.id, receivedMilli: '6000' },
      ]),
    );
    expect(done).toMatchObject({ status: 'received', mayReceive: false });
    expect(done.lines[0]).toMatchObject({ receivedMilli: '6000' });
    const sender = await stockAt(t.world.stationId, t.water);
    const receiver = await stockAt(t.world.otherStationId, t.water);
    expect(receiver).toMatchObject({ onHandMilli: '6000', incomingMilli: '0', costMissing: false });
    expect(sender).toMatchObject({ outgoingMilli: '0' });
    expect(receiver.averageMillikobo).toBe(sender.averageMillikobo);
    expect((await ledgerOf(t.water)).map((one) => [one.entry_type, one.quantity_milli])).toEqual([
      ['transfer_out', '-6000'],
      ['transfer_in', '6000'],
    ]);
    // Audited both ways; a second arrival is refused.
    const audit = await rows<{ action: string }>(
      `SELECT action FROM audit_log WHERE tenant_id = $1 AND entity_id = $2 ORDER BY seq`,
      [t.world.tenantId, transfer.id],
    );
    expect(audit.map((one) => one.action)).toEqual([
      'stock_transfer.send',
      'stock_transfer.receive',
    ]);
    const again = await arrive(t.owner, transfer.id, [
      { lineId: transfer.lines[0]!.id, receivedMilli: '6000' },
    ]);
    expect(again.status).toBe(409);
    expect(await codeOf(again)).toBe('TRANSFER_ARRIVED');
  });

  it('INV-10 the receiver takes the sender average when it left, not the receiver own receipts', async () => {
    await received(t.world.stationId, t.water, '12000', '20000');
    await received(t.world.otherStationId, t.water, '12000', '40000');
    const transfer = await sent(t.owner, {
      lines: [{ productId: t.water, quantityMilli: '12000' }],
    });
    const before = (await stockAt(t.world.stationId, t.water)).averageMillikobo;
    // A dearer receipt at the sender after the sending does not change what moved.
    await received(t.world.stationId, t.water, '12000', '80000');
    await arrive(t.owner, transfer.id, [{ lineId: transfer.lines[0]!.id, receivedMilli: '12000' }]);
    const receiver = await stockAt(t.world.otherStationId, t.water);
    const own = (await stockAt(t.world.stationId, t.water)).averageMillikobo;
    expect(before).not.toBe(own);
    // Half at ₦400 (its own) and half at the sender's ₦200 when it left: ₦300.
    expect(BigInt(receiver.averageMillikobo!)).toBe((BigInt(before!) + BigInt(before!) * 2n) / 2n);
  });

  it('INV-10 an arrival dated before its sending (a wrong phone clock) counts at the sending', async () => {
    const phone = await storekeeper();
    // Received and sent from the other station now; the main station's phone says it arrived at minute 5.
    await received(t.world.otherStationId, t.water, '24000', '20000');
    const transfer = await sent(t.owner, {
      stationId: t.world.otherStationId,
      toStationId: t.world.stationId,
      lines: [{ productId: t.water, quantityMilli: '6000' }],
    });
    const result = await put(
      'stock_transfer_arrivals',
      5,
      {
        transfer_id: transfer.id,
        note: '',
        lines: JSON.stringify([{ lineId: transfer.lines[0]!.id, receivedMilli: '6000' }]),
      },
      t.world.attendant,
      phone,
    );
    expect(result).toMatchObject({ status: 'applied' });
    // At minute 5 the sender had no stock and no cost; counted at the sending, it has the sender's average.
    const receiver = await stockAt(t.world.stationId, t.water);
    expect(receiver).toMatchObject({ onHandMilli: '6000', costMissing: false });
    expect(receiver.averageMillikobo).toBe(
      (await stockAt(t.world.otherStationId, t.water)).averageMillikobo,
    );
    const [stored] = await rows<{ arrived_at: Date; device_id: string; received_by: string }>(
      'SELECT arrived_at, device_id, received_by FROM stock_transfer_arrivals WHERE id = $1',
      [result.id],
    );
    expect(stored).toMatchObject({
      device_id: t.world.device.id,
      received_by: t.world.attendant.userId,
    });
    expect(stored!.arrived_at.toISOString()).toBe(at(5).toISOString());
  });

  it('INV-10 a difference marks the transfer and tells the managers of both stations', async () => {
    // CTO, 1 Jan 2027: an accountant decides stock adjustments but does not move stock: no notice.
    await rows(
      `INSERT INTO role_assignments (tenant_id, membership_id, role, station_id, created_at)
       VALUES ($1, $2, 'accountant', $3, now() - interval '30 days')`,
      [t.world.tenantId, t.world.attendant.membershipId, t.world.stationId],
    );
    await received(t.world.stationId, t.water, '24000', '20000');
    await received(t.world.stationId, t.bread, '10000', '50000');
    const transfer = await sent(t.owner, {
      lines: [
        { productId: t.water, quantityMilli: '6000' },
        { productId: t.bread, quantityMilli: '4000' },
      ],
    });
    const [water, bread] = transfer.lines;
    // Missing a line is refused: every line is said, zero when none came.
    const partial = await arrive(t.owner, transfer.id, [
      { lineId: water!.id, receivedMilli: '6000' },
    ]);
    expect(partial.status).toBe(409);
    expect(await codeOf(partial)).toBe('ARRIVAL_LINES');
    const done = await read<StockTransferRow>(
      await arrive(t.owner, transfer.id, [
        { lineId: water!.id, receivedMilli: '4000' },
        { lineId: bread!.id, receivedMilli: '0' },
      ]),
    );
    expect(done.status).toBe('received_with_differences');
    expect(await stockAt(t.world.otherStationId, t.water)).toMatchObject({ onHandMilli: '4000' });
    expect(await stockAt(t.world.otherStationId, t.bread)).toMatchObject({ onHandMilli: '0' });
    // What did not arrive is not back at the sender: it is a difference for the managers to look into.
    expect(await stockAt(t.world.stationId, t.bread)).toMatchObject({ onHandMilli: '6000' });
    const told = await rows<{ user_id: string; station_id: string; params: { items: string } }>(
      `SELECT user_id, station_id, params FROM notifications
        WHERE tenant_id = $1 AND type = 'stock_transfer_difference' AND entity_id = $2`,
      [t.world.tenantId, transfer.id],
    );
    // The main station's manager, and the owner at each station; not the accountant.
    expect(told.map((one) => `${one.station_id}:${one.user_id}`).sort()).toEqual(
      [
        `${t.world.stationId}:${t.world.manager.userId}`,
        `${t.world.stationId}:${t.world.owner.userId}`,
        `${t.world.otherStationId}:${t.world.owner.userId}`,
      ].sort(),
    );
    // Both figures, the unit named as many (CTO, 1 Jan 2027).
    expect(told[0]!.params.items).toContain(
      'Eva water 75cl 2 bottles short (6 bottles sent, 4 bottles arrived)',
    );
    expect(told[0]!.params.items).toContain(
      'Agege bread 4 loaves short (4 loaves sent, 0 loaves arrived)',
    );
  });

  it('INV-10 a phone sends offline, dated when it was made there; the receiver records it on the web', async () => {
    const phone = await storekeeper();
    const result = await put(
      'stock_transfers',
      10,
      {
        to_station_id: t.world.otherStationId,
        note: 'Fridge is full',
        lines: JSON.stringify([{ productId: t.bread, quantityMilli: '3000' }]),
      },
      t.world.attendant,
      phone,
    );
    expect(result).toMatchObject({ status: 'applied' });
    const [stored] = await rows<{
      station_id: string;
      sent_at: Date;
      sent_by: string;
      device_id: string;
      status: string;
    }>(
      'SELECT station_id, sent_at, sent_by, device_id, status FROM stock_transfers WHERE id = $1',
      [result.id],
    );
    expect(stored).toMatchObject({
      station_id: t.world.stationId,
      sent_by: t.world.attendant.userId,
      device_id: t.world.device.id,
      status: 'sent',
    });
    expect(stored!.sent_at.toISOString()).toBe(at(10).toISOString());
    const [entry] = await ledgerOf(t.bread);
    expect(entry).toMatchObject({ station_id: t.world.stationId, quantity_milli: '-3000' });
    expect(entry!.occurred_at.toISOString()).toBe(at(10).toISOString());
    // To its own station, or to one that is not the business's: refused, never dropped.
    expect(
      await put(
        'stock_transfers',
        11,
        {
          to_station_id: t.world.stationId,
          note: '',
          lines: JSON.stringify([{ productId: t.bread, quantityMilli: '1000' }]),
        },
        t.world.attendant,
        phone,
      ),
    ).toMatchObject({ status: 'rejected', code: 'SAME_STATION' });
    expect(
      await put(
        'stock_transfers',
        12,
        {
          to_station_id: randomUUID(),
          note: '',
          lines: JSON.stringify([{ productId: t.bread, quantityMilli: '1000' }]),
        },
        t.world.attendant,
        phone,
      ),
    ).toMatchObject({ status: 'rejected', code: 'NO_SUCH_STATION' });
    // The phone of the sending station cannot record the arrival of its own transfer.
    const transfer = read<StockTransferRow>(await t.owner.get(`/mart/transfers/${result.id}`));
    const lineId = (await transfer).lines[0]!.id;
    expect(
      await put(
        'stock_transfer_arrivals',
        13,
        {
          transfer_id: result.id,
          note: '',
          lines: JSON.stringify([{ lineId, receivedMilli: '3000' }]),
        },
        t.world.attendant,
        phone,
      ),
    ).toMatchObject({ status: 'rejected', code: 'NOT_THIS_STATION' });
    const done = await read<StockTransferRow>(
      await arrive(t.owner, result.id, [{ lineId, receivedMilli: '3000' }]),
    );
    expect(done).toMatchObject({ status: 'received', sentByName: expect.any(String) });
  });

  it('INV-10 a phone leaves out a note that is null, on sending and on arrival', async () => {
    // PowerSync sends no key for a column that is null on the device (found on the phone walk, 30 Dec).
    const phone = await storekeeper();
    await received(t.world.stationId, t.water, '24000', '20000');
    const sending = await put(
      'stock_transfers',
      10,
      {
        to_station_id: t.world.otherStationId,
        lines: JSON.stringify([{ productId: t.water, quantityMilli: '6000' }]),
      },
      t.world.attendant,
      phone,
    );
    expect(sending).toMatchObject({ status: 'applied' });

    await received(t.world.otherStationId, t.water, '24000', '20000');
    const incoming = await sent(t.owner, {
      stationId: t.world.otherStationId,
      toStationId: t.world.stationId,
      lines: [{ productId: t.water, quantityMilli: '4000' }],
    });
    const arrival = await put(
      'stock_transfer_arrivals',
      20,
      {
        transfer_id: incoming.id,
        lines: JSON.stringify([{ lineId: incoming.lines[0]!.id, receivedMilli: '4000' }]),
      },
      t.world.attendant,
      phone,
    );
    expect(arrival).toMatchObject({ status: 'applied' });
    expect((await stockAt(t.world.stationId, t.water)).onHandMilli).toBe('22000');
  });

  it('INV-10 sending needs stock.transfer at the sender, the arrival at the receiver; a cashier may do neither', async () => {
    await received(t.world.stationId, t.water, '24000', '20000');
    const manager = await managerOf();
    // The manager runs the main station only: may send from it, but not from the other station, which
    // is out of their scope (404, as everywhere).
    const own = await sent(manager, { lines: [{ productId: t.water, quantityMilli: '1000' }] });
    expect(
      (
        await send(manager, {
          stationId: t.world.otherStationId,
          toStationId: t.world.stationId,
          lines: [{ productId: t.water, quantityMilli: '1000' }],
        })
      ).status,
    ).toBe(404);
    // The arrival at the other station is not theirs to record, though they see the transfer.
    expect((await manager.get(`/mart/transfers/${own.id}`)).status).toBe(200);
    expect(
      (await arrive(manager, own.id, [{ lineId: own.lines[0]!.id, receivedMilli: '1000' }])).status,
    ).toBe(404);
    expect((await manager.get(`/mart/transfers?stationId=${t.world.otherStationId}`)).status).toBe(
      404,
    );
    const list = await read<StockTransferRow[]>(
      await manager.get(`/mart/transfers?stationId=${t.world.stationId}`),
    );
    expect(list.map((one) => one.id)).toEqual([own.id]);
    expect(list[0]).toMatchObject({ mayReceive: false });
    const destinations = await read<{ id: string; name: string }[]>(
      await manager.get(`/mart/transfers/destinations?stationId=${t.world.stationId}`),
    );
    expect(destinations).toEqual([{ id: t.world.otherStationId, name: 'Other' }]);
    // A cashier: no stock.transfer, on the web or the phone.
    expect((await t.cashier.get(`/mart/transfers?stationId=${t.world.stationId}`)).status).toBe(
      403,
    );
    expect(
      await put('stock_transfers', 20, {
        to_station_id: t.world.otherStationId,
        note: '',
        lines: JSON.stringify([{ productId: t.water, quantityMilli: '1000' }]),
      }),
    ).toMatchObject({ status: 'rejected' });
    // Fuel is not shop stock, and an item twice is refused by the form.
    const fuel = await rows<{ id: string }>(
      `SELECT id FROM products WHERE tenant_id = $1 AND kind = 'fuel' LIMIT 1`,
    );
    if (fuel[0]) {
      const refused = await send(t.owner, {
        lines: [{ productId: fuel[0].id, quantityMilli: '1000' }],
      });
      expect(refused.status).toBe(409);
      expect(await codeOf(refused)).toBe('NO_SUCH_ITEM');
    }
    expect(
      (
        await send(t.owner, {
          lines: [
            { productId: t.water, quantityMilli: '1000' },
            { productId: t.water, quantityMilli: '1000' },
          ],
        })
      ).status,
    ).toBe(400);
  });

  it('INV-10 the same id twice makes one transfer and one arrival', async () => {
    await received(t.world.stationId, t.water, '24000', '20000');
    const id = randomUUID();
    const body = { id, lines: [{ productId: t.water, quantityMilli: '2000' }] };
    const first = await sent(t.owner, body);
    const second = await sent(t.owner, body);
    expect(second.id).toBe(first.id);
    const arrival = {
      id: randomUUID(),
      note: '',
      lines: [{ lineId: first.lines[0]!.id, receivedMilli: '2000' }],
    };
    expect((await t.owner.post(`/mart/transfers/${id}/arrival`, arrival)).status).toBe(200);
    expect((await t.owner.post(`/mart/transfers/${id}/arrival`, arrival)).status).toBe(200);
    expect((await ledgerOf(t.water)).map((one) => one.entry_type)).toEqual([
      'transfer_out',
      'transfer_in',
    ]);
  });
});
