// POS-09: an older receipt the phone no longer holds, looked up on the server for a return. Only this
// station's receipts are found (TODO(PRD-GAP) in TillReceiptsService), and a return of another
// station's sale is refused. POS-07: a receipt emailed from the till, sent by the worker.
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MailService } from '../../src/mail/mail.service.js';
import { ReceiptEmailQueue } from '../../src/mart/receipt-email-queue.js';
import { ReceiptMailer } from '../../src/mart/receipt-mailer.js';
import { JobsModule } from '../../src/worker.module.js';
import { cash, line, openTill, put, read, rows, sale, tillWorld } from './till-world.js';

const shared = tillWorld();
let { world, water, bread, cashier } = shared;
beforeEach(() => {
  ({ world, water, bread, cashier } = shared);
});

const lookup = (stationId: string, receiptNo: string) =>
  cashier.get(`/mart/receipts?${new URLSearchParams({ stationId, receiptNo }).toString()}`);

describe('older receipts', () => {
  it('POS-09 a receipt is found by its number at its station, with what came back of it', async () => {
    const tillId = await openTill(0);
    const waters = line(water, '2000', '107500');
    const loaf = line(bread, '1000', '120000');
    const body = sale(tillId, 1, [waters, loaf], [cash('335000')], '335000');
    expect(await put('mart_sales', 2, body)).toMatchObject({ status: 'applied' });
    await rows('UPDATE tenants SET cashier_return_limit_kobo = 200000 WHERE id = $1');
    const [stored] = await rows<{ id: string; receipt_no: string }>(
      'SELECT id, receipt_no FROM mart_sales WHERE tenant_id = $1',
    );
    expect(
      await put('mart_returns', 3, {
        till_session_id: tillId,
        sale_id: stored!.id,
        reason: 'faulty',
        note: null,
        refund_method: 'cash',
        refund_kobo: '107500',
        approved_by: null,
        lines: JSON.stringify([
          {
            id: randomUUID(),
            sale_line_id: waters.id,
            quantity_milli: '1000',
            condition: 'saleable',
          },
        ]),
      }),
    ).toMatchObject({ status: 'applied' });

    // Typed in small letters, as a cashier may.
    const response = await lookup(world.stationId, stored!.receipt_no.toLowerCase());
    expect(response.status).toBe(200);
    const found = await read<{
      saleId: string;
      receiptNo: string;
      totalKobo: string;
      voided: boolean;
      lines: { id: string; name: string; quantityMilli: string; returnedMilli: string }[];
      methods: string[];
    }>(response);
    expect(found).toMatchObject({
      saleId: stored!.id,
      receiptNo: stored!.receipt_no,
      totalKobo: '335000',
      voided: false,
      methods: ['cash'],
    });
    expect(
      found.lines.map(({ id, name, quantityMilli, returnedMilli }) => ({
        id,
        name,
        quantityMilli,
        returnedMilli,
      })),
    ).toEqual([
      { id: waters.id, name: 'Eva water 75cl', quantityMilli: '2000', returnedMilli: '1000' },
      { id: loaf.id, name: 'Agege bread', quantityMilli: '1000', returnedMilli: '0' },
    ]);
    // POS-06: what the phone needs to see a free item a return no longer earns.
    expect(found.lines[0]).toMatchObject({
      factorMilli: '1000',
      promotionId: null,
      withFuel: false,
    });
    expect((await lookup(world.stationId, 'NOPE-1-1')).status).toBe(404);
  });

  it("POS-09 another station's receipt is not found, and a return of it is refused", async () => {
    const tillId = await openTill(0);
    const otherTill = randomUUID();
    const saleId = randomUUID();
    await rows(
      `INSERT INTO till_sessions (id, tenant_id, station_id, cashier_id, opening_float_kobo, status, opened_at,
         trading_day, created_by, device_id)
       VALUES ($1, $2, $3, $4, 500000, 'closed', now(), current_date, $4, $5)`,
      [otherTill, world.tenantId, world.otherStationId, world.owner.userId, world.device.id],
    );
    await rows(
      `INSERT INTO mart_sales (id, tenant_id, station_id, till_session_id, receipt_no, receipt_seq, gross_kobo,
         discount_kobo, total_kobo, vat_kobo, sold_at, trading_day, created_by, device_id)
       VALUES ($1, $2, $3, $4, 'OTH-1-999999', 999999, 107500, 0, 107500, 7500, now(), current_date, $5, $6)`,
      [
        saleId,
        world.tenantId,
        world.otherStationId,
        otherTill,
        world.owner.userId,
        world.device.id,
      ],
    );
    expect((await lookup(world.stationId, 'OTH-1-999999')).status).toBe(404);
    expect((await lookup(world.otherStationId, 'OTH-1-999999')).status).toBe(404);
    expect(
      await put('mart_returns', 3, {
        till_session_id: tillId,
        sale_id: saleId,
        reason: 'faulty',
        note: null,
        refund_method: 'cash',
        refund_kobo: '107500',
        approved_by: null,
        lines: JSON.stringify([
          {
            id: randomUUID(),
            sale_line_id: randomUUID(),
            quantity_milli: '1000',
            condition: 'saleable',
          },
        ]),
      }),
    ).toMatchObject({ status: 'rejected', code: 'OTHER_STATION' });
  });
});

describe('emailed receipts', () => {
  let worker: TestingModule;
  beforeAll(async () => {
    worker = await Test.createTestingModule({ imports: [JobsModule] }).compile();
    await worker.init();
  });
  afterAll(() => worker?.close());

  it('POS-07 a receipt asked for at the till is emailed once, tried again when the mail server refuses it', async () => {
    const tillId = await openTill(0);
    const lines = [line(water, '2000', '107500'), line(bread, '1000', '120000')];
    const sold = await put(
      'mart_sales',
      2,
      sale(tillId, 1, lines, [cash('335000', '400000')], '335000'),
    );
    expect(sold).toMatchObject({ status: 'applied' });
    const queue = shared.app.get(ReceiptEmailQueue);
    queue.captured.length = 0;
    const asked = await put('receipt_emails', 3, {
      sale_id: sold.id,
      email: 'customer@mail.example',
    });
    expect(asked).toMatchObject({ status: 'applied' });
    expect(queue.captured).toEqual([{ tenantId: world.tenantId, receiptEmailId: asked.id }]);

    const mail = worker.get(MailService);
    const mailer = worker.get(ReceiptMailer);
    mail.sent.length = 0;
    const refused = vi.spyOn(mail, 'deliver').mockRejectedValueOnce(new Error('Busy'));
    const state = () =>
      rows('SELECT status, attempts FROM receipt_emails WHERE id = $1', [asked.id]);
    await expect(mailer.send(queue.captured[0]!)).rejects.toThrow();
    refused.mockRestore();
    expect(mail.sent).toEqual([]);
    expect(await state()).toEqual([{ status: 'pending', attempts: 1 }]);

    await mailer.send(queue.captured[0]!);
    await mailer.send(queue.captured[0]!);
    expect(await state()).toEqual([{ status: 'sent', attempts: 2 }]);
    expect(mail.sent).toHaveLength(1);
    const [message] = mail.sent;
    const receiptNo = `${shared.stationCode}-${shared.deviceCode}-1`;
    expect(message!.to).toBe('customer@mail.example');
    expect(message!.subject).toBe(`Your receipt ${receiptNo} from ${world.name}`);
    for (const part of [world.name, receiptNo, 'Eva water 75cl', 'Agege bread', '3,350.00'])
      expect(message!.text).toContain(part);
  });
});
