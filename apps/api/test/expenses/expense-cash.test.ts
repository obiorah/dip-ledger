// EXP1-02, EXP1-03, EXP1-04, BR-APR-04 (P1.6): deciding an expense, and what a cash expense does to the
// expected cash of its shift or till, before and after the count.
import { beforeEach, describe, expect, it } from 'vitest';
import type { ShiftDay, ShiftReport, TillSummary } from '@dip-ledger/contracts';
import {
  at,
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
} from '../mart/till-world.js';
import { signIn } from '../support/world.js';

// The attendant is also the mart cashier here (ROLE-02).
const shared = tillWorld();
let { baseUrl, world, owner, water } = shared;
let managerDevice: ApiClient;
let managerWeb: ApiClient;
let diesel: string;
let nozzle: string;

const naira = (amount: number) => String(amount * 100);

beforeEach(async () => {
  ({ baseUrl, world, owner, water } = shared);
  managerDevice = await deviceClient(baseUrl, world, world.manager);
  managerWeb = await signIn(baseUrl, world.manager.email, world.tenantId);
  diesel = (
    await rows<{ id: string }>(
      `SELECT id FROM expense_categories WHERE tenant_id = $1 AND preset_key = 'generator_diesel'`,
    )
  )[0]!.id;
  const { products } = await read<{ products: { id: string; presetKey: string }[] }>(
    await owner.get('/products'),
  );
  const pms = products.find((product) => product.presetKey === 'PMS')!.id;
  const tank = await owner.post(`/stations/${world.stationId}/tanks`, {
    name: 'Tank 1',
    productId: pms,
    capacityMilli: '33000000',
  });
  await owner.post(`/stations/${world.stationId}/pumps`, {
    name: 'Pump 1',
    nozzles: [{ name: 'A', tankId: (await read<{ id: string }>(tank)).id, startingMeter: '1000' }],
  });
  const station = await read<{ pumps: { nozzles: { id: string }[] }[] }>(
    await owner.get(`/stations/${world.stationId}`),
  );
  nozzle = station.pumps[0]!.nozzles[0]!.id;
  await rows(
    `INSERT INTO prices (tenant_id, product_id, price_kobo, effective_at, set_by)
     VALUES ($1, $2, 95000, now() - interval '3 days', $3)`,
    [world.tenantId, pms, world.owner.userId],
  );
  // The water is sold at the pumps too (POS-12).
  expect((await owner.patch(`/catalogue/${water}`, { forecourt: true })).status).toBe(204);
});

/** The attendant's shift on nozzle A, totals mode. */
async function openShift() {
  const shift = await put('shifts', 0, {
    attendant_id: world.attendant.userId,
    mode: 'totals',
    nozzles: JSON.stringify([{ nozzle_id: nozzle, opening_meter: '1000', previous_meter: '1000' }]),
  });
  expect([shift.status, shift.reason]).toEqual(['applied', undefined]);
  return shift.id;
}
/** 100 litres at ₦950 by the meter, all in cash: ₦95,000 of fuel. */
const closeShift = (shiftId: string, declared: string, minute = 30) =>
  put('shift_closings', minute, {
    shift_id: shiftId,
    nozzles: JSON.stringify([{ nozzle_id: nozzle, closing_meter: '1100' }]),
    card_kobo: '0',
    transfer_kobo: '0',
    declared_cash_kobo: declared,
    expected_cash_kobo: declared,
  });
const spend = (minute: number, more: object, by = world.attendant, from?: ApiClient) =>
  put(
    'expenses',
    minute,
    {
      category_id: diesel,
      amount_kobo: naira(15_000),
      payee: 'Tunde Fuels',
      source: 'shift_cash',
      spent_on: at(minute).toISOString().slice(0, 10),
      note: 'Generator diesel, 20 litres',
      ...more,
    },
    by,
    from,
  );
const decide = (client: ApiClient, expenseId: string, decision: string, reason?: string) =>
  client.post(`/expenses/${expenseId}/decision`, { decision, ...(reason ? { reason } : {}) });
const declarations = (shiftId: string) =>
  rows<Record<string, string>>(
    `SELECT d.expected_cash_kobo, d.petty_cash_kobo, d.mart_cash_kobo, d.variance_kobo, d.band
       FROM shift_declarations d JOIN shift_closings c ON c.id = d.closing_id
      WHERE d.shift_id = $1 ORDER BY c.version, d.attempt`,
    [shiftId],
  );
const changes = (shiftId: string) =>
  rows<Record<string, string>>(
    `SELECT change_kobo, expected_cash_kobo, variance_kobo, band FROM expense_cash_changes
      WHERE shift_id = $1 ORDER BY created_at, id`,
    [shiftId],
  );
const status = async (shiftId: string) =>
  (await rows<{ status: string }>('SELECT status FROM shifts WHERE id = $1', [shiftId]))[0]!.status;
async function report(shiftId: string): Promise<ShiftReport> {
  const [{ day }] = (await rows<{ day: string }>(
    'SELECT trading_day::text AS day FROM shifts WHERE id = $1',
    [shiftId],
  )) as [{ day: string }];
  const response = await owner.get(
    `/shifts/reports?stationId=${world.stationId}&tradingDay=${day}`,
  );
  expect(response.status).toBe(200);
  const { shifts } = await read<ShiftDay>(response);
  return shifts.find((shift) => shift.shiftId === shiftId)!;
}

describe('an expense from shift cash (EXP1-03)', () => {
  it('EXP1-03 an approved generator-diesel expense from shift cash lowers the expected cash and the variance; a pending one does not', async () => {
    const shiftId = await openShift();
    const diesel20 = await spend(5, { shift_id: shiftId });
    expect(diesel20).toMatchObject({ status: 'applied' });
    // Above ₦20,000 it waits.
    const waiting = await spend(6, { shift_id: shiftId, amount_kobo: naira(25_000) });
    expect(waiting).toMatchObject({ status: 'applied' });

    // ₦95,000 of fuel less the ₦15,000 approved: ₦80,000 expected, and ₦80,000 counted.
    expect(await closeShift(shiftId, naira(80_000))).toMatchObject({ status: 'applied' });
    expect(await declarations(shiftId)).toEqual([
      {
        expected_cash_kobo: naira(80_000),
        petty_cash_kobo: naira(15_000),
        mart_cash_kobo: '0',
        variance_kobo: '0',
        band: 'automatic',
      },
    ]);
    expect(await status(shiftId)).toBe('closed');

    const shown = await report(shiftId);
    expect(shown.declarations.at(-1)).toMatchObject({
      expectedCashKobo: naira(80_000),
      pettyCashKobo: naira(15_000),
      varianceKobo: '0',
      afterExpenses: null,
    });
    expect(shown.expenses).toMatchObject({
      approvedKobo: naira(15_000),
      pendingKobo: naira(25_000),
      rejectedKobo: '0',
      items: [
        { id: diesel20.id, status: 'approved', categoryName: expect.any(String) },
        { id: waiting.id, status: 'pending' },
      ],
    });
  });

  it('EXP1-03 approved after the close, it writes a change, audited; the count stays and a waiting shift within the limit closes', async () => {
    const shiftId = await openShift();
    const expense = await spend(5, { shift_id: shiftId, amount_kobo: naira(25_000) });
    // The attendant paid ₦25,000 out, so counts ₦70,000: ₦25,000 short until it is approved.
    await closeShift(shiftId, naira(70_000));
    expect(await status(shiftId)).toBe('pending_approval');
    const counted = await declarations(shiftId);
    expect(counted).toEqual([
      expect.objectContaining({
        expected_cash_kobo: naira(95_000),
        petty_cash_kobo: '0',
        variance_kobo: `-${naira(25_000)}`,
        band: 'owner',
      }),
    ]);

    expect((await decide(owner, expense.id, 'approved')).status).toBe(204);
    expect(await declarations(shiftId)).toEqual(counted);
    expect(await changes(shiftId)).toEqual([
      {
        change_kobo: `-${naira(25_000)}`,
        expected_cash_kobo: naira(70_000),
        variance_kobo: '0',
        band: 'automatic',
      },
    ]);
    expect(await status(shiftId)).toBe('closed');
    const [audit] = await rows<{ before: object; after: object }>(
      `SELECT before, after FROM audit_log WHERE action = 'expense.cash_change' AND entity_id = $1`,
      [shiftId],
    );
    expect(audit).toMatchObject({
      before: { status: 'pending_approval', expectedCashKobo: naira(95_000) },
      after: { status: 'closed', expectedCashKobo: naira(70_000), varianceKobo: '0' },
    });
    expect((await report(shiftId)).declarations.at(-1)).toMatchObject({
      expectedCashKobo: naira(95_000),
      varianceKobo: `-${naira(25_000)}`,
      afterExpenses: { expectedCashKobo: naira(70_000), varianceKobo: '0', band: 'automatic' },
    });
  });

  it('EXP1-03 a closed shift stays closed; reversing an approval needs a reason and writes a change back', async () => {
    const shiftId = await openShift();
    const expense = await spend(5, { shift_id: shiftId, amount_kobo: naira(25_000) });
    await closeShift(shiftId, naira(70_000));
    expect((await decide(owner, expense.id, 'approved')).status).toBe(204);
    expect(await status(shiftId)).toBe('closed');

    expect((await decide(owner, expense.id, 'reversed')).status).toBe(400);
    expect((await decide(owner, expense.id, 'reversed', 'Paid twice')).status).toBe(204);
    expect((await changes(shiftId)).at(-1)).toEqual({
      change_kobo: naira(25_000),
      expected_cash_kobo: naira(95_000),
      variance_kobo: `-${naira(25_000)}`,
      band: 'owner',
    });
    expect(await status(shiftId)).toBe('closed');
    expect(
      await rows(
        `SELECT user_id, params->>'decision' AS decision FROM notifications
          WHERE entity_id = $1 AND type = 'approval_decided' ORDER BY created_at`,
        [expense.id],
      ),
    ).toEqual([
      { user_id: world.attendant.userId, decision: 'approve' },
      { user_id: world.attendant.userId, decision: 'reverse' },
    ]);
  });

  it('EXP1-04 a rejected expense paid from cash is listed as unapproved cash out and changes nothing', async () => {
    const shiftId = await openShift();
    const expense = await spend(5, { shift_id: shiftId, amount_kobo: naira(25_000) });
    await closeShift(shiftId, naira(70_000));
    expect((await decide(owner, expense.id, 'rejected', 'No receipt')).status).toBe(204);
    expect(await changes(shiftId)).toEqual([]);
    expect(await status(shiftId)).toBe('pending_approval');
    const shown = await report(shiftId);
    expect(shown.expenses).toMatchObject({
      approvedKobo: '0',
      pendingKobo: '0',
      rejectedKobo: naira(25_000),
      items: [{ id: expense.id, status: 'rejected' }],
    });
    expect(shown.declarations.at(-1)).toMatchObject({ afterExpenses: null });
    // NOT-05: the maker hears of it; the amount is in the inbox detail, not the push text.
    expect(
      await rows(
        `SELECT user_id, params->>'decision' AS decision FROM notifications
          WHERE entity_id = $1 AND type = 'approval_decided'`,
        [expense.id],
      ),
    ).toEqual([{ user_id: world.attendant.userId, decision: 'reject' }]);
  });
});

describe('an expense approved automatically after the count (EXP1-03, CTO 1 Jan 2027)', () => {
  const afterCount = (entityId: string) =>
    rows<{ user_id: string; type: string; amount: string }>(
      `SELECT user_id, type, params->>'amountKobo' AS amount FROM notifications
        WHERE tenant_id = $1 AND entity_id = $2 AND type = 'expense_after_count' ORDER BY user_id`,
      [world.tenantId, entityId],
    );

  it('EXP1-03 an expense approved automatically after the count never closes a waiting shift; it keeps the count’s band', async () => {
    const shiftId = await openShift();
    // ₦20,000 short at the count: an owner decides it.
    const closed = await closeShift(shiftId, naira(75_000));
    expect(await status(shiftId)).toBe('pending_approval');
    // Made at minute 20, before the count, sent after it, and approved automatically.
    const late = await spend(20, { shift_id: shiftId, amount_kobo: naira(19_500) });
    expect(late).toMatchObject({ status: 'applied' });
    expect(await changes(shiftId)).toEqual([
      {
        change_kobo: `-${naira(19_500)}`,
        expected_cash_kobo: naira(75_500),
        variance_kobo: `-${naira(500)}`,
        band: 'owner',
      },
    ]);
    expect(await status(shiftId)).toBe('pending_approval');
    const shown = await report(shiftId);
    expect(shown.declarations.at(-1)).toMatchObject({
      afterExpenses: { varianceKobo: `-${naira(500)}`, band: 'owner' },
    });
    const item = shown.expenses!.items.find((each) => each.id === late.id)!;
    expect(item.arrivedAfterCountAt).toEqual(expect.any(String));
    // Nothing is closed or decided yet, so nobody is told it arrived after the count.
    expect(await afterCount(shiftId)).toEqual([]);

    // A manager may not decide an owner-band count; the owner may, as now.
    const decision = { decision: 'approve', comment: 'Counted' };
    const byManager = await managerWeb.post(`/shifts/approvals/${closed.id}/decision`, decision);
    expect([byManager.status, await byManager.text()]).toEqual([
      403,
      expect.stringContaining('OWNER_REQUIRED'),
    ]);
    expect((await owner.post(`/shifts/approvals/${closed.id}/decision`, decision)).status).toBe(
      204,
    );
    expect(await status(shiftId)).toBe('closed');
  });

  it('EXP1-03 an approval by a person may still close a waiting shift', async () => {
    const shiftId = await openShift();
    const expense = await spend(5, { shift_id: shiftId, amount_kobo: naira(25_000) });
    await closeShift(shiftId, naira(70_000));
    expect((await decide(owner, expense.id, 'approved')).status).toBe(204);
    expect(await status(shiftId)).toBe('closed');
    expect((await report(shiftId)).expenses!.items[0]!.arrivedAfterCountAt ?? null).toBeNull();
  });

  it('EXP1-03 a closed shift stays closed, and the station’s managers and the owners are told an expense arrived after the count', async () => {
    const shiftId = await openShift();
    expect(await closeShift(shiftId, naira(95_000))).toMatchObject({ status: 'applied' });
    expect(await status(shiftId)).toBe('closed');
    const late = await spend(20, { shift_id: shiftId, amount_kobo: naira(5_000) });
    expect(late).toMatchObject({ status: 'applied' });
    expect(await status(shiftId)).toBe('closed');
    expect(await changes(shiftId)).toEqual([
      expect.objectContaining({ change_kobo: `-${naira(5_000)}`, band: 'manager' }),
    ]);
    expect(await afterCount(shiftId)).toEqual(
      [world.manager.userId, world.owner.userId].sort().map((user_id) => ({
        user_id,
        type: 'expense_after_count',
        amount: naira(5_000),
      })),
    );
    expect(
      (await report(shiftId)).expenses!.items.find((each) => each.id === late.id),
    ).toMatchObject({ arrivedAfterCountAt: expect.any(String) });
  });

  it('EXP1-03 BR-MRT-04 the same goes for a mart till: it keeps waiting with the band its count had', async () => {
    const tillId = await openTill(0, '0');
    expect(
      await put(
        'mart_sales',
        1,
        sale(tillId, 1, [line(water, '1000', '107500')], [cash('107500')], '107500'),
      ),
    ).toMatchObject({ status: 'applied' });
    // ₦1,075 expected and nothing counted: ₦1,075 short, above tier 1 (₦1,000), so a manager decides it.
    const counted = await put('till_closings', 10, {
      till_session_id: tillId,
      attempt: 1,
      declared_cash_kobo: '0',
      cash_count: null,
    });
    expect(counted).toMatchObject({ status: 'applied' });
    const [before] = await rows<{ status: string; band: string }>(
      `SELECT s.status, c.band FROM till_sessions s JOIN till_closings c ON c.till_session_id = s.id
        WHERE s.id = $1`,
      [tillId],
    );
    expect(before).toEqual({ status: 'pending_approval', band: 'manager' });
    const late = await spend(5, {
      source: 'till_cash',
      till_session_id: tillId,
      amount_kobo: '107500',
    });
    expect(late).toMatchObject({ status: 'applied' });
    const [after] = await rows<{ status: string }>(
      'SELECT status FROM till_sessions WHERE id = $1',
      [tillId],
    );
    expect(after!.status).toBe(before!.status);
    expect(
      await rows('SELECT band FROM expense_cash_changes WHERE till_session_id = $1', [tillId]),
    ).toEqual([{ band: before!.band }]);
    const [day] = await rows<{ day: string }>(
      'SELECT trading_day::text AS day FROM till_sessions WHERE id = $1',
      [tillId],
    );
    const tills = await read<TillSummary[]>(
      await managerWeb.get(`/mart/tills?stationId=${world.stationId}&tradingDay=${day!.day}`),
    );
    expect(
      tills.find((till) => till.id === tillId)!.expenses!.items.find((each) => each.id === late.id),
    ).toMatchObject({ arrivedAfterCountAt: expect.any(String) });
  });

  it('EXP1-02 automatic expenses that add up to more than the limit are shown together; the rule does not change', async () => {
    const shiftId = await openShift();
    for (const minute of [2, 3, 4, 5])
      expect(await spend(minute, { shift_id: shiftId, amount_kobo: naira(20_000) })).toMatchObject({
        status: 'applied',
      });
    // ₦95,000 of fuel less the ₦80,000 paid out.
    expect(await closeShift(shiftId, naira(15_000))).toMatchObject({ status: 'applied' });
    expect(await status(shiftId)).toBe('closed');
    const shown = await report(shiftId);
    expect(shown.expenses!.items.map((each) => each.status)).toEqual([
      'approved',
      'approved',
      'approved',
      'approved',
    ]);
    expect(shown.expenses!.automaticTogether).toEqual({ count: 4, totalKobo: naira(80_000) });
  });
});

describe('who decides (EXP1-02, BR-APR-04)', () => {
  it('EXP1-02 only its maker withdraws an expense, before a decision', async () => {
    const shiftId = await openShift();
    const expense = await spend(5, { shift_id: shiftId, amount_kobo: naira(25_000) });
    const notTheirs = await put(
      'expense_decisions',
      6,
      { expense_id: expense.id, decision: 'withdrawn' },
      world.manager,
      managerDevice,
    );
    expect(notTheirs).toMatchObject({ status: 'rejected', code: 'PERMISSION_DENIED' });
    const withdrawn = await put('expense_decisions', 7, {
      expense_id: expense.id,
      decision: 'withdrawn',
    });
    expect(withdrawn).toMatchObject({ status: 'applied' });
    expect(withdrawn.code).toBeUndefined();
    expect((await decide(owner, expense.id, 'approved')).status).toBe(409);
  });

  it('BR-APR-04 EXP1-02 nobody decides their own expense, and a manager decides none above the limit', async () => {
    const own = await spend(
      5,
      { source: 'bank_transfer', amount_kobo: naira(25_000) },
      world.manager,
      managerDevice,
    );
    expect(own).toMatchObject({ status: 'applied' });
    const mine = await decide(managerWeb, own.id, 'approved');
    expect(mine.status).toBe(403);
    expect(await mine.text()).toContain('OWN_EXPENSE');

    const shiftId = await openShift();
    const above = await spend(6, { shift_id: shiftId, amount_kobo: naira(25_000) });
    const refused = await decide(managerWeb, above.id, 'approved');
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('ABOVE_LIMIT');
    expect((await decide(owner, above.id, 'approved')).status).toBe(204);
    expect((await decide(owner, above.id, 'approved')).status).toBe(409);
  });
});

describe('an expense from till cash (EXP1-03, BR-MRT-04)', () => {
  it('EXP1-03 BR-MRT-04 an approved expense from a mart till’s cash lowers its expected cash', async () => {
    const tillId = await openTill(0, '500000');
    expect(
      await put(
        'mart_sales',
        1,
        sale(tillId, 1, [line(water, '1000', '107500')], [cash('107500')], '107500'),
      ),
    ).toMatchObject({ status: 'applied' });
    const paid = await spend(2, {
      source: 'till_cash',
      till_session_id: tillId,
      amount_kobo: naira(5_000),
    });
    expect(paid).toMatchObject({ status: 'applied' });
    // ₦1,075 of sales and the ₦5,000 float, less the ₦5,000 paid out.
    const counted = await put('till_closings', 10, {
      till_session_id: tillId,
      attempt: 1,
      declared_cash_kobo: '107500',
      cash_count: null,
    });
    expect(counted).toMatchObject({ status: 'applied' });
    expect(
      await rows(
        'SELECT petty_cash_kobo, expected_cash_kobo, variance_kobo, band FROM till_closings WHERE id = $1',
        [counted.id],
      ),
    ).toEqual([
      {
        petty_cash_kobo: naira(5_000),
        expected_cash_kobo: '107500',
        variance_kobo: '0',
        band: 'automatic',
      },
    ]);
    const [day] = await rows<{ day: string }>(
      'SELECT trading_day::text AS day FROM till_sessions WHERE id = $1',
      [tillId],
    );
    const tills = await read<TillSummary[]>(
      await managerWeb.get(`/mart/tills?stationId=${world.stationId}&tradingDay=${day!.day}`),
    );
    expect(tills.find((till) => till.id === tillId)).toMatchObject({
      count: { pettyCashKobo: naira(5_000), afterExpenses: null },
      expenses: { approvedKobo: naira(5_000), items: [{ id: paid.id, status: 'approved' }] },
    });
  });

  it('EXP1-03 POS-12 an expense from a forecourt till’s cash belongs to its shift', async () => {
    const shiftId = await openShift();
    const till = await put('till_sessions', 1, {
      cashier_id: world.attendant.userId,
      opening_float_kobo: '0',
      shift_id: shiftId,
    });
    expect(till).toMatchObject({ status: 'applied' });
    const paid = await spend(2, { source: 'till_cash', till_session_id: till.id });
    expect(paid).toMatchObject({ status: 'applied' });
    expect(
      await rows('SELECT shift_id, till_session_id FROM expenses WHERE id = $1', [paid.id]),
    ).toEqual([{ shift_id: shiftId, till_session_id: till.id }]);
    await closeShift(shiftId, naira(80_000));
    expect(await declarations(shiftId)).toEqual([
      expect.objectContaining({ petty_cash_kobo: naira(15_000), variance_kobo: '0' }),
    ]);
  });
});

describe('a reopened shift keeps its expenses (EXP1-03, SHF-17)', () => {
  type Step = 'sale' | 'expense' | 'correction';
  const ORDERS: Step[][] = [
    ['sale', 'expense', 'correction'],
    ['sale', 'correction', 'expense'],
    ['expense', 'sale', 'correction'],
    ['expense', 'correction', 'sale'],
    ['correction', 'sale', 'expense'],
    ['correction', 'expense', 'sale'],
  ];
  /** Two bottles of water (₦2,150), 90 litres really sold (₦85,500), ₦15,000 of diesel paid out. */
  const TRUE_CASH = 8_550_000n + 215_000n - 1_500_000n;

  it.each(ORDERS)(
    'EXP1-03 SHF-17 a late sale, a late expense and a correction give the same result in the order %s, %s, %s',
    async (...order: Step[]) => {
      const shiftId = await openShift();
      const till = await put('till_sessions', 1, {
        cashier_id: world.attendant.userId,
        opening_float_kobo: '0',
        shift_id: shiftId,
      });
      const oneWater = (seq: number) =>
        sale(till.id, seq, [line(water, '1000', '107500')], [cash('107500')], '107500');
      expect(await put('mart_sales', 2, oneWater(1))).toMatchObject({ status: 'applied' });
      // Counted at minute 10 with the meter misread as 1100; the owner accepts the difference.
      const closed = await closeShift(shiftId, TRUE_CASH.toString(), 10);
      expect(closed).toMatchObject({ status: 'applied' });
      expect(
        (
          await owner.post(`/shifts/approvals/${closed.id}/decision`, {
            decision: 'approve',
            comment: 'Counted',
          })
        ).status,
      ).toBe(204);

      for (const step of order) {
        if (step === 'sale')
          // Made at minute 5, before the count.
          expect(await put('mart_sales', 5, oneWater(2))).toMatchObject({
            status: 'applied',
            code: 'MADE_BEFORE_COUNT',
          });
        if (step === 'expense')
          // Made at minute 6, before the count, and approved at once.
          expect(await spend(6, { shift_id: shiftId })).toMatchObject({ status: 'applied' });
        if (step === 'correction') {
          expect(
            (await owner.post(`/shifts/${shiftId}/reopen`, { reason: 'Meter A misread' })).status,
          ).toBe(204);
          const corrected = await owner.post(`/shifts/${shiftId}/corrections`, {
            nozzles: [{ nozzleId: nozzle, openingMeter: '1000', closingMeter: '1090' }],
            cardKobo: '0',
            transferKobo: '0',
            declaredCashKobo: TRUE_CASH.toString(),
          });
          expect([corrected.status, corrected.status < 300 ? '' : await corrected.text()]).toEqual([
            204,
            '',
          ]);
        }
      }

      const last = (await report(shiftId)).declarations.at(-1)!;
      const shownKobo = BigInt(last.afterExpenses?.expectedCashKobo ?? last.expectedCashKobo);
      const martCash = BigInt((await declarations(shiftId)).at(-1)!.mart_cash_kobo!);
      // The expense is taken off once, whether the count saw it or a change after it.
      // TODO(PRD-GAP): a forecourt-till sale that arrives after the correction is applied and flagged in
      // "Needs attention" (POS-12) but is not added to the counted figures; with it, the cash is the same.
      expect(shownKobo + (215_000n - martCash)).toBe(TRUE_CASH);
      if (order.indexOf('sale') < order.indexOf('correction')) {
        expect(shownKobo).toBe(TRUE_CASH);
        expect(last.afterExpenses?.varianceKobo ?? last.varianceKobo).toBe('0');
      }
    },
  );
});
