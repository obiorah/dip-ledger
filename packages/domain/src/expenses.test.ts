import { describe, expect, it } from 'vitest';
import {
  afterExpenses,
  approvedAutomatically,
  cashOut,
  DEFAULT_AUTO_APPROVE_LIMIT_KOBO,
  expenseStatus,
  expenseTotals,
  firstDecision,
  automaticTogether,
  mayNotApprove,
  mayNotReverse,
  PRESET_EXPENSE_CATEGORIES,
  receiptFits,
  selfReversed,
  settingInForce,
  someoneElseMayDecide,
  spentDayAfterToday,
} from './expenses.js';
import { notificationText } from './notifications.js';
import { shiftTotals } from './shifts.js';
import { shiftMartCashKobo, tillExpectedCashKobo } from './mart.js';

const naira = (amount: number) => BigInt(amount) * 100n;

describe('EXP1 expenses', () => {
  it('EXP1-01 every business starts with operational and administrative categories', () => {
    const kinds = new Set(PRESET_EXPENSE_CATEGORIES.map(({ kind }) => kind));
    expect([...kinds]).toEqual(['operational', 'administrative']);
    expect(PRESET_EXPENSE_CATEGORIES.map(({ name }) => name)).toContain('Generator diesel');
    expect(new Set(PRESET_EXPENSE_CATEGORIES.map(({ key }) => key)).size).toBe(
      PRESET_EXPENSE_CATEGORIES.length,
    );
  });

  it('EXP1-02 at or below the limit an expense is approved as it is made; above it waits', () => {
    expect(DEFAULT_AUTO_APPROVE_LIMIT_KOBO).toBe(naira(20_000));
    expect(approvedAutomatically(naira(20_000), DEFAULT_AUTO_APPROVE_LIMIT_KOBO)).toBe(true);
    expect(approvedAutomatically(naira(20_000) + 1n, DEFAULT_AUTO_APPROVE_LIMIT_KOBO)).toBe(false);
    const made = { limitKobo: naira(20_000), byOwner: false, someoneElse: true };
    expect(firstDecision({ ...made, amountKobo: naira(15_000) })).toBe('auto_approved');
    expect(firstDecision({ ...made, amountKobo: naira(45_000) })).toBeNull();
  });

  it("EXP1-02 BR-APR-04 only a sole owner's own expense above the limit is owner self-approved", () => {
    const made = { amountKobo: naira(45_000), limitKobo: naira(20_000) };
    expect(firstDecision({ ...made, byOwner: true, someoneElse: false })).toBe('self_approved');
    expect(firstDecision({ ...made, byOwner: true, someoneElse: true })).toBeNull();
    expect(firstDecision({ ...made, byOwner: false, someoneElse: false })).toBeNull();
  });

  it('EXP1-02 the limit in force when the expense was made decides, however late it arrives', () => {
    const settings = [
      {
        effectiveFrom: new Date('2027-01-10T08:00:00Z'),
        autoApproveLimitKobo: naira(50_000),
        approverId: 'u2',
      },
      {
        effectiveFrom: new Date('2027-01-05T08:00:00Z'),
        autoApproveLimitKobo: naira(10_000),
        approverId: null,
      },
    ];
    expect(settingInForce(settings, new Date('2027-01-01T00:00:00Z')).autoApproveLimitKobo).toBe(
      DEFAULT_AUTO_APPROVE_LIMIT_KOBO,
    );
    expect(settingInForce(settings, new Date('2027-01-07T00:00:00Z')).autoApproveLimitKobo).toBe(
      naira(10_000),
    );
    const later = settingInForce(settings, new Date('2027-01-10T08:00:00Z'));
    expect(later.autoApproveLimitKobo).toBe(naira(50_000));
    expect(later.approverId).toBe('u2');
  });

  it('EXP1-02 ROLE-03 nobody approves their own; above the limit only an owner or the named approver', () => {
    const about = {
      createdBy: 'att',
      amountKobo: naira(45_000),
      isOwner: false,
      namedApproverId: null,
      limitNowKobo: naira(20_000),
    };
    expect(mayNotApprove({ ...about, approverId: 'att' })).toBe('own');
    expect(mayNotApprove({ ...about, approverId: 'own', isOwner: true })).toBeNull();
    expect(mayNotApprove({ ...about, approverId: 'mgr' })).toBe('above_limit');
    expect(mayNotApprove({ ...about, approverId: 'mgr', namedApproverId: 'mgr' })).toBeNull();
    expect(mayNotApprove({ ...about, approverId: 'mgr', amountKobo: naira(15_000) })).toBeNull();
    expect(mayNotApprove({ ...about, approverId: 'own', createdBy: 'own', isOwner: true })).toBe(
      'own',
    );
  });

  it('EXP1-02 an expense is pending, approved, rejected, withdrawn or reversed by its decisions', () => {
    expect(expenseStatus([])).toBe('pending');
    expect(expenseStatus([{ decision: 'auto_approved' }])).toBe('approved');
    expect(expenseStatus([{ decision: 'self_approved' }])).toBe('approved');
    expect(expenseStatus([{ decision: 'rejected' }])).toBe('rejected');
    expect(expenseStatus([{ decision: 'withdrawn' }])).toBe('withdrawn');
    expect(expenseStatus([{ decision: 'approved' }, { decision: 'reversed' }])).toBe('reversed');
  });

  it('EXP1-03 EXP1-04 only approved cash expenses lower expected cash; rejected ones are unapproved cash out', () => {
    const expenses = [
      { source: 'shift_cash', amountKobo: naira(8_000), status: 'approved' as const },
      { source: 'shift_cash', amountKobo: naira(30_000), status: 'pending' as const },
      { source: 'till_cash', amountKobo: naira(2_500), status: 'rejected' as const },
      { source: 'bank_transfer', amountKobo: naira(90_000), status: 'approved' as const },
      { source: 'card', amountKobo: naira(1_000), status: 'approved' as const },
      { source: 'shift_cash', amountKobo: naira(500), status: 'withdrawn' as const },
    ];
    expect(cashOut(expenses)).toEqual({
      approvedKobo: naira(8_000),
      pendingKobo: naira(30_000),
      rejectedKobo: naira(2_500),
    });
  });

  it('EXP1-03 BR-SHF-06 a generator-diesel expense from shift cash changes the variance (worked example)', () => {
    // Sales ₦500,000, card ₦100,000, transfer ₦50,000, diesel ₦15,000 from the shift's cash; ₦335,000 counted.
    const nozzle = {
      nozzleId: 'n1',
      opening: 0n,
      closing: 500_000n,
      segments: [{ from: new Date(0), priceKobo: 100_000n }],
      interimReadings: [],
      pumpTests: [],
      meterResets: [],
    };
    const outcome = shiftTotals([nozzle], {
      cardKobo: naira(100_000),
      transferKobo: naira(50_000),
      pettyCashKobo: naira(15_000),
    });
    if (!('totals' in outcome)) throw new Error('no totals');
    expect(outcome.totals.expectedSalesKobo).toBe(naira(500_000));
    expect(outcome.totals.expectedCashKobo).toBe(naira(335_000));
  });

  it('EXP1-03 BR-MRT-04 an approved till-cash expense lowers the till’s expected cash', () => {
    expect(
      tillExpectedCashKobo({
        cashSalesKobo: naira(60_000),
        cashRefundsKobo: naira(2_000),
        pettyCashKobo: naira(3_000),
        openingFloatKobo: naira(10_000),
      }),
    ).toBe(naira(65_000));
  });

  it('EXP1-03 approved after the close: the count stays and the difference after expenses is shown', () => {
    // Counted ₦335,000 against ₦350,000 expected: ₦15,000 short. Diesel ₦15,000 approved later.
    const count = {
      declaredCashKobo: naira(335_000),
      expectedCashKobo: naira(350_000),
      pettyCashKobo: 0n,
    };
    expect(afterExpenses({ ...count, pettyCashNowKobo: naira(15_000) })).toEqual({
      expectedCashKobo: naira(335_000),
      varianceKobo: 0n,
      changed: true,
    });
    // Reversed again: back to the count's figures.
    expect(afterExpenses({ ...count, pettyCashNowKobo: 0n })).toEqual({
      expectedCashKobo: naira(350_000),
      varianceKobo: naira(-15_000),
      changed: false,
    });
  });

  it('EXP1-03 POS-12 the shop cash worked back from a count adds back the expenses it took off', () => {
    // Fuel ₦500,000 less card ₦100,000 and transfer ₦50,000, plus ₦8,000 of shop cash, less ₦15,000 diesel.
    expect(
      shiftMartCashKobo({
        expectedSalesKobo: naira(500_000),
        cardKobo: naira(100_000),
        transferKobo: naira(50_000),
        expectedCashKobo: naira(343_000),
        pettyCashKobo: naira(15_000),
      }),
    ).toBe(naira(8_000));
  });

  it('EXP1-06 a receipt photo is kept only under 300 KB', () => {
    expect(receiptFits(299_999)).toBe(true);
    expect(receiptFits(300_000)).toBe(false);
    expect(receiptFits(0)).toBe(false);
  });

  it('EXP1-05 approved expenses add up by station, category and day', () => {
    const rows = [
      {
        stationId: 's1',
        categoryId: 'diesel',
        tradingDay: '2027-01-02',
        amountKobo: naira(15_000),
      },
      { stationId: 's1', categoryId: 'diesel', tradingDay: '2027-01-02', amountKobo: naira(5_000) },
      {
        stationId: 's1',
        categoryId: 'cleaning',
        tradingDay: '2027-01-02',
        amountKobo: naira(2_000),
      },
      { stationId: 's2', categoryId: 'diesel', tradingDay: '2027-01-03', amountKobo: naira(7_000) },
    ];
    expect(expenseTotals(rows, ['category'])).toEqual([
      {
        stationId: null,
        categoryId: 'diesel',
        tradingDay: null,
        amountKobo: naira(27_000),
        count: 3,
      },
      {
        stationId: null,
        categoryId: 'cleaning',
        tradingDay: null,
        amountKobo: naira(2_000),
        count: 1,
      },
    ]);
    expect(expenseTotals(rows, ['station', 'day']).map((each) => each.amountKobo)).toEqual([
      naira(22_000),
      naira(7_000),
    ]);
  });

  it('EXP1-02 asks for an approval without an amount or a name in the push text (NOT-05)', () => {
    const asked = notificationText('approval_requested', {
      record: 'expense',
      station: 'Lekki',
      person: 'Kemi Adebayo',
      amountKobo: naira(25_000).toString(),
      category: 'Generator diesel',
      payee: 'Tunde Fuels',
    });
    expect(asked.title).toBe('Expense to approve');
    expect(asked.body).toBe('An expense at Lekki waits for your decision.');
    expect(asked.body).not.toMatch(/₦|Kemi|25/);
    expect(asked.detail).toBe(
      'Kemi Adebayo spent ₦25,000.00 for Generator diesel paid to Tunde Fuels.',
    );
    const decided = notificationText('approval_decided', {
      record: 'expense',
      decision: 'reject',
      amountKobo: '100',
    });
    expect(decided.title).toBe('Expense rejected');
    expect(decided.body).not.toMatch(/₦/);
    const reversed = notificationText('approval_decided', {
      record: 'expense',
      station: 'Lekki',
      decision: 'reverse',
      amountKobo: '100',
      comment: 'Paid twice',
    });
    expect([reversed.title, reversed.body]).toEqual([
      'Expense reversed',
      'An approved expense at Lekki was reversed.',
    ]);
  });
});

describe('EXP1 CTO fixes of 1 Jan 2027', () => {
  const about = {
    approverId: 'owner',
    createdBy: 'owner',
    amountKobo: naira(90_000),
    isOwner: true,
    namedApproverId: null,
    limitNowKobo: naira(20_000),
  };

  it('EXP1-03 a sole owner may reverse their own expense only when nobody else could decide it', () => {
    expect(mayNotReverse({ ...about, someoneElse: false })).toBeNull();
    expect(mayNotReverse({ ...about, someoneElse: true })).toBe('own');
    // A manager never reverses their own.
    expect(mayNotReverse({ ...about, isOwner: false, someoneElse: false })).toBe('own');
    // Someone else's: as for approving.
    expect(
      mayNotReverse({ ...about, approverId: 'manager', isOwner: false, someoneElse: true }),
    ).toBe('above_limit');
    expect(selfReversed({ decision: 'reversed', decidedBy: 'owner' }, 'owner')).toBe(true);
    expect(selfReversed({ decision: 'reversed', decidedBy: 'other' }, 'owner')).toBe(false);
    expect(selfReversed({ decision: 'approved', decidedBy: 'owner' }, 'owner')).toBe(false);
  });

  it('EXP1-03 BR-APR-04 someone else could decide: another owner or the named approver above the limit, any approver within it', () => {
    const base = {
      holders: ['owner', 'manager'],
      owners: new Set(['owner']),
      createdBy: 'owner',
      amountKobo: naira(90_000),
      namedApproverId: null,
      limitNowKobo: naira(20_000),
    };
    expect(someoneElseMayDecide(base)).toBe(false);
    expect(someoneElseMayDecide({ ...base, namedApproverId: 'manager' })).toBe(true);
    expect(someoneElseMayDecide({ ...base, owners: new Set(['owner', 'manager']) })).toBe(true);
    expect(someoneElseMayDecide({ ...base, amountKobo: naira(15_000) })).toBe(true);
    expect(someoneElseMayDecide({ ...base, holders: ['owner'], amountKobo: naira(15_000) })).toBe(
      false,
    );
  });

  it('EXP1-01 a spent day after today in Lagos is refused; today and before are not', () => {
    // 23:30 on 31 Dec in UTC is 00:30 on 1 Jan in Lagos.
    const now = new Date('2026-12-31T23:30:00Z');
    expect(spentDayAfterToday('2027-01-01', now)).toBe(false);
    expect(spentDayAfterToday('2026-12-31', now)).toBe(false);
    expect(spentDayAfterToday('2027-01-02', now)).toBe(true);
  });

  it('EXP1-02 automatic expenses are shown together when they add up to more than the limit', () => {
    const one = (amount: number, minute: number, automatic = true) => ({
      amountKobo: naira(amount),
      limitKobo: naira(20_000),
      automatic,
      madeAt: new Date(Date.UTC(2027, 0, 1, 8, minute)),
    });
    expect(
      automaticTogether([one(20_000, 1), one(20_000, 2), one(20_000, 3), one(20_000, 4)]),
    ).toEqual({ count: 4, totalKobo: naira(80_000) });
    expect(automaticTogether([one(10_000, 1), one(10_000, 2)])).toBeNull();
    expect(automaticTogether([one(19_000, 1)])).toBeNull();
    // One approved by a person does not count.
    expect(automaticTogether([one(15_000, 1), one(15_000, 2, false)])).toBeNull();
    // The limit of the latest decides.
    expect(
      automaticTogether([one(15_000, 1), { ...one(15_000, 2), limitKobo: naira(50_000) }]),
    ).toBeNull();
  });

  it('EXP1-03 NOT-05 an expense that arrived after the count is told without an amount in the push text', () => {
    const told = notificationText('expense_after_count', {
      record: 'expense',
      station: 'Lekki',
      person: 'Kemi Adebayo',
      amountKobo: naira(5_000).toString(),
      category: 'Generator diesel',
      payee: 'Tunde Fuels',
    });
    expect(told.title).toBe('An expense arrived after the count');
    expect(told.body).not.toMatch(/₦|Kemi|5,000/);
    expect(told.detail).toContain('₦5,000.00');
  });
});
