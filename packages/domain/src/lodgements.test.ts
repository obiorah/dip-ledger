import { describe, expect, it } from 'vitest';
import { lodgementLines, runningStart, splitLodgement } from './lodgements.js';

const day = (n: number, toLodgeKobo: bigint, lodgedKobo = 0n) => ({
  day: `2026-12-0${n}`,
  toLodgeKobo,
  lodgedKobo,
});

describe('RPT-09 a lodgement over its trading days', () => {
  it('RPT-09 fills the oldest day first, whatever the order they were ticked in', () => {
    expect(splitLodgement(250n, [day(2, 200n), day(1, 100n)])).toEqual([
      { day: '2026-12-01', amountKobo: 100n },
      { day: '2026-12-02', amountKobo: 150n },
    ]);
  });

  it('RPT-09 puts what is over on the last day, and nothing on a day that is lodged already', () => {
    expect(splitLodgement(500n, [day(1, 100n, 100n), day(2, 200n, 50n), day(3, 100n)])).toEqual([
      { day: '2026-12-01', amountKobo: 0n },
      { day: '2026-12-02', amountKobo: 150n },
      { day: '2026-12-03', amountKobo: 350n },
    ]);
  });

  it('RPT-09 shares add up to the amount, also for over-lodged and negative days', () => {
    let seed = 7;
    const next = (top: number) => (seed = (seed * 48271) % 2147483647) % top;
    for (let round = 0; round < 300; round++) {
      const days = Array.from({ length: 1 + next(6) }, (_, i) =>
        day(i + 1, BigInt(next(2000)) - 300n, BigInt(next(900))),
      );
      const amount = BigInt(1 + next(5000));
      const shares = splitLodgement(amount, days);
      expect(shares.reduce((sum, each) => sum + each.amountKobo, 0n)).toBe(amount);
      expect(shares.every((each) => each.amountKobo >= 0n)).toBe(true);
    }
  });
});

describe('RPT-09 the difference per day and the running total', () => {
  it('RPT-09 shows a short day, an over-lodged day and a day with nothing counted', () => {
    const lines = lodgementLines(
      [
        { tradingDay: '2026-12-01', toLodgeKobo: 1000n, lodgedKobo: 400n },
        { tradingDay: '2026-12-02', toLodgeKobo: 500n, lodgedKobo: 1300n },
        { tradingDay: '2026-12-03', toLodgeKobo: null, lodgedKobo: 0n },
        { tradingDay: '2026-12-04', toLodgeKobo: null, lodgedKobo: 50n },
      ],
      { startDay: '2026-12-01', broughtForwardKobo: 0n },
    );
    expect(lines.map((line) => [line.differenceKobo, line.runningKobo])).toEqual([
      [-600n, -600n],
      [800n, 200n],
      [0n, 200n],
      [50n, 250n],
    ]);
  });

  it('RPT-09 goes on from what came before, and has no total before the station’s start day', () => {
    const days = ['2026-12-01', '2026-12-02', '2026-12-03'].map((tradingDay) => ({
      tradingDay,
      toLodgeKobo: 100n,
      lodgedKobo: 90n,
    }));
    const totals = (startDay: string | null, broughtForwardKobo = 0n) =>
      lodgementLines(days, { startDay, broughtForwardKobo }).map((line) => line.runningKobo);
    expect(totals('2026-11-01', -500n)).toEqual([-510n, -520n, -530n]);
    expect(totals('2026-12-02')).toEqual([null, -10n, -20n]);
    expect(totals(null)).toEqual([null, null, null]);
  });

  it('RPT-09 starts at the first lodgement, or the later day the owner set', () => {
    expect(runningStart(null, null)).toBeNull();
    expect(runningStart('2026-12-05', null)).toBe('2026-12-05');
    expect(runningStart(null, '2026-12-01')).toBe('2026-12-01');
    expect(runningStart('2026-12-05', '2026-12-01')).toBe('2026-12-05');
    expect(runningStart('2026-12-05', '2026-12-09')).toBe('2026-12-09');
  });
});
