// POS-06, POS-09, INV-01, ROLE-03: discounts, voids and returns uploaded by a device, the manager's PIN
// checked again on the server.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { cash, deviceClient, line, openTill, put, rows, sale, tillWorld } from './till-world.js';

const shared = tillWorld();
let { baseUrl, world, water, bread, owner } = shared;
beforeEach(() => {
  ({ baseUrl, world, water, bread, owner } = shared);
});

/** The owner changes the cashier's limits on the web, now: after the offline sales of these tests. */
async function changeLimits(limits: { discountBp?: number; returnKobo?: string }) {
  const now = (await (await owner.get('/mart/settings')).json()) as Record<string, unknown>;
  const response = await owner.patch('/mart/settings', {
    ...now,
    ...(limits.discountBp === undefined ? {} : { cashierDiscountLimitBp: limits.discountBp }),
    ...(limits.returnKobo === undefined ? {} : { cashierReturnLimitKobo: limits.returnKobo }),
  });
  expect(response.status).toBe(200);
}

/** The manager signs in on the cashier's device, as SHF-06 asks of an approver. */
const managerOnDevice = () => deviceClient(baseUrl, world, world.manager);
const stock = (sourceIds: string[]) =>
  rows<{ quantity_milli: string; entry_type: string }>(
    `SELECT quantity_milli, entry_type FROM stock_ledger
      WHERE tenant_id = $1 AND source_id = ANY($2::uuid[]) ORDER BY quantity_milli`,
    [world.tenantId, sourceIds],
  );

/** A till with one sale in it: two waters and a loaf, paid in cash. */
async function soldTill(more: { payments?: object[] } = {}) {
  const tillId = await openTill(0);
  const waters = line(water, '2000', '107500');
  const loaf = line(bread, '1000', '120000');
  const sold = await put(
    'mart_sales',
    2,
    sale(tillId, 1, [waters, loaf], more.payments ?? [cash('335000')], '335000'),
  );
  expect(sold).toMatchObject({ status: 'applied' });
  return { tillId, saleId: sold.id, waters, loaf };
}

describe('discounts', () => {
  it('POS-06 a discount within the cashier limit needs no PIN and lowers the total', async () => {
    await rows('UPDATE tenants SET cashier_discount_limit_bp = 1000 WHERE id = $1');
    const tillId = await openTill(0);
    const result = await put(
      'mart_sales',
      1,
      sale(
        tillId,
        1,
        [line(water, '1000', '107500', { line_discount_kobo: '10000' })],
        [cash('97500')],
        '97500',
      ),
    );
    expect(result).toMatchObject({ status: 'applied' });
    const [stored] = await rows<{ discount_kobo: string; total_kobo: string; approved_by: null }>(
      'SELECT discount_kobo, total_kobo, approved_by FROM mart_sales WHERE id = $1',
      [result.id],
    );
    expect(stored).toEqual({ discount_kobo: '10000', total_kobo: '97500', approved_by: null });
    const [audit] = await rows<{ action: string }>(
      `SELECT action FROM audit_log WHERE tenant_id = $1 AND entity_id = $2`,
      [world.tenantId, result.id],
    );
    expect(audit).toEqual({ action: 'mart_sale.discount' });
  });

  it("POS-06 a discount above the limit needs a manager's PIN and records who approved it", async () => {
    const tillId = await openTill(0);
    const body = (seq: number, approvedBy: string | null) =>
      sale(tillId, seq, [line(water, '1000', '107500')], [cash('100000')], '100000', {
        sale_discount_kobo: '7500',
        approved_by: approvedBy,
      });
    expect(await put('mart_sales', 1, body(1, null))).toMatchObject({
      status: 'rejected',
      code: 'MANAGER_PIN_REQUIRED',
    });
    // ROLE-03: the cashier cannot name themselves. The sale counts, and a manager is told (CTO, 2 Jan 2027).
    expect(await put('mart_sales', 2, body(2, world.attendant.userId))).toMatchObject({
      status: 'applied',
      code: 'APPROVER_TO_CHECK',
    });
    // A manager who has never signed in on this phone cannot have typed a PIN on it.
    expect(await put('mart_sales', 3, body(3, world.manager.userId))).toMatchObject({
      status: 'applied',
      code: 'APPROVER_TO_CHECK',
    });
    await managerOnDevice();
    const approved = await put('mart_sales', 4, body(4, world.manager.userId));
    expect(approved).toMatchObject({ status: 'applied' });
    const [stored] = await rows<{ approved_by: string; total_kobo: string }>(
      'SELECT approved_by, total_kobo FROM mart_sales WHERE id = $1',
      [approved.id],
    );
    expect(stored).toEqual({ approved_by: world.manager.userId, total_kobo: '100000' });
  });

  it('POS-06 a discount is judged by the limit in force when the sale was made, not when it uploads', async () => {
    const tillId = await openTill(0);
    // 7.0% off at minute 1, while the limit was 0; the owner raises it to 10% before the phone uploads.
    const body = (seq: number) =>
      sale(tillId, seq, [line(water, '1000', '107500')], [cash('100000')], '100000', {
        sale_discount_kobo: '7500',
        approved_by: null,
      });
    await changeLimits({ discountBp: 1000 });
    expect(await put('mart_sales', 1, body(1))).toMatchObject({
      status: 'rejected',
      code: 'MANAGER_PIN_REQUIRED',
    });
  });

  it('POS-06 a discount within the limit when the sale was made stands though the limit was lowered since', async () => {
    await rows('UPDATE tenants SET cashier_discount_limit_bp = 1000 WHERE id = $1');
    const tillId = await openTill(0);
    await changeLimits({ discountBp: 0 });
    const result = await put(
      'mart_sales',
      1,
      sale(tillId, 1, [line(water, '1000', '107500')], [cash('100000')], '100000', {
        sale_discount_kobo: '7500',
        approved_by: null,
      }),
    );
    expect(result).toMatchObject({ status: 'applied' });
  });

  it('POS-06 a manager selling at the till approves their own discount', async () => {
    const managerDevice = await managerOnDevice();
    const till = await put(
      'till_sessions',
      0,
      { cashier_id: world.manager.userId, opening_float_kobo: '0' },
      world.manager,
      managerDevice,
    );
    expect(till).toMatchObject({ status: 'applied' });
    const result = await put(
      'mart_sales',
      1,
      {
        ...sale(
          till.id,
          1,
          [line(water, '1000', '107500', { line_discount_kobo: '57500' })],
          [cash('50000')],
          '50000',
        ),
      },
      world.manager,
      managerDevice,
    );
    expect(result).toMatchObject({ status: 'applied' });
    const [stored] = await rows<{ approved_by: string }>(
      'SELECT approved_by FROM mart_sales WHERE id = $1',
      [result.id],
    );
    expect(stored).toEqual({ approved_by: world.manager.userId });
  });

  it('POS-06 a discount larger than what it comes off is refused', async () => {
    await managerOnDevice();
    const tillId = await openTill(0);
    const result = await put(
      'mart_sales',
      1,
      sale(
        tillId,
        1,
        [line(water, '1000', '107500', { line_discount_kobo: '107501' })],
        [cash('0')],
        '0',
        { approved_by: world.manager.userId },
      ),
    );
    expect(result).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
  });
});

describe('mart_sale_voids', () => {
  it("POS-09 a void needs a manager's PIN, puts the stock back and is audited", async () => {
    const { tillId, saleId, waters, loaf } = await soldTill();
    const voidOf = (approvedBy: string | null) => ({
      till_session_id: tillId,
      sale_id: saleId,
      reason: 'mistake',
      note: null,
      approved_by: approvedBy,
    });
    expect(await put('mart_sale_voids', 3, voidOf(null))).toMatchObject({
      status: 'rejected',
      code: 'MANAGER_PIN_REQUIRED',
    });
    await managerOnDevice();
    expect(await put('mart_sale_voids', 4, voidOf(world.manager.userId))).toMatchObject({
      status: 'applied',
    });
    expect(await stock([waters.id, loaf.id])).toEqual([
      { quantity_milli: '-2000', entry_type: 'sale' },
      { quantity_milli: '-1000', entry_type: 'sale' },
      { quantity_milli: '1000', entry_type: 'sale_void' },
      { quantity_milli: '2000', entry_type: 'sale_void' },
    ]);
    const [sold] = await rows<{ total_kobo: string }>(
      'SELECT total_kobo FROM mart_sales WHERE id = $1',
      [saleId],
    );
    expect(sold).toEqual({ total_kobo: '335000' });
    const [audit] = await rows<{ reason: string }>(
      `SELECT reason FROM audit_log WHERE tenant_id = $1 AND action = 'mart_sale.void'`,
    );
    expect(audit).toEqual({ reason: 'mistake' });
    expect(await put('mart_sale_voids', 5, voidOf(world.manager.userId))).toMatchObject({
      status: 'rejected',
      code: 'ALREADY_VOIDED',
    });
  });

  it('POS-09 a void of another till or a sale partly returned is refused', async () => {
    await managerOnDevice();
    const { tillId, saleId, waters } = await soldTill();
    const returned = await put('mart_returns', 3, {
      till_session_id: tillId,
      sale_id: saleId,
      reason: 'faulty',
      note: null,
      refund_method: 'cash',
      refund_kobo: '107500',
      approved_by: world.manager.userId,
      lines: JSON.stringify([
        {
          id: randomUUID(),
          sale_line_id: waters.id,
          quantity_milli: '1000',
          condition: 'saleable',
        },
      ]),
    });
    expect(returned).toMatchObject({ status: 'applied' });
    expect(
      await put('mart_sale_voids', 4, {
        till_session_id: tillId,
        sale_id: saleId,
        reason: 'mistake',
        note: null,
        approved_by: world.manager.userId,
      }),
    ).toMatchObject({ status: 'rejected', code: 'ALREADY_RETURNED' });

    const [other] = await rows<{ id: string }>(
      `UPDATE till_sessions SET status = 'closed' WHERE id = $2 AND tenant_id = $1
       RETURNING id`,
      [world.tenantId, tillId],
    );
    expect(other).toBeDefined();
    const next = await openTill(5);
    expect(
      await put('mart_sale_voids', 6, {
        till_session_id: next,
        sale_id: saleId,
        reason: 'mistake',
        note: null,
        approved_by: world.manager.userId,
      }),
    ).toMatchObject({ status: 'rejected', code: 'OTHER_TILL' });
  });
});

describe('mart_returns', () => {
  const returnOf = (
    tillId: string,
    saleId: string,
    lines: object[],
    refund: string,
    more: object = {},
  ) => ({
    till_session_id: tillId,
    sale_id: saleId,
    reason: 'faulty',
    note: null,
    refund_method: 'cash',
    refund_kobo: refund,
    approved_by: null,
    lines: JSON.stringify(lines),
    ...more,
  });
  const back = (saleLineId: string, quantity: string, condition = 'saleable') => ({
    id: randomUUID(),
    sale_line_id: saleLineId,
    quantity_milli: quantity,
    condition,
  });

  it('INV-07 POS-09 a damaged item brought back becomes a write-off request, which never takes it off stock', async () => {
    await managerOnDevice();
    const { tillId, saleId, loaf } = await soldTill();
    const loaf1 = back(loaf.id, '1000', 'damaged');
    const result = await put(
      'mart_returns',
      3,
      returnOf(tillId, saleId, [loaf1], '120000', { approved_by: world.manager.userId }),
    );
    expect(result).toMatchObject({ status: 'applied' });
    const [writeOff] = await rows<{
      id: string;
      reason: string;
      status: string;
      quantity_milli: string;
    }>(
      'SELECT id, reason, status, quantity_milli FROM stock_write_offs WHERE return_line_id = $1',
      [loaf1.id],
    );
    // Bread was never received, so its cost is missing: the loss waits for a decision.
    expect(writeOff).toMatchObject({
      reason: 'damaged',
      status: 'pending_approval',
      quantity_milli: '1000',
    });
    const approved = await owner.post(`/mart/write-offs/${writeOff!.id}/decide`, {
      decision: 'approve',
      note: '',
    });
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ status: 'posted', fromReturn: true });
    // The loaf never came back into stock, so nothing leaves it.
    expect(await stock([loaf1.id, writeOff!.id])).toEqual([]);
  });

  it('POS-09 part of a receipt comes back: refunded exactly, saleable to stock, damaged not', async () => {
    await managerOnDevice();
    const { tillId, saleId, waters, loaf } = await soldTill();
    const water1 = back(waters.id, '1000');
    const loaf1 = back(loaf.id, '1000', 'damaged');
    const result = await put(
      'mart_returns',
      3,
      returnOf(tillId, saleId, [water1, loaf1], '227500', { approved_by: world.manager.userId }),
    );
    expect(result).toMatchObject({ status: 'applied' });
    const [stored] = await rows<{ refund_kobo: string; vat_kobo: string; approved_by: string }>(
      'SELECT refund_kobo, vat_kobo, approved_by FROM mart_returns WHERE id = $1',
      [result.id],
    );
    // BR-MRT-06: ₦1,075 of water at 7.5% holds ₦75 of VAT; bread is zero-rated.
    expect(stored).toEqual({
      refund_kobo: '227500',
      vat_kobo: '7500',
      approved_by: world.manager.userId,
    });
    expect(await stock([water1.id, loaf1.id])).toEqual([
      { quantity_milli: '1000', entry_type: 'return' },
    ]);
    // The rest of the water can still come back, but not more than was sold.
    expect(
      await put(
        'mart_returns',
        4,
        returnOf(tillId, saleId, [back(waters.id, '2000')], '215000', {
          approved_by: world.manager.userId,
        }),
      ),
    ).toMatchObject({ status: 'rejected', code: 'TOO_MANY' });
    expect(
      await put(
        'mart_returns',
        5,
        returnOf(tillId, saleId, [back(waters.id, '1000')], '107500', {
          approved_by: world.manager.userId,
        }),
      ),
    ).toMatchObject({ status: 'applied' });
  });

  it('PLT-11 POS-09 a return is audited: who, why, the receipt and the money back', async () => {
    await managerOnDevice();
    const { tillId, saleId, waters } = await soldTill();
    const result = await put(
      'mart_returns',
      3,
      returnOf(tillId, saleId, [back(waters.id, '1000')], '107500', {
        approved_by: world.manager.userId,
      }),
    );
    expect(result).toMatchObject({ status: 'applied' });
    const entries = await rows(
      `SELECT user_id, entity_id, reason, after FROM audit_log
        WHERE tenant_id = $1 AND action = 'mart.return'`,
    );
    expect(entries).toEqual([
      {
        user_id: world.attendant.userId,
        entity_id: saleId,
        reason: 'faulty',
        after: expect.objectContaining({
          returnId: result.id,
          refundKobo: '107500',
          refundMethod: 'cash',
          approvedBy: world.manager.userId,
        }),
      },
    ]);
  });

  it('POS-09 a refund that does not add up, or in a way the sale was not paid, is refused', async () => {
    await managerOnDevice();
    const { tillId, saleId, waters } = await soldTill();
    const signed = { approved_by: world.manager.userId };
    expect(
      await put(
        'mart_returns',
        3,
        returnOf(tillId, saleId, [back(waters.id, '1000')], '107499', signed),
      ),
    ).toMatchObject({ status: 'rejected', code: 'TOTAL_MISMATCH' });
    expect(
      await put(
        'mart_returns',
        4,
        returnOf(tillId, saleId, [back(waters.id, '1000')], '107500', {
          ...signed,
          refund_method: 'transfer',
        }),
      ),
    ).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
    expect(
      await put(
        'mart_returns',
        5,
        returnOf(tillId, saleId, [back(randomUUID(), '1000')], '107500', signed),
      ),
    ).toMatchObject({ status: 'rejected', code: 'NOT_FOUND' });
  });

  it('POS-09 a card sale is refunded to the card, and takes nothing from the cash expected', async () => {
    await managerOnDevice();
    const { tillId, saleId, waters } = await soldTill({
      payments: [{ ...cash('335000'), method: 'card', tendered_kobo: null, reference: 'A1' }],
    });
    const returned = await put(
      'mart_returns',
      3,
      returnOf(tillId, saleId, [back(waters.id, '1000')], '107500', {
        approved_by: world.manager.userId,
        refund_method: 'card',
      }),
    );
    expect(returned).toMatchObject({ status: 'applied' });
    expect(
      await rows('SELECT refund_method, refund_kobo FROM mart_returns WHERE id = $1', [
        returned.id,
      ]),
    ).toEqual([{ refund_method: 'card', refund_kobo: '107500' }]);
    // Only the float of ₦5,000 is in the drawer.
    const counted = await put('till_closings', 30, {
      till_session_id: tillId,
      attempt: 1,
      declared_cash_kobo: '500000',
      cash_count: null,
    });
    expect(
      await rows('SELECT expected_cash_kobo, variance_kobo FROM till_closings WHERE id = $1', [
        counted.id,
      ]),
    ).toEqual([{ expected_cash_kobo: '500000', variance_kobo: '0' }]);
  });

  it("POS-09 a refund above the cashier's return limit needs a manager's PIN", async () => {
    const { tillId, saleId, waters } = await soldTill();
    expect(
      await put('mart_returns', 3, returnOf(tillId, saleId, [back(waters.id, '1000')], '107500')),
    ).toMatchObject({ status: 'rejected', code: 'MANAGER_PIN_REQUIRED' });
    await rows('UPDATE tenants SET cashier_return_limit_kobo = 200000 WHERE id = $1');
    expect(
      await put('mart_returns', 4, returnOf(tillId, saleId, [back(waters.id, '1000')], '107500')),
    ).toMatchObject({ status: 'applied' });
  });

  it('POS-09 a refund is judged by the return limit in force when the goods came back', async () => {
    const { tillId, saleId, waters } = await soldTill();
    // Above the limit of 0 at minute 3; the owner raises it to ₦2,000 before the phone uploads.
    await changeLimits({ returnKobo: '200000' });
    expect(
      await put('mart_returns', 3, returnOf(tillId, saleId, [back(waters.id, '1000')], '107500')),
    ).toMatchObject({ status: 'rejected', code: 'MANAGER_PIN_REQUIRED' });
  });

  it('POS-09 a refund within the limit when it was made stands though the limit was lowered since', async () => {
    await rows('UPDATE tenants SET cashier_return_limit_kobo = 200000 WHERE id = $1');
    const { tillId, saleId, waters } = await soldTill();
    await changeLimits({ returnKobo: '0' });
    expect(
      await put('mart_returns', 3, returnOf(tillId, saleId, [back(waters.id, '1000')], '107500')),
    ).toMatchObject({ status: 'applied' });
  });

  it('POS-09 a voided sale cannot come back as a return', async () => {
    await managerOnDevice();
    const { tillId, saleId, waters } = await soldTill();
    expect(
      await put('mart_sale_voids', 3, {
        till_session_id: tillId,
        sale_id: saleId,
        reason: 'customer_left',
        note: null,
        approved_by: world.manager.userId,
      }),
    ).toMatchObject({ status: 'applied' });
    expect(
      await put(
        'mart_returns',
        4,
        returnOf(tillId, saleId, [back(waters.id, '1000')], '107500', {
          approved_by: world.manager.userId,
        }),
      ),
    ).toMatchObject({ status: 'rejected', code: 'ALREADY_VOIDED' });
  });
});
