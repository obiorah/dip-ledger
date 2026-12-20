import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CardCheckItem, ShiftDay, ShiftReport } from '@dip-ledger/contracts';
import { cardText, DayReport, terminalKobo } from '../components/shift-reports';

const none: CardCheckItem = {
  terminals: [],
  cardSalesKobo: '475000',
  differenceKobo: null,
  alert: false,
};
const report = (more: Partial<ShiftReport> = {}): ShiftReport => ({
  shiftId: 's',
  attendantName: 'Musa Bello',
  mode: 'per_transaction',
  status: 'closed',
  openedAt: '2026-12-19T05:00:00Z',
  closedAt: '2026-12-19T13:00:00Z',
  latePriceReading: false,
  nozzles: [
    {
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
  ...more,
});
const html = (more: Partial<ShiftDay> = {}) =>
  renderToStaticMarkup(
    <DayReport
      day={{ openShifts: 0, card: none, mayEnter: true, shifts: [report()], ...more }}
      onEnter={async () => true}
    />,
  );

describe('shift reports', () => {
  it('SHF-15 shows meters, pump tests, litres, prices, payments, cash, variance and approvals', () => {
    const page = html();
    for (const text of [
      'Pump 1 A',
      '1000.00',
      '1120.00',
      '20 l',
      '100 l',
      '60 l at ₦950.00 (estimate)',
      '40 l at ₦960.00',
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

  it('BR-SHF-13 records a closed shift’s shortage as uncharged, and no other', () => {
    expect(html()).toContain('Attendant shortage, uncharged');
    expect(html({ shifts: [report({ status: 'pending_approval' })] })).not.toContain('uncharged');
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
    expect(page).toContain('class="error"');
    expect(html()).not.toContain('class="error"');
  });

  it('SHF-13 offers the form only to who may enter totals, and takes naira', () => {
    expect(html().match(/<form/g)).toHaveLength(2);
    expect(html({ mayEnter: false })).not.toContain('<form');
    expect(terminalKobo('4,150.50')).toBe('415050');
    expect(() => terminalKobo('a lot')).toThrow('in naira');
  });

  it('SHF-15 says when shifts of the day are still open', () => {
    expect(html({ openShifts: 2, shifts: [] })).toContain('2 shifts of this day are still open');
  });
});
