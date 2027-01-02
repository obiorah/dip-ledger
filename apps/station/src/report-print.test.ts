import { reportLayout, printableReport } from './report-print';
import { RECEIPT_COLUMNS } from '@dip-ledger/domain';
import type { CardReport, ReportState } from './sync/reports';
import type { CountState } from './sync/shifts';
import { ESCPOS } from './till/escpos';

const count = (more: Partial<CountState> = {}): CountState => ({
  id: 'c1',
  expectedSalesKobo: 9_500_000n,
  cardKobo: 2_000_000n,
  transferKobo: 0n,
  expectedCashKobo: 7_500_000n,
  declaredCashKobo: 7_000_000n,
  varianceKobo: -500_000n,
  band: 'manager',
  pettyCashKobo: 0n,
  afterExpenses: null,
  createdBy: 'u1',
  declaredAt: new Date('2026-12-19T09:00:00Z'),
  decision: { approved: true, comment: 'Counted twice', byName: 'Tunde Ajayi' },
  ...more,
});
const report: ReportState = {
  shiftId: 's1',
  attendantName: 'Musa Bello',
  attendantRole: 'pump_attendant',
  status: 'closed',
  version: 2,
  tradingDay: '2026-12-19',
  openedAt: new Date('2026-12-19T06:00:00Z'),
  closedAt: new Date('2026-12-19T09:00:00Z'),
  latePriceReading: true,
  nozzles: [
    {
      nozzleId: 'n1',
      label: 'Pump 1 A',
      productName: 'Premium Motor Spirit',
      unit: 'litre',
      openingMeter: '1000.00',
      closingMeter: '1120.00',
      testedMilli: 20_000n,
      soldMilli: 100_000n,
      valueKobo: 9_500_000n,
      prices: [
        { priceKobo: 94_000n, soldMilli: 50_000n, valueKobo: 4_700_000n, estimated: true },
        { priceKobo: 96_000n, soldMilli: 50_000n, valueKobo: 4_800_000n, estimated: false },
      ],
    },
  ],
  counts: [count()],
};
const card: CardReport = {
  terminals: [
    {
      shiftId: 's1',
      tradingDay: '2026-12-19',
      label: 'POS 1',
      totalKobo: 1_990_000n,
      enteredAt: new Date('2026-12-19T09:00:00Z'),
    },
  ],
  cardSalesKobo: 2_000_000n,
  differenceKobo: -10_000n,
  alert: false,
  basis: 'shift',
};
const station = { businessName: 'Ade Petroleum', stationName: 'Ikeja' };

describe('SHF-15 the printed shift report', () => {
  it.each([58, 80] as const)(
    'SHF-15 on %i mm every line fits, in signs a thermal printer has',
    (paper) => {
      const columns = RECEIPT_COLUMNS[paper];
      const lines = reportLayout(report, card, station, columns);
      for (const { text, large } of lines) {
        expect(text.length).toBeLessThanOrEqual(large ? columns / 2 : columns);
        expect(text).toMatch(/^[\x20-\x7e]*$/);
      }
      const all = lines
        .map(({ text }) => text.trim())
        .join(' ')
        .replace(/\s+/g, ' ');
      for (const words of [
        'Ade Petroleum',
        'Shift report',
        'Trading day 2026-12-19',
        'Musa Bello, Pump attendant',
        'This is version 2.',
        'Pump 1 A, Premium Motor Spirit',
        '1,000.0 to 1,120.0',
        '50.0 L at NGN 940.00 (estimate)',
        '50.0 L at NGN 960.00',
        '100.0 L NGN 95,000.00',
        'Pump tests, not sold 20.0 L',
        'Card NGN 20,000.00',
        'Expected cash NGN 75,000.00',
        'Declared cash NGN 70,000.00',
        'Short by NGN 5,000.00.',
        'POS 1 NGN 19,900.00',
        'The terminals took NGN 100.00 less than the card sales.',
        'Approved by Tunde Ajayi: Counted twice',
        'Powered by Dip Ledger',
      ])
        expect(all).toContain(words);
    },
  );

  it('SHF-15 BR-SHF-09 a shift without a terminal total says so, never NGN 0.00', () => {
    const none = {
      ...card,
      terminals: [],
      differenceKobo: null,
      basis: null,
    } as unknown as CardReport;
    const all = reportLayout(report, none, station, 48)
      .map(({ text }) => text)
      .join(' ');
    expect(all).toContain('No terminal total entered.');
    expect(all).not.toMatch(/NGN 0\.00 *Card/);
  });

  it('SHF-15 the bytes start the printer, carry its logo and cut the paper', () => {
    const bytes = printableReport(report, card, station, {
      address: 'a',
      name: 'p',
      paper: 58,
      logo: 'AQID',
    });
    const text = String.fromCharCode(...bytes);
    expect([...bytes.slice(0, 2)]).toEqual([...ESCPOS.init]);
    expect(text).toContain('\x01\x02\x03');
    expect([...bytes.slice(-4)]).toEqual([...ESCPOS.cut]);
  });
});
