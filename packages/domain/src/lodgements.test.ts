import { describe, expect, it } from 'vitest';
import { lodgementLines, splitLodgement } from './lodgements.js';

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
    const lines = lodgementLines([
      { toLodgeKobo: 1000n, lodgedKobo: 400n },
      { toLodgeKobo: 500n, lodgedKobo: 1300n },
      { toLodgeKobo: null, lodgedKobo: 0n },
      { toLodgeKobo: null, lodgedKobo: 50n },
    ]);
    expect(lines.map((line) => [line.differenceKobo, line.runningKobo])).toEqual([
      [-600n, -600n],
      [800n, 200n],
      [0n, 200n],
      [50n, 250n],
    ]);
  });
});
