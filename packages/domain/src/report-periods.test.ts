import { describe, expect, it } from 'vitest';
import type { DayShift } from './daily-figures.js';
import { attendantPeriod, tankPeriod } from './report-periods.js';

describe('RPT-04 a tank over a period', () => {
  it('RPT-04 BR-WET-03 adds gains and losses apart and net, over the days with both dips', () => {
    expect(
      tankPeriod([
        { varianceMilli: -100_000n, dispensedMilli: 20_000_000n, status: 'loss' },
        { varianceMilli: 40_000n, dispensedMilli: 10_000_000n, status: 'within' },
        { varianceMilli: null, dispensedMilli: 9_000_000n, status: null },
      ]),
    ).toEqual({
      daysCounted: 2,
      daysBeyondLimit: 1,
      dispensedMilli: 30_000_000n,
      gainMilli: 40_000n,
      lossMilli: -100_000n,
      netMilli: -60_000n,
      netBp: -20n,
    });
  });

  it('RPT-04 has no net without both dips, and no share when nothing was sold', () => {
    expect(tankPeriod([{ varianceMilli: null, dispensedMilli: 5n, status: null }])).toMatchObject({
      daysCounted: 0,
      netMilli: null,
      netBp: null,
    });
    expect(tankPeriod([{ varianceMilli: -7n, dispensedMilli: 0n, status: 'loss' }])).toMatchObject({
      netMilli: -7n,
      netBp: null,
    });
  });
});

describe('RPT-06 attendants over a period', () => {
  const shift = (
    attendantId: string,
    varianceKobo: bigint | null,
    more: Partial<DayShift> = {},
  ): DayShift & { attendantId: string } => ({
    attendantId,
    status: varianceKobo === null ? 'open' : 'closed',
    mode: 'totals',
    nozzles: [
      {
        nozzleId: 'n1',
        productId: 'pms',
        soldMilli: 10_000n,
        valueKobo: 950_000n,
        testedMilli: 0n,
        recorded: [],
      },
    ],
    count:
      varianceKobo === null
        ? null
        : { declaredCashKobo: 0n, varianceKobo, cardKobo: 0n, transferKobo: 0n },
    shopCardKobo: 0n,
    terminals: [],
    cashExpensesKobo: 0n,
    ...more,
  });

  it('RPT-06 counts shifts, litres and value, and short and over apart as well as net', () => {
    const [ada, bola] = attendantPeriod([
      shift('ada', -150_000n),
      shift('bola', 0n),
      shift('ada', 20_000n),
      shift('ada', 0n),
    ]);
    expect(ada).toEqual({
      attendantId: 'ada',
      shifts: 3,
      countedShifts: 3,
      reportAtClose: 0,
      fuels: [{ productId: 'pms', soldMilli: 30_000n, valueKobo: 2_850_000n }],
      salesKobo: 2_850_000n,
      shortKobo: -150_000n,
      overKobo: 20_000n,
      netKobo: -130_000n,
      shortages: 1,
    });
    expect(bola).toMatchObject({ shifts: 1, shortages: 0, netKobo: 0n });
  });

  it('RPT-06 an open shift counts as a shift and has no difference yet', () => {
    expect(attendantPeriod([shift('ada', null)])[0]).toMatchObject({
      shifts: 1,
      countedShifts: 0,
      reportAtClose: 1,
      salesKobo: 0n,
      shortages: 0,
    });
  });
});
