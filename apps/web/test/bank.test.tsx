import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BankAccount, Lodgement, LodgementDay } from '@dip-ledger/contracts';
import {
  LodgementDaysTable,
  LodgementStarts,
  LodgementTable,
  RecordLodgementForm,
} from '../components/bank-lodgements';
import { daysToLodge, lodgementInputOf, stillToLodge, type LodgementForm } from '../lib/banking';
import { bankingApi } from '../lib/banking-api';
import { barredPage, menuFor } from '../lib/session';
import type { Me } from '../lib/api';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const IKEJA = uuid(1);
const LEKKI = uuid(2);
const stations = new Map([
  [IKEJA, 'Ikeja'],
  [LEKKI, 'Lekki'],
]);

const day = (tradingDay: string, more: Partial<LodgementDay> = {}): LodgementDay => ({
  stationId: IKEJA,
  tradingDay,
  toLodgeKobo: '5000000',
  lodgedKobo: '0',
  differenceKobo: '-5000000',
  runningKobo: '-5000000',
  final: true,
  ...more,
});

const lodgement = (more: Partial<Lodgement> = {}): Lodgement => ({
  id: uuid(50),
  stationId: IKEJA,
  stationName: 'Ikeja',
  accountText: 'Zenith, Main (4321)',
  amountKobo: '5000000',
  reference: 'T-881',
  lodgedOn: '2026-12-29',
  note: null,
  days: [{ tradingDay: '2026-12-28', amountKobo: '5000000' }],
  recordedBy: 'Ada',
  recordedAt: '2026-12-29T14:00:00Z',
  reversal: null,
  hasSlip: false,
  ...more,
});

const account: BankAccount = {
  id: uuid(70),
  bankName: 'Zenith',
  name: 'Main',
  lastDigits: '4321',
  archived: false,
};

describe('RPT-09 the Bank page', () => {
  it('RPT-09 shows short, over-lodged and not final days, and a day with nothing counted', () => {
    const html = renderToStaticMarkup(
      <LodgementDaysTable
        stations={stations}
        starts={[]}
        days={[
          day('2026-12-27'),
          day('2026-12-28', { lodgedKobo: '5050000', differenceKobo: '50000', final: false }),
          day('2026-12-29', { toLodgeKobo: null, lodgedKobo: '700', differenceKobo: '700' }),
          day('2026-12-30', { toLodgeKobo: null, differenceKobo: '0' }),
        ]}
      />,
    );
    expect(html).toContain('Short ₦50,000.00');
    expect(html).toContain('Over ₦500.00');
    expect(html).toContain('Not final');
    expect(html).toContain('Nothing counted');
    expect(html).toContain('Nothing lodged');
    expect(html).not.toContain('₦0.00');
    expect(html).not.toContain('30 December');
    expect(html).not.toContain('Ikeja');
  });

  it('RPT-09 names the station once there are several', () => {
    const html = renderToStaticMarkup(
      <LodgementDaysTable
        stations={stations}
        starts={[]}
        days={[day('2026-12-27'), day('2026-12-27', { stationId: LEKKI })]}
      />,
    );
    expect(html).toContain('Ikeja');
    expect(html).toContain('Lekki');
  });

  it('RPT-09 a station’s first line is what was brought forward, and only the owner moves the start', () => {
    const start = {
      stationId: IKEJA,
      startDay: '2026-11-03',
      setDay: null,
      broughtForwardKobo: '-250000',
    };
    const html = renderToStaticMarkup(
      <LodgementDaysTable
        stations={stations}
        starts={[start]}
        days={[day('2026-12-27'), day('2026-12-28', { runningKobo: null })]}
      />,
    );
    expect(html.indexOf('Brought forward')).toBeLessThan(html.indexOf('27 December'));
    expect(html).toContain('Short ₦2,500.00');
    expect(html).toContain('Before the start');
    const starts = (onSet?: () => void) =>
      renderToStaticMarkup(
        <LodgementStarts starts={[start]} stations={stations} today="2026-12-30" onSet={onSet} />,
      );
    expect(starts()).toContain('3 November');
    expect(starts()).not.toContain('<form');
    expect(starts(() => undefined)).toContain('Start day of Ikeja');
  });

  it('RPT-09 a manager sees the lodgements without Reverse or Add photo', () => {
    const shown = [
      lodgement(),
      lodgement({
        id: uuid(51),
        reversal: { reason: 'Wrong day', by: 'Ada', at: '2026-12-29T15:00:00Z' },
      }),
    ];
    const looks = renderToStaticMarkup(<LodgementTable lodgements={shown} />);
    expect(looks).toContain('T-881');
    expect(looks).toContain('Wrong day');
    expect(looks).not.toContain('Add photo');
    expect(looks).not.toContain('>Reverse<');
    const nothing = () => undefined;
    const records = renderToStaticMarkup(
      <LodgementTable lodgements={shown} onReverse={nothing} onSlip={nothing} />,
    );
    // Only the one that still stands can be reversed or get a photo: once in the table, once in the phone's list.
    expect(records.split('>Reverse<')).toHaveLength(3);
    expect(records.split('Add photo')).toHaveLength(3);
  });

  it('RPT-09 the form offers the days with cash to lodge, and asks for an account first', () => {
    const form = (accounts: BankAccount[]) =>
      renderToStaticMarkup(
        <RecordLodgementForm
          stations={[{ id: IKEJA, name: 'Ikeja' }]}
          accounts={accounts}
          days={[day('2026-12-27'), day('2026-12-28', { differenceKobo: '0' })]}
          today="2026-12-29"
          onRecord={async () => true}
        />,
      );
    expect(form([account])).toContain('₦50,000.00 to lodge');
    expect(form([account])).not.toContain('nothing left to lodge');
    expect(form([{ ...account, archived: true }])).toContain('Add a bank account first');
  });

  it('RPT-09 checks the form and sends kobo', () => {
    const good: LodgementForm = {
      bankAccountId: account.id,
      amount: '50,000.50',
      reference: ' T-9 ',
      lodgedOn: '2026-12-29',
      note: '',
      days: ['2026-12-28', '2026-12-27'],
    };
    expect(lodgementInputOf(uuid(9), IKEJA, good)).toEqual({
      id: uuid(9),
      stationId: IKEJA,
      bankAccountId: account.id,
      amountKobo: '5000050',
      reference: 'T-9',
      lodgedOn: '2026-12-29',
      tradingDays: ['2026-12-27', '2026-12-28'],
      note: null,
    });
    const problem = (more: Partial<LodgementForm>) => () =>
      lodgementInputOf(uuid(9), IKEJA, { ...good, ...more });
    expect(problem({ days: [] })).toThrow('Tick the trading days');
    expect(problem({ amount: '0' })).toThrow('more than nothing');
    expect(problem({ reference: ' ' })).toThrow('teller number');
    expect(problem({ days: ['2026-12-30'] })).toThrow('after the day it was lodged');
  });

  it('RPT-09 adds up what the ticked days still have to lodge', () => {
    const days = [
      day('2026-12-27'),
      day('2026-12-28', { differenceKobo: '100' }),
      day('2026-12-29', { stationId: LEKKI }),
    ];
    expect(daysToLodge(days, IKEJA).map((each) => each.tradingDay)).toEqual(['2026-12-27']);
    expect(stillToLodge(days.slice(0, 2), ['2026-12-27', '2026-12-28'])).toBe(5000000n);
  });

  it('RPT-09 a storekeeper has no Bank in the menu, a manager and an accountant do', () => {
    const me = (role: 'storekeeper' | 'station_manager' | 'accountant'): Me =>
      ({
        permissions: { 'reports.station.view': [IKEJA] },
        roles: [{ role, stationId: IKEJA }],
      }) as unknown as Me;
    const hasBank = (who: Me) =>
      menuFor(who, '/')
        .groups.flatMap((group) => group.items)
        .some((item) => item.href === '/bank');
    expect(hasBank(me('storekeeper'))).toBe(false);
    expect(barredPage(me('storekeeper'), '/bank')?.label).toBe('Bank');
    expect(hasBank(me('station_manager'))).toBe(true);
    expect(hasBank(me('accountant'))).toBe(true);
  });

  it('RPT-09 asks the API for the period and the station', async () => {
    const asked: string[] = [];
    const bank = bankingApi(async (method, path) => {
      asked.push(`${method} ${path}`);
      return undefined as never;
    });
    await bank.lodgements({ from: '2026-12-01', to: '2026-12-14', stationId: IKEJA });
    await bank.reverseLodgement(uuid(50), 'Wrong');
    expect(asked).toEqual([
      `GET /bank/lodgements?from=2026-12-01&to=2026-12-14&stationId=${IKEJA}`,
      `POST /bank/lodgements/${uuid(50)}/reversal`,
    ]);
  });
});
