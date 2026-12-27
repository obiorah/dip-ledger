// POS-11, BR-MRT-04, BR-SHF-08, ROLE-03, BR-APR-04: a till counted at its close, and its difference decided.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  cash,
  deviceClient,
  line,
  openTill,
  put,
  rows,
  sale,
  tillWorld,
  type ApiClient,
  type Person,
} from './till-world.js';

const shared = tillWorld();
let { baseUrl, world, cashier, water, bread } = shared;
beforeEach(() => {
  ({ baseUrl, world, cashier, water, bread } = shared);
});

const count = (
  tillId: string,
  attempt: number,
  declared: string,
  minute = 30,
  more: { cashCount?: object; person?: Person; from?: ApiClient } = {},
) =>
  put(
    'till_closings',
    minute,
    {
      till_session_id: tillId,
      attempt,
      declared_cash_kobo: declared,
      cash_count: more.cashCount ? JSON.stringify(more.cashCount) : null,
    },
    more.person,
    more.from,
  );
const decide = (
  tillId: string,
  closingId: string,
  decision: 'accept' | 'recount',
  person: Person,
  from: ApiClient,
  minute = 40,
) =>
  put(
    'till_decisions',
    minute,
    { till_session_id: tillId, closing_id: closingId, decision, comment: 'Checked the drawer' },
    person,
    from,
  );
const statusOf = async (tillId: string) =>
  (await rows<{ status: string }>('SELECT status FROM till_sessions WHERE id = $1', [tillId]))[0]!
    .status;

describe('till_closings', () => {
  it('POS-11 BR-MRT-04 the expected cash is cash sales − cash refunds + float; a small difference closes the till', async () => {
    // The manager signs in on this device to approve the void (SHF-06).
    await deviceClient(baseUrl, world, world.manager);
    await rows('UPDATE tenants SET cashier_return_limit_kobo = 200000 WHERE id = $1');
    const tillId = await openTill(0, '500000');
    const waters = line(water, '2000', '107500');
    const sold = await put(
      'mart_sales',
      1,
      sale(
        tillId,
        1,
        [waters, line(bread, '1000', '120000')],
        [cash('335000', '400000')],
        '335000',
      ),
    );
    const card = await put(
      'mart_sales',
      2,
      sale(
        tillId,
        2,
        [line(water, '1000', '107500')],
        [
          {
            id: randomUUID(),
            method: 'card',
            amount_kobo: '107500',
            tendered_kobo: null,
            reference: 'T1',
          },
        ],
        '107500',
      ),
    );
    const voided = await put(
      'mart_sales',
      3,
      sale(tillId, 3, [line(bread, '1000', '120000')], [cash('120000')], '120000'),
    );
    expect([sold.status, card.status, voided.status]).toEqual(['applied', 'applied', 'applied']);
    expect(
      await put('mart_sale_voids', 4, {
        till_session_id: tillId,
        sale_id: voided.id,
        reason: 'mistake',
        note: null,
        approved_by: world.manager.userId,
      }),
    ).toMatchObject({ status: 'applied' });
    expect(
      await put('mart_returns', 5, {
        till_session_id: tillId,
        sale_id: sold.id,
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

    // 335,000 cash − 107,500 refunded + 500,000 float; the voided cash sale and the card sale don't count.
    const closed = await count(tillId, 1, '727000');
    expect(closed).toMatchObject({ status: 'applied' });
    const [stored] = await rows<Record<string, string | number>>(
      `SELECT attempt, cash_sales_kobo, cash_refunds_kobo, petty_cash_kobo, opening_float_kobo, card_kobo,
              transfer_kobo, expected_cash_kobo, declared_cash_kobo, variance_kobo, band
         FROM till_closings WHERE id = $1`,
      [closed.id],
    );
    expect(stored).toEqual({
      attempt: 1,
      cash_sales_kobo: '335000',
      cash_refunds_kobo: '107500',
      petty_cash_kobo: '0',
      opening_float_kobo: '500000',
      card_kobo: '107500',
      transfer_kobo: '0',
      expected_cash_kobo: '727500',
      declared_cash_kobo: '727000',
      variance_kobo: '-500',
      band: 'automatic',
    });
    expect(await statusOf(tillId)).toBe('closed');
    const [audit] = await rows<{ action: string }>(
      `SELECT action FROM audit_log WHERE tenant_id = $1 AND entity_id = $2 AND action = 'till.close'`,
      [world.tenantId, tillId],
    );
    expect(audit).toEqual({ action: 'till.close' });

    // Nothing more goes into a closed till, and it is not counted twice.
    expect(
      await put(
        'mart_sales',
        31,
        sale(tillId, 4, [line(bread, '1000', '120000')], [cash('120000')], '120000'),
      ),
    ).toMatchObject({ status: 'rejected', code: 'TILL_CLOSED' });
    expect(await count(tillId, 2, '727000', 32)).toMatchObject({
      status: 'rejected',
      code: 'TILL_CLOSED',
    });
  });

  it('POS-11 a sale, void and return made before the count but uploaded after it are applied and flagged; the count stays', async () => {
    await deviceClient(baseUrl, world, world.manager);
    await rows('UPDATE tenants SET cashier_return_limit_kobo = 200000 WHERE id = $1');
    const tillId = await openTill(0, '500000');
    const breads = line(bread, '1000', '120000');
    const early = await put('mart_sales', 1, sale(tillId, 1, [breads], [cash('120000')], '120000'));
    const other = await put(
      'mart_sales',
      2,
      sale(tillId, 2, [line(bread, '1000', '120000')], [cash('120000')], '120000'),
    );
    expect([early.status, other.status]).toEqual(['applied', 'applied']);
    // Counted at minute 30 with the ₦2,400 the server knew of.
    const closed = await count(tillId, 1, '740000');
    expect(closed).toMatchObject({ status: 'applied' });
    expect(await statusOf(tillId)).toBe('closed');

    // Made at minutes 10 to 12, they arrive now.
    const late = { status: 'applied', code: 'MADE_BEFORE_COUNT' };
    const sold = await put(
      'mart_sales',
      10,
      sale(tillId, 3, [line(water, '1000', '107500')], [cash('107500')], '107500'),
    );
    expect(sold).toMatchObject(late);
    expect(sold.reason).toContain('₦1,075.00 in cash');
    const voided = await put('mart_sale_voids', 11, {
      till_session_id: tillId,
      sale_id: other.id,
      reason: 'mistake',
      note: null,
      approved_by: world.manager.userId,
    });
    expect(voided).toMatchObject(late);
    expect(voided.reason).toContain('void of receipt');
    const returned = await put('mart_returns', 12, {
      till_session_id: tillId,
      sale_id: early.id,
      reason: 'faulty',
      note: null,
      refund_method: 'cash',
      refund_kobo: '120000',
      approved_by: null,
      lines: JSON.stringify([
        {
          id: randomUUID(),
          sale_line_id: breads.id,
          quantity_milli: '1000',
          condition: 'saleable',
        },
      ]),
    });
    expect(returned).toMatchObject(late);
    expect(returned.reason).toContain('₦1,200.00 in cash refunded');
    // Each moved the stock; the count is as it was.
    expect(
      await rows('SELECT count(*)::int AS entries FROM stock_ledger WHERE tenant_id = $1'),
    ).toEqual([{ entries: 5 }]);
    expect(
      await rows(
        'SELECT expected_cash_kobo, variance_kobo FROM till_closings WHERE till_session_id = $1',
        [tillId],
      ),
    ).toEqual([{ expected_cash_kobo: '740000', variance_kobo: '0' }]);
    // Made after the count: refused.
    expect(
      await put(
        'mart_sales',
        31,
        sale(tillId, 4, [line(bread, '1000', '120000')], [cash('120000')], '120000'),
      ),
    ).toMatchObject({ status: 'rejected', code: 'TILL_CLOSED' });
  });

  it('POS-11 a count by note must add up to the total; the notes are kept', async () => {
    const tillId = await openTill(0, '0');
    expect(
      await count(tillId, 1, '0', 30, { cashCount: { notes: { '1000': 2 }, coins_kobo: '0' } }),
    ).toMatchObject({ status: 'rejected', code: 'INVALID_RECORD' });
    const done = await count(tillId, 1, '250000', 31, {
      cashCount: { notes: { '1000': 2, '500': 1 }, coins_kobo: '0' },
    });
    expect(done).toMatchObject({ status: 'applied' });
    const [stored] = await rows<{ cash_count: object; variance_kobo: string; band: string }>(
      'SELECT cash_count, variance_kobo, band FROM till_closings WHERE id = $1',
      [done.id],
    );
    expect(stored).toEqual({
      cash_count: { notes: { '1000': 2, '500': 1 }, coinsKobo: '0' },
      variance_kobo: '250000',
      band: 'manager',
    });
  });

  it("POS-11 BR-MRT-04 the till's own limits decide the band, not the shifts'", async () => {
    await rows(
      `UPDATE tenants SET till_variance_tier1_kobo = 0, till_variance_tier2_kobo = 100,
              variance_tier1_kobo = 100000 WHERE id = $1`,
    );
    const tillId = await openTill(0, '1000');
    const done = await count(tillId, 1, '999');
    const [stored] = await rows<{ band: string }>('SELECT band FROM till_closings WHERE id = $1', [
      done.id,
    ]);
    expect(stored).toEqual({ band: 'manager' });
    expect(await statusOf(tillId)).toBe('pending_approval');
  });

  it("POS-11 a station manager may count a cashier's till for them", async () => {
    const tillId = await openTill(0, '0');
    const managerDevice = await deviceClient(baseUrl, world, world.manager);
    // The manager takes the cashier's device to count for them.
    const done = await count(tillId, 1, '0', 30, { person: world.manager, from: managerDevice });
    expect(done).toMatchObject({ status: 'applied' });
  });

  it('POS-11 a till or count the server does not know is refused, not taken', async () => {
    expect(await count(randomUUID(), 1, '0')).toMatchObject({
      status: 'rejected',
      code: 'NOT_FOUND',
    });
    const tillId = await openTill(0, '0');
    const managerDevice = await deviceClient(baseUrl, world, world.manager);
    expect(
      await decide(tillId, randomUUID(), 'accept', world.manager, managerDevice),
    ).toMatchObject({ status: 'rejected', code: 'NOT_FOUND' });
  });
});

describe('till_decisions', () => {
  /** A till left ₦2,000 short: the station manager's band at the first limits. */
  /** Who was told what about a till. */
  const told = (tillId: string) =>
    rows<{ user_id: string; type: string; entity_type: string; record: string }>(
      `SELECT user_id, type, entity_type, params->>'record' AS record FROM notifications
        WHERE tenant_id = $1 AND entity_id = $2 ORDER BY created_at, type, user_id`,
      [world.tenantId, tillId],
    );

  async function shortTill() {
    const tillId = await openTill(0, '500000');
    const counted = await count(tillId, 1, '300000');
    expect(counted).toMatchObject({ status: 'applied' });
    expect(await statusOf(tillId)).toBe('pending_approval');
    return { tillId, closingId: counted.id };
  }

  it('POS-11 BR-SHF-08 a difference above the first limit waits; sent back, the till is counted again', async () => {
    const { tillId, closingId } = await shortTill();
    expect(await count(tillId, 2, '500000', 31)).toMatchObject({
      status: 'rejected',
      code: 'ALREADY_COUNTED',
    });
    // The cashier can't decide a difference (no variance permission).
    expect(await decide(tillId, closingId, 'accept', world.attendant, cashier)).toMatchObject({
      status: 'rejected',
      code: 'PERMISSION_DENIED',
    });
    const managerDevice = await deviceClient(baseUrl, world, world.manager);
    expect(await decide(tillId, closingId, 'recount', world.manager, managerDevice)).toMatchObject({
      status: 'applied',
    });
    expect(await statusOf(tillId)).toBe('pending_approval');
    expect(await count(tillId, 1, '500000', 41)).toMatchObject({
      status: 'rejected',
      code: 'INVALID_RECORD',
    });
    expect(await count(tillId, 2, '499500', 42)).toMatchObject({ status: 'applied' });
    expect(await statusOf(tillId)).toBe('closed');
  });

  it('POS-11 a manager accepts the difference and the till closes; it is decided once', async () => {
    const { tillId, closingId } = await shortTill();
    const managerDevice = await deviceClient(baseUrl, world, world.manager);
    const accepted = await decide(tillId, closingId, 'accept', world.manager, managerDevice);
    expect(accepted).toMatchObject({ status: 'applied' });
    expect(await statusOf(tillId)).toBe('closed');
    const [decision] = await rows<Record<string, string>>(
      'SELECT decision, comment, decided_by, decided_by_name FROM till_decisions WHERE id = $1',
      [accepted.id],
    );
    expect(decision).toMatchObject({
      decision: 'accept',
      comment: 'Checked the drawer',
      decided_by: world.manager.userId,
    });
    expect(decision!.decided_by_name).toBeTruthy();
    const [audit] = await rows<{ reason: string }>(
      `SELECT reason FROM audit_log WHERE tenant_id = $1 AND entity_id = $2 AND action = 'till.variance.accept'`,
      [world.tenantId, tillId],
    );
    expect(audit).toEqual({ reason: 'Checked the drawer' });
    expect(
      await decide(tillId, closingId, 'recount', world.manager, managerDevice, 41),
    ).toMatchObject({ status: 'rejected', code: 'ALREADY_DECIDED' });
  });

  it('POS-11 BR-SHF-08 above the second limit only an owner decides', async () => {
    const tillId = await openTill(0, '2000000');
    const counted = await count(tillId, 1, '0');
    const managerDevice = await deviceClient(baseUrl, world, world.manager);
    expect(await decide(tillId, counted.id, 'accept', world.manager, managerDevice)).toMatchObject({
      status: 'rejected',
      code: 'OWNER_REQUIRED',
    });
    const ownerDevice = await deviceClient(baseUrl, world, world.owner);
    expect(await decide(tillId, counted.id, 'accept', world.owner, ownerDevice, 41)).toMatchObject({
      status: 'applied',
    });
    expect(await statusOf(tillId)).toBe('closed');
  });

  it('POS-11 NOT-03 a till difference tells those who decide it, as a till, and the cashier hears the decision', async () => {
    const { tillId, closingId } = await shortTill();
    const asked = await told(tillId);
    expect(
      asked.every((each) => each.entity_type === 'till_session' && each.record === 'till'),
    ).toBe(true);
    expect(asked.map((each) => each.type)).not.toContain('variance_above_tier2');
    const askedWho = asked.map((each) => each.user_id);
    expect(askedWho).toContain(world.manager.userId);
    expect(askedWho).not.toContain(world.attendant.userId);

    const managerDevice = await deviceClient(baseUrl, world, world.manager);
    expect(await decide(tillId, closingId, 'recount', world.manager, managerDevice)).toMatchObject({
      status: 'applied',
    });
    const decided = (await told(tillId)).filter((each) => each.type === 'approval_decided');
    expect(decided.map((each) => each.user_id)).toEqual([world.attendant.userId]);
  });

  it('POS-11 NOT-03 above the second limit the owners are asked about a till, and the managers know', async () => {
    const big = await openTill(0, '2000000');
    expect(await count(big, 1, '0')).toMatchObject({ status: 'applied' });
    const large = await told(big);
    expect(
      large.filter((each) => each.type === 'approval_requested').map((each) => each.user_id),
    ).toEqual([world.owner.userId]);
    expect(
      large.filter((each) => each.type === 'variance_above_tier2').map((each) => each.user_id),
    ).toContain(world.manager.userId);
  });

  it('ROLE-03 BR-APR-04 a manager does not decide their own till; an owner does', async () => {
    const managerDevice = await deviceClient(baseUrl, world, world.manager);
    const own = await put(
      'till_sessions',
      0,
      { cashier_id: world.manager.userId, opening_float_kobo: '500000' },
      world.manager,
      managerDevice,
    );
    expect(own).toMatchObject({ status: 'applied' });
    const counted = await count(own.id, 1, '300000', 30, {
      person: world.manager,
      from: managerDevice,
    });
    expect(await decide(own.id, counted.id, 'accept', world.manager, managerDevice)).toMatchObject({
      status: 'rejected',
      code: 'OWN_VARIANCE',
    });
    const ownerDevice = await deviceClient(baseUrl, world, world.owner);
    expect(await decide(own.id, counted.id, 'accept', world.owner, ownerDevice, 41)).toMatchObject({
      status: 'applied',
    });
  });

  it("BR-APR-04 a sole owner's own till above the second limit is self-approved and labelled", async () => {
    const ownerDevice = await deviceClient(baseUrl, world, world.owner);
    const own = await put(
      'till_sessions',
      0,
      { cashier_id: world.owner.userId, opening_float_kobo: '2000000' },
      world.owner,
      ownerDevice,
    );
    const counted = await count(own.id, 1, '0', 30, { person: world.owner, from: ownerDevice });
    expect(await decide(own.id, counted.id, 'accept', world.owner, ownerDevice)).toMatchObject({
      status: 'applied',
    });
    const [audit] = await rows<{ reason: string }>(
      `SELECT reason FROM audit_log WHERE tenant_id = $1 AND entity_id = $2 AND action = 'till.variance.accept'`,
      [world.tenantId, own.id],
    );
    expect(audit).toEqual({ reason: 'owner self-approved: Checked the drawer' });
  });
});
