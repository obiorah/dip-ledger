import type { ReportState } from './reports';
import type { CountState, NozzleState, SaleState, ShiftState } from './shifts';
import { todaySoFar } from './today';

// Lagos 06:00 on 26 Dec is 05:00 UTC.
const DAY = '2026-12-26';
const TODAY = new Date('2026-12-26T07:00:00.000Z');
const YESTERDAY = new Date('2026-12-25T07:00:00.000Z');

const nozzle = (id: string, productId: string, unit = 'litre'): NozzleState => ({
  id,
  label: id,
  pumpName: 'Pump 1',
  productId,
  productName: productId.toUpperCase(),
  unit,
  meterReading: '1000.00',
  outOfService: false,
});
const NOZZLES = [nozzle('n-pms', 'pms'), nozzle('n-lpg', 'lpg', 'kg')];

const count = (varianceKobo: bigint, over: Partial<CountState> = {}): CountState => ({
  id: `count-${varianceKobo}`,
  expectedSalesKobo: 500_000n,
  pettyCashKobo: 0n,
  cardKobo: 0n,
  transferKobo: 0n,
  expectedCashKobo: 500_000n,
  declaredCashKobo: 500_000n + varianceKobo,
  varianceKobo,
  band: 'manager',
  createdBy: 'u-1',
  declaredAt: TODAY,
  decision: null,
  ...over,
});
const sale = (
  amountKobo: bigint,
  quantityMilli: bigint,
  over: Partial<SaleState> = {},
): SaleState => ({
  id: `sale-${amountKobo}-${quantityMilli}`,
  nozzleId: 'n-pms',
  productId: 'pms',
  quantityMilli,
  amountKobo,
  method: 'cash',
  reference: null,
  soldAt: TODAY,
  voided: null,
  ...over,
});
const shift = (id: string, over: Partial<ShiftState> = {}): ShiftState => ({
  id,
  status: 'open',
  attendantId: 'u-1',
  attendantName: 'Musa Bello',
  attendantRole: 'attendant',
  mode: 'per_transaction',
  openedAt: TODAY,
  nozzleIds: ['n-pms'],
  openingMeters: { 'n-pms': '1000.00' },
  counts: [],
  sales: [],
  readings: [],
  tests: [],
  resets: [],
  ...over,
});
const report = (shiftId: string, over: Partial<ReportState> = {}): ReportState => ({
  shiftId,
  attendantName: 'Musa Bello',
  attendantRole: 'attendant',
  status: 'closed',
  version: 1,
  tradingDay: DAY,
  openedAt: TODAY,
  closedAt: TODAY,
  latePriceReading: false,
  nozzles: [
    {
      nozzleId: 'n-pms',
      label: 'Pump 1 A',
      productName: 'PMS',
      unit: 'litre',
      openingMeter: '1000.00',
      closingMeter: '1010.00',
      testedMilli: 0n,
      soldMilli: 10_000n,
      valueKobo: 950_000n,
      prices: [],
    },
  ],
  counts: [count(-5_000n, { cardKobo: 100_000n })],
  ...over,
});

const sum = (over: Partial<Parameters<typeof todaySoFar>[0]> = {}) =>
  todaySoFar({ day: DAY, dayStart: '06:00', shifts: [], reports: [], nozzles: NOZZLES, ...over });

describe('NFR-03 RPT-01 today so far on the phone', () => {
  it('NFR-03 RPT-01 adds closed shifts from their reports and open ones from their sales, voids left out', () => {
    const today = sum({
      reports: [report('closed-1'), report('old', { tradingDay: '2026-12-25' })],
      shifts: [
        shift('open-1', {
          sales: [
            sale(190_000n, 2_000n),
            sale(190_000n, 2_000n, { method: 'card' }),
            sale(95_000n, 1_000n, { voided: 'wrong_amount' }),
          ],
        }),
      ],
    });
    // ₦9,500 from the report and ₦3,800 rung up; yesterday's report and the void count for nothing.
    expect(today.salesKobo).toBe(1_330_000n);
    expect(today.litresMilli).toBe(14_000n);
    expect(today.cashDifferenceKobo).toBe(-5_000n);
    expect(today.countedShifts).toBe(1);
    expect(today.openShifts).toBe(1);
    expect(today.paid.cardKobo).toBe(290_000n);
  });

  it('NFR-03 a shift whose report came down is counted once, from the report', () => {
    const closing = shift('s-1', { status: 'pending_approval', counts: [count(2_000n)] });
    const today = sum({
      reports: [report('s-1', { status: 'pending_approval' })],
      shifts: [closing],
    });
    expect(today.salesKobo).toBe(950_000n);
    expect(today.waitingShifts).toBe(1);
    expect(today.cashDifferenceKobo).toBe(-5_000n);
  });

  it('NFR-03 DEV-06 a closing made here before its report comes down counts what was counted', () => {
    const closing = shift('s-2', {
      status: 'pending_approval',
      mode: 'totals',
      counts: [count(2_000n)],
    });
    const today = sum({ shifts: [closing] });
    expect(today.salesKobo).toBe(500_000n);
    expect(today.cashDifferenceKobo).toBe(2_000n);
    expect(today.waitingShifts).toBe(1);
    expect(today.countedShifts).toBe(1);
  });

  it('NFR-03 SHF-07 an open totals shift reports at close and adds no sales', () => {
    const today = sum({ shifts: [shift('t-1', { mode: 'totals' })] });
    expect(today.salesKobo).toBe(0n);
    expect(today.reportAtClose).toBe(1);
    expect(today.openShifts).toBe(1);
  });

  it('NFR-03 BR-NUM-04 a shift open since yesterday is open now but its sales stay in its own day', () => {
    const carried = shift('c-1', { openedAt: YESTERDAY, sales: [sale(190_000n, 2_000n)] });
    const today = sum({ shifts: [carried] });
    expect(today.openShifts).toBe(1);
    expect(today.salesKobo).toBe(0n);
    expect(today.litresMilli).toBe(0n);
  });

  it('NFR-03 litres leave out a fuel sold by weight', () => {
    const today = sum({
      shifts: [
        shift('g-1', {
          nozzleIds: ['n-lpg'],
          sales: [
            sale(190_000n, 2_000n),
            sale(300_000n, 3_000n, { nozzleId: 'n-lpg', productId: 'lpg' }),
          ],
        }),
      ],
    });
    expect(today.salesKobo).toBe(490_000n);
    expect(today.litresMilli).toBe(2_000n);
  });
});
