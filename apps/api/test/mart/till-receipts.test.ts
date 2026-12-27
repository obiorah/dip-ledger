// POS-07, POS-13: a receipt emailed from the till, sent by the worker once the sale is on the server.
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MailService } from '../../src/mail/mail.service.js';
import { ReceiptMailer } from '../../src/mart/receipt-mailer.js';
import { JobsModule } from '../../src/worker.module.js';
import { cash, line, openTill, put, rows, sale, tillWorld } from './till-world.js';

const shared = tillWorld();
let { world, water, bread, stationCode, deviceCode } = shared;
let worker: TestingModule;
let mailer: ReceiptMailer;
let mail: MailService;

beforeAll(async () => {
  // What apps/worker runs.
  worker = await Test.createTestingModule({ imports: [JobsModule] }).compile();
  await worker.init();
  mailer = worker.get(ReceiptMailer);
  mail = worker.get(MailService);
});
afterAll(() => worker?.close());
beforeEach(() => {
  ({ world, water, bread, stationCode, deviceCode } = shared);
  vi.restoreAllMocks();
  mail.sent.length = 0;
});

/** Each sale takes the next receipt number: a number the server has already is the same sale (POS-08). */
let seq = 0;

async function soldAndAsked(email = 'ada@example.com') {
  const tillId = await openTill();
  seq += 1;
  const lines = [line(water, '2000', '107500'), line(bread, '1000', '120000')];
  const sold = await put(
    'mart_sales',
    5,
    sale(tillId, seq, lines, [cash('335000', '400000')], '335000'),
  );
  expect(sold).toMatchObject({ status: 'applied' });
  const asked = await put('receipt_emails', 6, { sale_id: sold.id, email });
  expect(asked).toMatchObject({ status: 'applied' });
  return { saleId: sold.id, id: asked.id };
}

const status = async (id: string) =>
  (
    await rows<{ status: string; attempts: number; email: string; last_error: string | null }>(
      'SELECT status, attempts, email, last_error FROM receipt_emails WHERE id = $1',
      [id],
    )
  )[0]!;

describe('receipt_emails', () => {
  it('POS-07 POS-13 the worker emails the receipt as the server stored the sale, once', async () => {
    const { id } = await soldAndAsked();
    expect(await status(id)).toMatchObject({ status: 'pending', email: 'ada@example.com' });

    await mailer.send({ tenantId: world.tenantId, receiptEmailId: id });
    expect(mail.sent).toHaveLength(1);
    const [message] = mail.sent;
    expect(message!.to).toBe('ada@example.com');
    const receiptNo = `${stationCode}-${deviceCode}-${seq}`;
    expect(message!.subject).toContain(receiptNo);
    expect(message!.text).toContain(receiptNo);
    expect(message!.text).toContain('Eva water 75cl');
    expect(message!.text).toContain('Agege bread');
    // 2,150.00 × 7.5 ÷ 107.5 = 150.00 on the water; the bread is zero-rated. The tenant shows ₦.
    expect(message!.text).toMatch(/VAT 7\.5% included +₦150\.00/);
    expect(message!.text).toMatch(/TOTAL +₦3,350\.00/);
    expect(message!.text).toMatch(/Change +₦650\.00/);
    expect(await status(id)).toMatchObject({ status: 'sent', attempts: 1 });

    // A job run twice sends nothing more.
    await mailer.send({ tenantId: world.tenantId, receiptEmailId: id });
    expect(mail.sent).toHaveLength(1);
  });

  it('POS-07 a receipt for a sale not on the server is refused', async () => {
    await openTill();
    const refused = await put('receipt_emails', 6, {
      sale_id: randomUUID(),
      email: 'ada@example.com',
    });
    expect(refused).toMatchObject({ status: 'rejected', code: 'NOT_FOUND' });
    const invalid = await put('receipt_emails', 7, {
      sale_id: randomUUID(),
      email: 'not-an-email',
    });
    expect(invalid).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
  });

  it('POS-07 a job that runs before the row is committed is tried again', async () => {
    await expect(
      mailer.send({ tenantId: world.tenantId, receiptEmailId: randomUUID() }),
    ).rejects.toThrow('not committed');
  });

  it('POS-07 a refused email is tried again, and marked failed after five tries', async () => {
    const { id } = await soldAndAsked();
    vi.spyOn(mail, 'deliver').mockRejectedValue(new Error('SMTP down'));
    for (let attempt = 1; attempt <= 4; attempt++) {
      await expect(mailer.send({ tenantId: world.tenantId, receiptEmailId: id })).rejects.toThrow();
      expect(await status(id)).toMatchObject({ status: 'pending', attempts: attempt });
    }
    await mailer.send({ tenantId: world.tenantId, receiptEmailId: id });
    expect(await status(id)).toMatchObject({
      status: 'failed',
      attempts: 5,
      last_error: 'Error: SMTP down',
    });
  });
});
