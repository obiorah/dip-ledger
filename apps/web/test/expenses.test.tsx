import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ExpenseSummary, ExpenseTotalRow } from '@dip-ledger/contracts';
import {
  CategoryTable,
  ExpenseTable,
  LimitForm,
  RecordExpenseForm,
  TotalsTable,
} from '../components/expenses';
import {
  actionsOf,
  dayPlus,
  decidedText,
  limitText,
  recordInputOf,
  recordStations,
  settingInputOf,
  sortedCategories,
  sumOf,
  totalName,
} from '../lib/expenses';
import { expensesApi } from '../lib/expenses-api';
import { menuFor } from '../lib/session';
import type { Me } from '../lib/api';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const IKEJA = uuid(1);
const LEKKI = uuid(2);
const DIESEL = uuid(10);
const CLEANING = uuid(11);
const nothing = () => undefined;

const expense = (more: Partial<ExpenseSummary> = {}): ExpenseSummary => ({
  id: uuid(50),
  stationId: IKEJA,
  stationName: 'Ikeja',
  categoryId: DIESEL,
  categoryName: 'Generator diesel',
  amountKobo: '1500000',
  payee: 'Musa Fuel Supply',
  source: 'shift_cash',
  shiftId: uuid(60),
  tillSessionId: null,
  spentOn: '2026-12-29',
  tradingDay: '2026-12-29',
  note: null,
  madeAt: '2026-12-29T09:00:00Z',
  madeBy: 'Bayo',
  status: 'pending',
  decidedBy: null,
  decidedAt: null,
  reason: null,
  hasReceipt: false,
  may: { approve: false, reject: false, withdraw: false, reverse: false },
  ...more,
});

const total = (more: Partial<ExpenseTotalRow>): ExpenseTotalRow => ({
  approvedKobo: '0',
  pendingKobo: '0',
  rejectedKobo: '0',
  count: 0,
  ...more,
});

const names = {
  stations: new Map([
    [IKEJA, 'Ikeja'],
    [LEKKI, 'Lekki'],
  ]),
  categories: new Map([
    [DIESEL, 'Generator diesel'],
    [CLEANING, 'Cleaning'],
  ]),
};

describe('EXP1-05 the Expenses page figures', () => {
  it('EXP1-05 asks for the period, the station and the status', async () => {
    const asked: string[] = [];
    const json = async <T,>(method: string, path: string) => {
      asked.push(`${method} ${path}`);
      return undefined as T;
    };
    const calls = expensesApi(json);
    await calls.page({ from: '2026-12-23', to: '2026-12-29' });
    await calls.page({ from: '2026-12-23', to: '2026-12-29', stationId: IKEJA, status: 'pending' });
    await calls.setSetting(IKEJA, { auto_approve_limit_kobo: '2000000', approver_id: null });
    expect(asked).toEqual([
      'GET /expenses?from=2026-12-23&to=2026-12-29',
      `GET /expenses?from=2026-12-23&to=2026-12-29&stationId=${IKEJA}&status=pending`,
      `PUT /expenses/settings/${IKEJA}`,
    ]);
  });

  it('EXP1-05 names each totals row by category, station or day, and sums them', () => {
    const day = (text: string) => `day ${text}`;
    expect(totalName(total({ categoryId: CLEANING }), names, day)).toBe('Cleaning');
    expect(totalName(total({ stationId: LEKKI }), names, day)).toBe('Lekki');
    expect(totalName(total({ tradingDay: '2026-12-29' }), names, day)).toBe('day 2026-12-29');
    expect(totalName(total({ categoryId: uuid(99) }), names, day)).toBe(
      'A category no longer listed',
    );
    expect(
      sumOf([
        total({ approvedKobo: '1500000', pendingKobo: '3000000', count: 2 }),
        total({ approvedKobo: '500000', rejectedKobo: '2500000', count: 2 }),
      ]),
    ).toEqual({
      approvedKobo: '2000000',
      pendingKobo: '3000000',
      rejectedKobo: '2500000',
      count: 4,
    });
  });

  it('EXP1-05 shows the totals in naira, with a total row under more than one', () => {
    const html = renderToStaticMarkup(
      <TotalsTable
        title="Category"
        names={names}
        rows={[
          total({ categoryId: DIESEL, approvedKobo: '1500000', count: 1 }),
          total({ categoryId: CLEANING, pendingKobo: '3000000', count: 1 }),
        ]}
      />,
    );
    expect(html).toContain('By category');
    expect(html).toContain('Generator diesel');
    expect(html).toContain('₦15,000.00');
    expect(html).toContain('₦30,000.00');
    expect(html).toContain('Total');
    expect(renderToStaticMarkup(<TotalsTable title="Day" names={names} rows={[]} />)).toContain(
      'No expenses in this period.',
    );
  });

  it('EXP1-05 sets the default period as the week up to today', () => {
    expect(dayPlus('2026-12-29', -6)).toBe('2026-12-23');
    expect(dayPlus('2027-01-02', -6)).toBe('2026-12-27');
  });
});

describe('EXP1-02 BR-APR-04 deciding an expense on the web', () => {
  it('EXP1-02 shows only the buttons the API says the person may use', () => {
    expect(actionsOf(expense())).toEqual([]);
    expect(
      actionsOf(expense({ may: { approve: true, reject: true, withdraw: false, reverse: false } })),
    ).toEqual(['approve', 'reject']);
    const html = renderToStaticMarkup(
      <ExpenseTable
        onAction={nothing}
        expenses={[
          expense({ may: { approve: true, reject: true, withdraw: false, reverse: false } }),
          expense({
            id: uuid(51),
            status: 'approved',
            decidedBy: 'Owner self-approved',
            hasReceipt: true,
            may: { approve: false, reject: false, withdraw: false, reverse: true },
          }),
        ]}
      />,
    );
    expect(html).toContain('>Approve<');
    expect(html).toContain('>Reject<');
    expect(html).toContain('>Reverse<');
    expect(html).not.toContain('>Withdraw<');
    expect(html).toContain('Waiting for approval');
    expect(html).toContain('Owner self-approved');
    expect(html).toContain('See receipt');
    expect(html).toContain('₦15,000.00');
    expect(html).toContain('Shift cash');
  });

  it('BR-APR-04 says who decided, and why', () => {
    expect(decidedText(expense())).toBeNull();
    expect(decidedText(expense({ decidedBy: 'Approved automatically' }))).toBe(
      'Approved automatically',
    );
    expect(decidedText(expense({ decidedBy: 'Kemi', reason: 'No receipt' }))).toBe(
      'Kemi: No receipt',
    );
  });

  it('EXP1-02 checks the limit and sends it in kobo, with the named approver or none', () => {
    expect(settingInputOf({ limit: '25,000', approverId: uuid(7) })).toEqual({
      auto_approve_limit_kobo: '2500000',
      approver_id: uuid(7),
    });
    expect(settingInputOf({ limit: '0', approverId: '' })).toEqual({
      auto_approve_limit_kobo: '0',
      approver_id: null,
    });
    expect(() => settingInputOf({ limit: '12.345', approverId: '' })).toThrow(/naira/);
    expect(() => settingInputOf({ limit: '-5', approverId: '' })).toThrow(/naira/);
  });

  it('EXP1-02 says a station’s limit and who decides above it', () => {
    const setting = {
      stationId: IKEJA,
      autoApproveLimitKobo: '2000000',
      approverId: null,
      approverName: null,
      effectiveFrom: null,
    };
    expect(limitText(setting)).toBe(
      'Approved by itself up to ₦20,000.00; no named approver, so the owners decide above the limit.',
    );
    const html = renderToStaticMarkup(
      <LimitForm
        setting={{ ...setting, approverId: uuid(7), approverName: 'Kemi' }}
        stationName="Ikeja"
        approvers={[{ id: uuid(7), name: 'Kemi' }]}
        onSave={nothing}
      />,
    );
    expect(html).toContain('named approver Kemi');
    expect(html).toContain('This is the default limit.');
    expect(html).toContain('20,000.00');
    expect(html).toContain('No one named: the owners decide');
  });
});

describe('EXP1-01 recording an expense on the web', () => {
  const form = {
    stationId: IKEJA,
    categoryId: DIESEL,
    amount: '15,000.50',
    payee: '  Musa Fuel Supply ',
    source: 'card' as const,
    spentOn: '2027-01-01',
    note: ' ',
  };
  // 1 Jan 2027, 10:00 in Lagos.
  const now = new Date('2027-01-01T09:00:00Z');

  it('EXP1-01 the form sends kobo, a trimmed payee and no empty note', () => {
    expect(recordInputOf(uuid(70), form, now)).toEqual({
      id: uuid(70),
      station_id: IKEJA,
      category_id: DIESEL,
      amount_kobo: '1500050',
      payee: 'Musa Fuel Supply',
      source: 'card',
      spent_on: '2027-01-01',
      note: null,
    });
  });

  it('EXP1-01 the form refuses a day after today in Lagos, no amount, or no station', () => {
    expect(() => recordInputOf(uuid(70), { ...form, spentOn: '2027-01-02' }, now)).toThrow(
      /after today/,
    );
    // 23:30 on 1 Jan in Lagos is still 1 Jan.
    expect(() => recordInputOf(uuid(70), form, new Date('2027-01-01T22:30:00Z'))).not.toThrow();
    expect(() => recordInputOf(uuid(70), { ...form, amount: '0' }, now)).toThrow(/naira/);
    expect(() => recordInputOf(uuid(70), { ...form, stationId: '' }, now)).toThrow(/station/);
  });

  it('EXP1-01 ROLE-02 only those who request for the station or the company may record here', () => {
    const stations = [
      { id: IKEJA, name: 'Ikeja' },
      { id: LEKKI, name: 'Lekki' },
    ];
    expect(recordStations([{ role: 'owner', stationId: null }], stations)).toEqual(stations);
    expect(recordStations([{ role: 'station_manager', stationId: LEKKI }], stations)).toEqual([
      stations[1],
    ]);
    expect(recordStations([{ role: 'storekeeper', stationId: IKEJA }], stations)).toEqual([]);
    expect(recordStations([{ role: 'pump_attendant', stationId: IKEJA }], stations)).toEqual([]);
  });

  it('EXP1-01 the form offers bank transfer and card only, and no day after today', () => {
    const html = renderToStaticMarkup(
      <RecordExpenseForm
        stations={[{ id: IKEJA, name: 'Ikeja' }]}
        categories={[]}
        today="2027-01-01"
        onRecord={async () => true}
      />,
    );
    expect(html).toContain('Record an expense');
    expect(html).toContain('>Bank transfer<');
    expect(html).toContain('>Card<');
    expect(html).not.toContain('Shift cash');
    expect(html).toContain('max="2027-01-01"');
  });
});

describe('EXP1-01 ROLE-06 categories and the menu', () => {
  it('EXP1-01 lists categories in use first, operational before administrative', () => {
    const sorted = sortedCategories([
      { id: '1', kind: 'administrative', name: 'Bank charges', presetKey: 'bank', archived: false },
      { id: '2', kind: 'operational', name: 'Water', presetKey: null, archived: true },
      { id: '3', kind: 'operational', name: 'Cleaning', presetKey: 'cleaning', archived: false },
    ]);
    expect(sorted.map((each) => each.name)).toEqual(['Cleaning', 'Bank charges', 'Water']);
    const html = renderToStaticMarkup(
      <CategoryTable categories={sorted} onRename={nothing} onArchive={nothing} />,
    );
    expect(html).toContain('Bring back');
    expect(html).toContain('Archive');
    expect(html).toContain('(preset)');
  });

  it('ROLE-06 shows Expenses in the menu to whoever may make expenses', () => {
    const person = (permissions: Me['permissions']): Me => ({
      user: { id: 'u-1', name: 'Ada', email: null },
      activeTenantId: 't-1',
      membershipId: 'm-1',
      businesses: [],
      roles: [],
      permissions,
    });
    const items = (me: Me) =>
      menuFor(me, '/expenses').groups.flatMap((group) => group.items.map((item) => item.label));
    expect(items(person({ 'expense.request': ['s-1'] }))).toContain('Expenses');
    expect(items(person({}))).not.toContain('Expenses');
  });
});
