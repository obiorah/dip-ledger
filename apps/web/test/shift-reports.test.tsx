import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CardCheckItem, ShiftDay, ShiftReport } from '@dip-ledger/contracts';
import {
  askedReport,
  reportAddress,
  cardText,
  changeText,
  replacesTotal,
  correctionInput,
  DayReport,
  PrintHeader,
  terminalKobo,
} from '../components/shift-reports';
import { CashExpenseList } from '../components/cash-expenses';

const none: CardCheckItem = {
  terminals: [],
  cardSalesKobo: '475000',
  differenceKobo: null,
  alert: false,
  basis: null,
};
const report = (more: Partial<ShiftReport> = {}): ShiftReport => ({
  shiftId: 's',
  attendantName: 'Musa Bello',
  attendantRole: 'pump_attendant',
  mode: 'per_transaction',
  status: 'closed',
  openedAt: '2026-12-19T05:00:00Z',
  closedAt: '2026-12-19T13:00:00Z',
  version: 1,
  earlier: [],
  reopened: null,
  latePriceReading: false,
  nozzles: [
    {
      nozzleId: 'n',
      label: 'Pump 1 A',
      productName: 'PMS',
      unit: 'litre',
      openingMeter: '1000.00',
      closingMeter: '1120.00',
      testedMilli: '20000',
      soldMilli: '100000',
      valueKobo: '9540000',
      prices: [
        { priceKobo: '95000', soldMilli: '60000', valueKobo: '5700000', estimated: true },
        { priceKobo: '96000', soldMilli: '40000', valueKobo: '3840000', estimated: false },
      ],
    },
  ],
  declarations: [
    {
      id: 'd',
      expectedSalesKobo: '9540000',
      cardKobo: '475000',
      transferKobo: '0',
      expectedCashKobo: '9065000',
      declaredCashKobo: '8565000',
      varianceKobo: '-500000',
      declaredAt: '2026-12-19T13:00:00Z',
      declaredByName: 'Musa Bello',
      decision: {
        decision: 'approve',
        comment: 'Till robbed',
        decidedAt: '2026-12-19T14:00:00Z',
        decidedByName: 'Tunde Ajayi',
      },
    },
  ],
  card: none,
  priceCorrected: [],
  ...more,
});
const html = (more: Partial<ShiftDay> = {}) =>
  renderToStaticMarkup(
    <DayReport
      day={{
        openShifts: 0,
        card: none,
        mayEnter: true,
        mayReopen: false,
        mayCorrect: false,
        shifts: [report()],
        ...more,
      }}
      onEnter={async () => true}
      corrections={{ onReopen: async () => true, onCorrect: async () => true }}
    />,
  );

describe('shift reports', () => {
  it('NFR-16 SHF-15 each printed page is headed by the tenant and station, with Dip Ledger only as "Powered by"', () => {
    const page = renderToStaticMarkup(
      <DayReport
        day={{
          openShifts: 0,
          card: none,
          mayEnter: false,
          mayReopen: false,
          mayCorrect: false,
          shifts: [report(), report({ shiftId: 't' })],
        }}
        onEnter={async () => true}
        corrections={{ onReopen: async () => true, onCorrect: async () => true }}
        printHeader={
          <PrintHeader
            businessName="Adaeze Energy Ltd"
            stationName="Ikeja Station"
            tradingDay="2026-12-19"
            logoUrl="https://files.example/logo.png"
          />
        }
      />,
    );
    // Once for the day, and once at the top of each shift's own page.
    expect(page.match(/class="print-header"/g)).toHaveLength(3);
    // SHF-15: the day's card comes first, and each shift after it starts a page (globals.css, .report-day ~ .report).
    expect(page.indexOf('report-day')).toBeLessThan(page.indexOf('class="report"'));
    expect(page.match(/<div class="report" id="shift-/g)).toHaveLength(2);
    expect(page).toContain('<div class="print-business">Adaeze Energy Ltd</div>');
    expect(page).toContain('Ikeja Station · Trading day 2026-12-19');
    // NFR-25: the business's logo heads every printed page.
    expect(
      page.match(/<img class="print-logo" src="https:\/\/files.example\/logo.png"/g),
    ).toHaveLength(3);
    expect(page).toContain('Powered by Dip Ledger');
    expect(page).toContain('/brand/dipledger-gauge-mono.svg');
    expect(page).not.toContain('dipledger-logo.svg');
  });

  it('SHF-03 lists each price-corrected sale with both prices and its value at the price in force (ADR 0007)', () => {
    const page = html({
      shifts: [
        report({
          priceCorrected: [
            {
              saleId: 'p',
              label: 'Pump 1 A',
              soldAt: '2026-12-19T07:20:00Z',
              quantityMilli: '10000',
              chargedPriceKobo: '95000',
              chargedKobo: '950000',
              priceInForceKobo: '96000',
              valueKobo: '960000',
            },
          ],
        }),
      ],
    });
    expect(page).toContain('Price corrected (1)');
    expect(page).toContain('₦950.00');
    expect(page).toContain('₦960.00');
    expect(page).toContain('₦9,500.00');
    expect(page).toContain('₦9,600.00');
    expect(html()).not.toContain('Price corrected');
  });

  it('SHF-15 writes meters and litres the README way; a reading with more decimals keeps them', () => {
    const page = html();
    expect(page).not.toMatch(/\d l\b/);
    expect(page).not.toContain('1000.00');
    const nozzle = report().nozzles[0]!;
    const finer = html({
      shifts: [
        report({ nozzles: [{ ...nozzle, openingMeter: '1412.55', closingMeter: '1532.55' }] }),
      ],
    });
    expect(finer).toContain('1,412.55');
    expect(finer).toContain('1,532.55');
  });

  it('SHF-15 shows meters, pump tests, litres, prices, payments, cash, variance and approvals', () => {
    const page = html();
    for (const text of [
      'Pump 1 A',
      // README section 11: meters as "1,000.0" and litres as "100.0 L", on screen and on paper.
      '<td class="r num">1,000.0</td>',
      '<td class="r num">1,120.0</td>',
      '20.0 L',
      '100.0 L',
      '60.0 L at ₦950.00 (estimate)',
      '40.0 L at ₦960.00',
      '₦95,400.00',
      '₦4,750.00',
      '₦90,650.00',
      '₦85,650.00',
      'Short by ₦5,000.00',
      'Approved by Tunde Ajayi',
      'Till robbed',
    ])
      expect(page).toContain(text);
  });

  it('SHF-15 offers See sales once on each shift, and the button never prints', () => {
    const page = html({ shifts: [report(), report({ shiftId: 'shift-2' })] });
    expect(page.match(/>See sales</g)).toHaveLength(2);
    expect(page.match(/class="btn alt no-print"[^>]*>See sales</g)).toHaveLength(2);
  });

  it('BR-SHF-13 records a closed shift’s shortage as uncharged, and no other', () => {
    expect(html()).toContain('Attendant shortage, uncharged');
    expect(html({ shifts: [report({ status: 'pending_approval' })] })).not.toContain('uncharged');
  });

  it('EXP1-03 BR-SHF-13 records no uncharged shortage once an expense approved after the count clears it', () => {
    const [declaration] = report().declarations;
    const after = {
      expectedCashKobo: '8565000',
      varianceKobo: '0',
      band: 'automatic',
      at: '2026-12-19T15:00:00Z',
    };
    const cleared = report({
      declarations: [{ ...declaration!, decision: null, afterExpenses: after }],
    });
    const page = html({ shifts: [cleared] });
    expect(page).toContain('Short by ₦5,000.00');
    expect(page).toContain('Difference after expenses');
    expect(page).toContain('Short by ₦5,000.00 at the close, no difference after expenses.');
    expect(page).not.toContain('uncharged');
    expect(page).not.toContain('Within the limit');
    expect(page).toContain(
      'No approval needed. An expense decided after the count changed the difference.',
    );
    const stillShort = report({
      declarations: [{ ...declaration!, afterExpenses: { ...after, varianceKobo: '-100000' } }],
    });
    expect(html({ shifts: [stillShort] })).toContain('Attendant shortage, uncharged');
  });

  it('SHF-13 BR-SHF-09 shows the card difference apart from the cash, and flags a large one', () => {
    expect(cardText(none)).toBe('No terminal total entered');
    const off = {
      ...none,
      terminals: [{ label: 'POS 1', totalKobo: '415000' }],
      differenceKobo: '-60000',
      alert: true,
    };
    expect(cardText(off)).toBe('Terminals ₦600.00 below the card sales');
    const page = html({ card: off });
    expect(page).toContain('POS 1');
    expect(page).toContain('<strong class="error-text">');
    expect(html()).not.toContain('<strong class="error-text">');
  });

  it('SHF-13 a corrected total shows what was before, who, when and why, and replacing one asks why (PRD-GAPS 10)', () => {
    const change = {
      beforeKobo: '900000',
      totalKobo: '950000',
      at: '2026-12-23T17:05:00.000Z',
      byName: 'Grace Obi',
      reason: 'One slip was missed.',
      late: true,
    };
    const card = {
      ...none,
      terminals: [{ label: 'POS 1', totalKobo: '950000', changes: [change] }],
      differenceKobo: '0',
    };
    const page = html({ card });
    expect(page).toContain('by Grace Obi: ₦9,000.00 before, ₦9,500.00 after.');
    expect(page).toContain('Reason: One slip was missed. It arrived after the trading day ended.');
    expect(changeText({ ...change, reason: null, byName: null, late: false })).toMatch(
      /^Corrected on [^:]+:\d\d[^:]*: .* No reason was given\.$/,
    );
    expect(replacesTotal(card, ' pos 1 ', '9,500')).toBe(false);
    expect(replacesTotal(card, 'pos 1', '9,600')).toBe(true);
    expect(replacesTotal(card, 'POS 2', '9,600')).toBe(false);
    expect(html({ card, mayReplace: false })).toContain('only an owner can correct a total');
  });

  it('BR-SHF-09 says which terminal totals each card difference used (ADR 0007)', () => {
    expect(cardText({ ...none, basis: 'day' })).toBe('Checked in the day’s terminal totals');
    const day = {
      ...none,
      terminals: [{ label: 'POS 1', totalKobo: '475000' }],
      differenceKobo: '0',
      basis: 'day' as const,
    };
    expect(html({ card: day })).toContain('From the day’s terminal totals');
    expect(html()).not.toContain('terminal totals</div>');
  });

  it('SHF-13 offers the form only to who may enter totals, and takes naira', () => {
    expect(html().match(/<form/g)).toHaveLength(2);
    expect(html({ mayEnter: false })).not.toContain('<form');
    expect(terminalKobo('4,150.50')).toBe('415050');
    expect(() => terminalKobo('a lot')).toThrow('in naira');
  });

  it('SHF-13 NFR-22 the terminal form takes an optional photo of the slip, and each report offers its photos', () => {
    const page = html();
    expect(page.match(/type="file" accept="image\/\*"/g)).toHaveLength(2);
    expect(page).toContain('Photo of the slip (optional)');
    expect(html({ mayEnter: false })).not.toContain('type="file"');
    expect(page.match(/class="btn alt no-print"[^>]*>See photos</g)).toHaveLength(1);
    const withSlip = {
      ...none,
      terminals: [{ id: 't', label: 'POS 1', totalKobo: '475000' }],
    };
    expect(html({ card: withSlip }).match(/>See photos</g)).toHaveLength(2);
  });

  it('SHF-17 offers reopening a closed shift, and correcting a reopened one, to an owner only', () => {
    const reopened = {
      reason: 'Meter misread',
      at: '2026-12-20T08:00:00Z',
      byName: 'Adaeze Nwosu',
    };
    const being = report({ status: 'reopened', reopened });
    expect(html()).not.toContain('Reopen to correct');
    expect(html({ shifts: [being] })).not.toContain('Save the correction');
    expect(html({ mayReopen: true })).toContain('Reopen to correct');
    const page = html({ mayReopen: true, shifts: [being] });
    expect(page).not.toContain('Reopen to correct');
    expect(page).toContain('Save the correction');
    expect(page).toContain('value="1120.00"');
    expect(page).toContain('value="85,650.00"');
    expect(page).toContain('Meter misread');
    expect(page).not.toContain('uncharged');
    const waiting = html({ mayReopen: true, shifts: [report({ status: 'pending_approval' })] });
    expect(waiting).not.toContain('Reopen to correct');
  });

  it('BR-SHF-12 a manager sees the correction form of a reopened shift but no reopen button (ADR 0007)', () => {
    const reopened = {
      reason: 'Meter misread',
      at: '2026-12-20T08:00:00Z',
      byName: 'Adaeze Nwosu',
    };
    expect(html({ mayCorrect: true })).not.toContain('Reopen to correct');
    const page = html({ mayCorrect: true, shifts: [report({ status: 'reopened', reopened })] });
    expect(page).not.toContain('Reopen to correct');
    expect(page).toContain('Save the correction');
  });

  it('SHF-17 shows the version that counts first, and the earlier ones with who reopened them and why', () => {
    const { version, latePriceReading, nozzles, declarations } = report();
    const page = html({
      shifts: [
        report({
          version: 2,
          earlier: [
            {
              version,
              latePriceReading,
              nozzles,
              declarations,
              reopened: {
                reason: 'Meter misread',
                at: '2026-12-20T08:00:00Z',
                byName: 'Adaeze Nwosu',
              },
            },
          ],
        }),
      ],
    });
    expect(page).toContain('this is version 2');
    expect(page.indexOf('Earlier versions')).toBeGreaterThan(page.indexOf('Counts and approvals'));
    expect(page).toContain('Version 1');
    expect(page).toContain('Reopened by Adaeze Nwosu');
    expect(page.match(/uncharged/g)).toHaveLength(1);
  });

  it('SHF-17 takes a correction in naira', () => {
    const typed = { nozzles: [], card: '4,750', transfer: '0', cash: '90,650.50' };
    expect(correctionInput(typed)).toEqual({
      nozzles: [],
      cardKobo: '475000',
      transferKobo: '0',
      declaredCashKobo: '9065050',
    });
    expect(() => correctionInput({ ...typed, cash: 'a lot' })).toThrow('the cash in naira');
  });

  it('POS-12 SHF-15 gives the shop sales in cash, by card and by transfer on their own lines', () => {
    // ₦1,075 of shop cash expected on top of the fuel's ₦90,650; ₦2,000 of shop sales by card.
    const [declaration] = report().declarations;
    const shop = report({
      declarations: [{ ...declaration!, expectedCashKobo: '9172500', declaredCashKobo: '8672500' }],
      shop: { cashKobo: '107500', cardKobo: '200000', transferKobo: '0' },
    });
    const page = html({ shifts: [shop] });
    expect(page).toMatch(/Plus shop sales in cash.*₦1,075\.00/);
    expect(page).toMatch(/Shop sales by card.*₦2,000\.00/);
    expect(page).not.toContain('Shop sales by transfer');
    expect(html()).not.toContain('Shop sales');
  });

  it('POS-12 SHF-17 the correction form says its card and transfer are the fuel’s, with the shop’s beside them', () => {
    const reopened = {
      reason: 'Meter misread',
      at: '2026-12-20T08:00:00Z',
      byName: 'Adaeze Nwosu',
    };
    const page = html({
      mayCorrect: true,
      shifts: [
        report({
          status: 'reopened',
          reopened,
          shop: { cashKobo: '0', cardKobo: '200000', transferKobo: '0' },
        }),
      ],
    });
    expect(page).toContain('Card, fuel only (₦)');
    expect(page).toContain('Transfer, fuel only (₦)');
    expect(page).toMatch(
      /Card and transfer here are the fuel sales only\..*shop sales by card ₦2,000\.00/,
    );
  });

  it('SHF-15 says when shifts of the day are still open', () => {
    expect(html({ openShifts: 2, shifts: [] })).toContain('2 shifts of this day are still open');
  });

  it('SHF-13 RPT-01 opens at the station and day a link asks for, and the address follows what is picked (W040)', () => {
    const ids = ['ikeja', 'lekki'];
    expect(askedReport('?station=lekki&day=2026-12-19', ids, '2026-12-25')).toEqual({
      stationId: 'lekki',
      tradingDay: '2026-12-19',
    });
    // A station the caller cannot see, or a day that is not a day, falls back to the first station and today.
    expect(askedReport('?station=apapa&day=19-12', ids, '2026-12-25')).toEqual({
      stationId: 'ikeja',
      tradingDay: '2026-12-25',
    });
    expect(askedReport('', [], '2026-12-25')).toEqual({ stationId: '', tradingDay: '2026-12-25' });
    expect(
      reportAddress(
        'http://localhost:3000/shift-reports?station=ikeja&day=2026-12-19#shift-s1',
        'lekki',
        '2026-12-20',
      ),
    ).toBe('http://localhost:3000/shift-reports?station=lekki&day=2026-12-20#shift-s1');
  });
});

describe('cash expenses of a shift or till (CTO, 1 Jan 2027)', () => {
  const item = {
    id: 'e-1',
    categoryName: 'Generator diesel',
    amountKobo: '2000000',
    payee: 'Tunde Fuels',
    status: 'approved' as const,
    madeAt: '2027-01-01T09:00:00Z',
    madeByName: 'Kemi Adebayo',
  };
  const list = (more: object = {}, items: object[] = [item]) =>
    renderToStaticMarkup(
      <CashExpenseList
        expenses={{
          approvedKobo: '8000000',
          pendingKobo: '0',
          rejectedKobo: '0',
          items: items as never,
          ...more,
        }}
      />,
    );

  it('EXP1-03 marks an expense that arrived after the count, with the time it arrived', () => {
    const page = list({}, [{ ...item, arrivedAfterCountAt: '2027-01-01T11:30:00Z' }]);
    expect(page).toContain('Arrived after the count');
    expect(page).toContain('12:30');
    expect(list()).not.toContain('Arrived after the count');
  });

  it('EXP1-02 shows small expenses approved automatically together when they pass the limit', () => {
    const page = list({ automaticTogether: { count: 4, totalKobo: '8000000' } });
    expect(page).toContain('4 expenses approved automatically, ₦80,000.00 together.');
    expect(list({ automaticTogether: null })).not.toContain('together');
  });

  it('EXP1-04 shows a rejected cash expense as unapproved cash out, with its amount', () => {
    const page = list({ rejectedKobo: '2500000' }, [
      { ...item, amountKobo: '2500000', status: 'rejected' },
    ]);
    expect(page).toContain('rejected, unapproved cash out');
    expect(page).toContain('Unapproved cash out: ₦25,000.00 was paid out and rejected.');
    expect(list()).not.toMatch(/unapproved cash out/i);
  });

  it('EXP1-03 labels a sole owner’s reversal of their own expense', () => {
    const page = list({}, [{ ...item, status: 'reversed', ownerSelfReversed: true }]);
    expect(page).toContain('Owner self-reversed');
  });
});
