import { describe, expect, it } from 'vitest';
import { CLOCK_WARNING_MS, clockOffsetExceeds, clockOffsetMs, correctedTime } from './clock.js';

const at = (iso: string) => Date.parse(iso);

describe('device clock (DEV-04)', () => {
  it('DEV-04 works out the offset from the round trip midpoint', () => {
    // The device asked at 10:00:00.000 by its clock and had the answer 400 ms later; the server said
    // 10:07:00.200. Halfway is 10:00:00.200, so the device is exactly 7 minutes behind.
    expect(
      clockOffsetMs(
        at('2026-12-18T10:00:00.000Z'),
        at('2026-12-18T10:00:00.400Z'),
        at('2026-12-18T10:07:00.200Z'),
      ),
    ).toBe(7 * 60 * 1000);
    // A device running 2 minutes fast gives a negative offset.
    expect(
      clockOffsetMs(
        at('2026-12-18T10:02:00.000Z'),
        at('2026-12-18T10:02:00.100Z'),
        at('2026-12-18T10:00:00.050Z'),
      ),
    ).toBe(-120_000);
  });

  it('DEV-04 warns only beyond five minutes either way', () => {
    expect(CLOCK_WARNING_MS).toBe(300_000);
    expect(clockOffsetExceeds(300_000)).toBe(false);
    expect(clockOffsetExceeds(-300_000)).toBe(false);
    expect(clockOffsetExceeds(300_001)).toBe(true);
    expect(clockOffsetExceeds(-300_001)).toBe(true);
    expect(clockOffsetExceeds(null)).toBe(false);
    expect(clockOffsetExceeds(undefined)).toBe(false);
  });

  it('DEV-04 corrects device time with the last known offset', () => {
    // Device says 09:53, it is 7 minutes behind: server-corrected time is 10:00.
    expect(correctedTime(at('2026-12-18T09:53:00Z'), 420_000)).toBe(at('2026-12-18T10:00:00Z'));
    expect(correctedTime(at('2026-12-18T10:02:00Z'), -120_000)).toBe(at('2026-12-18T10:00:00Z'));
    // No sync yet: the device clock as it is.
    expect(correctedTime(at('2026-12-18T10:00:00Z'), null)).toBe(at('2026-12-18T10:00:00Z'));
  });
});
