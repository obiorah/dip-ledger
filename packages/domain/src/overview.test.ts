import { describe, expect, it } from 'vitest';
import {
  dayTotals,
  isLateSync,
  LATE_SYNC_MS,
  litresSplit,
  meterGapMl,
  rungUp,
  type ShiftFigures,
} from './overview.js';

const shift = (figures: Partial<ShiftFigures>): ShiftFigures => ({
  status: 'closed',
  salesKobo: 0n,
  varianceKobo: null,
  cardKobo: 0n,
  transferKobo: 0n,
  fuels: [],
  ...figures,
});

describe('RPT-01 a trading day across the stations', () => {
  it('RPT-01 adds sales, litres by product and how customers paid; nets short against over for counted shifts', () => {
    // Closed: 100 L PMS at ₦950 = ₦95,000, ₦20,000 by card and ₦5,000 by transfer, ₦2,000 short.
    // Waiting: 50 L AGO at ₦1,200 = ₦60,000, all cash, ₦500 over.
    // Open, each sale recorded: 10 L PMS at ₦950 so far, by card; not counted yet.
    // Open, recorded as totals: no sales until it closes.
    const totals = dayTotals([
      shift({
        salesKobo: 95_000_00n,
        varianceKobo: -2_000_00n,
        cardKobo: 20_000_00n,
        transferKobo: 5_000_00n,
        fuels: [{ productId: 'pms', soldMilli: 100_000n, valueKobo: 95_000_00n }],
      }),
      shift({
        status: 'pending_approval',
        salesKobo: 60_000_00n,
        varianceKobo: 500_00n,
        fuels: [{ productId: 'ago', soldMilli: 50_000n, valueKobo: 60_000_00n }],
      }),
      shift({
        status: 'open',
        salesKobo: 9_500_00n,
        cardKobo: 9_500_00n,
        fuels: [{ productId: 'pms', soldMilli: 10_000n, valueKobo: 9_500_00n }],
      }),
      shift({ status: 'open', salesKobo: null }),
    ]);
    expect(totals).toEqual({
      salesKobo: 164_500_00n,
      fuels: [
        { productId: 'pms', soldMilli: 110_000n, valueKobo: 104_500_00n },
        { productId: 'ago', soldMilli: 50_000n, valueKobo: 60_000_00n },
      ],
      cashDifferenceKobo: -1_500_00n,
      countedShifts: 2,
      waitingShifts: 1,
      openShifts: 2,
      reportAtClose: 1,
      // ₦164,500 = ₦130,000 cash + ₦29,500 card + ₦5,000 transfer.
      paid: { cashKobo: 130_000_00n, cardKobo: 29_500_00n, transferKobo: 5_000_00n },
    });
  });

  it('RPT-01 a day with no shifts is all zero, not missing', () => {
    expect(dayTotals([])).toMatchObject({
      salesKobo: 0n,
      fuels: [],
      cashDifferenceKobo: 0n,
      countedShifts: 0,
    });
  });

  it('RPT-01 marks a station with no sync for more than six hours; never synced is not marked', () => {
    const now = new Date('2026-12-24T12:00:00Z');
    expect(LATE_SYNC_MS).toBe(21_600_000);
    expect(isLateSync(new Date('2026-12-24T06:00:00Z'), now)).toBe(false);
    expect(isLateSync(new Date('2026-12-24T05:59:59Z'), now)).toBe(true);
    expect(isLateSync(null, now)).toBe(false);
  });
});

describe('RPT-01 the litres card', () => {
  it('RPT-01 PMS and AGO apart, other litre fuels together by name, LPG in kg on its own and never in litres', () => {
    const split = litresSplit([
      { name: 'Petrol', presetKey: 'PMS', unit: 'litre', soldMilli: 1_200_500n },
      { name: 'Diesel', presetKey: 'AGO', unit: 'litre', soldMilli: 300_000n },
      { name: 'Kerosene', presetKey: 'DPK', unit: 'litre', soldMilli: 40_000n },
      { name: 'Premium', presetKey: null, unit: 'litre', soldMilli: 5_000n },
      { name: 'Gas', presetKey: 'LPG', unit: 'kg', soldMilli: 12_500n },
    ]);
    expect(split).toEqual({
      litresMilli: 1_545_500n,
      pmsMilli: 1_200_500n,
      agoMilli: 300_000n,
      otherFuels: [
        { name: 'Kerosene', soldMilli: 40_000n },
        { name: 'Premium', soldMilli: 5_000n },
      ],
      otherUnits: [{ name: 'Gas', unit: 'kg', soldMilli: 12_500n }],
    });
  });

  it('RPT-01 a fuel with no sales adds no line', () => {
    const split = litresSplit([
      { name: 'Kerosene', presetKey: 'DPK', unit: 'litre', soldMilli: 0n },
      { name: 'Gas', presetKey: 'LPG', unit: 'kg', soldMilli: 0n },
    ]);
    expect(split.otherFuels).toEqual([]);
    expect(split.otherUnits).toEqual([]);
  });
});

describe('RPT-01 a meter that does not follow the last one', () => {
  it('RPT-01 BR-SHF-03 gives the gap in ml, above zero above the last closing meter', () => {
    expect(meterGapMl('1040.50', '1028.00')).toBe(12_500n);
    expect(meterGapMl('1000.00', '1000.25')).toBe(-250n);
    expect(meterGapMl('1000', '1000.00')).toBe(0n);
    expect(meterGapMl('abc', '1000.00')).toBeNull();
  });
});

describe('rung up so far', () => {
  it('RPT-01 adds an open shift’s sales by nozzle and by product, and the cash it should hold so far', () => {
    const sale = (
      nozzleId: string,
      productId: string,
      litres: bigint,
      kobo: bigint,
      method: string,
    ) => ({
      nozzleId,
      productId,
      quantityMilli: litres * 1000n,
      amountKobo: kobo,
      method,
    });
    const so = rungUp([
      sale('1A', 'pms', 10n, 950000n, 'cash'),
      sale('1A', 'pms', 5n, 475000n, 'card'),
      sale('1B', 'pms', 2n, 190000n, 'transfer'),
      sale('2A', 'ago', 4n, 472000n, 'cash'),
    ]);
    expect(so).toEqual({
      salesKobo: 2087000n,
      cardKobo: 475000n,
      transferKobo: 190000n,
      cashExpectedKobo: 1422000n,
      byNozzle: [
        { nozzleId: '1A', soldMilli: 15000n, valueKobo: 1425000n },
        { nozzleId: '1B', soldMilli: 2000n, valueKobo: 190000n },
        { nozzleId: '2A', soldMilli: 4000n, valueKobo: 472000n },
      ],
      byProduct: [
        { productId: 'pms', soldMilli: 17000n, valueKobo: 1615000n },
        { productId: 'ago', soldMilli: 4000n, valueKobo: 472000n },
      ],
    });
    expect(rungUp([])).toEqual({
      salesKobo: 0n,
      cardKobo: 0n,
      transferKobo: 0n,
      cashExpectedKobo: 0n,
      byNozzle: [],
      byProduct: [],
    });
  });
});
