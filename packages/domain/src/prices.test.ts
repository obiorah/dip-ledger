import { describe, expect, it } from 'vitest';
import { correctedTime } from './clock.js';
import { priceInForce, type PriceRecord } from './prices.js';

const at = (iso: string) => new Date(iso);
const price = (
  priceKobo: bigint,
  effective: string,
  stationId: string | null = null,
  overrides: Partial<PriceRecord> = {},
): PriceRecord => ({
  productId: 'PMS',
  stationId,
  priceKobo,
  effectiveAt: at(effective),
  setBy: 'owner',
  setAt: at('2026-12-01T08:00:00Z'),
  ...overrides,
});

const COMPANY = price(86_500n, '2026-12-01T05:00:00Z');
const COMPANY_LATER = price(89_000n, '2026-12-15T05:00:00Z');
const IKEJA = price(87_000n, '2026-12-10T05:00:00Z', 'ikeja');
const ALL = [COMPANY_LATER, IKEJA, COMPANY];

const kobo = (prices: PriceRecord[], station: string, when: string) =>
  priceInForce(prices, 'PMS', station, at(when))?.priceKobo ?? null;

describe('price in force (BR-PRC)', () => {
  it('BR-PRC-01 takes the latest effective price, whatever order they come in', () => {
    expect(kobo(ALL, 'lekki', '2026-12-05T12:00:00Z')).toBe(86_500n);
    expect(kobo(ALL, 'lekki', '2026-12-16T12:00:00Z')).toBe(89_000n);
    expect(kobo([...ALL].reverse(), 'lekki', '2026-12-16T12:00:00Z')).toBe(89_000n);
  });

  it('BR-PRC-01 a station price beats the company price, even a newer one', () => {
    expect(kobo(ALL, 'ikeja', '2026-12-09T12:00:00Z')).toBe(86_500n);
    expect(kobo(ALL, 'ikeja', '2026-12-12T12:00:00Z')).toBe(87_000n);
    expect(kobo(ALL, 'ikeja', '2026-12-16T12:00:00Z')).toBe(87_000n);
  });

  it('BR-PRC-01 never uses another product or station, and has no price before the first', () => {
    expect(kobo([IKEJA], 'lekki', '2026-12-16T12:00:00Z')).toBeNull();
    expect(priceInForce(ALL, 'AGO', 'ikeja', at('2026-12-16T12:00:00Z'))).toBeNull();
    expect(kobo(ALL, 'ikeja', '2026-11-30T12:00:00Z')).toBeNull();
  });

  it('BR-PRC-01 says who set the price in force', () => {
    const set = price(90_000n, '2026-12-16T05:00:00Z', 'ikeja', { setBy: 'adaeze' });
    expect(priceInForce([...ALL, set], 'PMS', 'ikeja', at('2026-12-17T05:00:00Z'))?.setBy).toBe(
      'adaeze',
    );
  });

  it('BR-PRC-01 of two prices for the same moment, uses the one set last', () => {
    const first = price(88_000n, '2026-12-20T05:00:00Z', null, {
      setAt: at('2026-12-18T09:00:00Z'),
    });
    const corrected = price(88_500n, '2026-12-20T05:00:00Z', null, {
      setAt: at('2026-12-18T09:05:00Z'),
    });
    expect(kobo([corrected, first], 'lekki', '2026-12-20T05:00:00Z')).toBe(88_500n);
    expect(kobo([first, corrected], 'lekki', '2026-12-20T05:00:00Z')).toBe(88_500n);
  });

  it('BR-PRC-02 a future price takes effect at its time, not before', () => {
    expect(kobo(ALL, 'lekki', '2026-12-15T04:59:59.999Z')).toBe(86_500n);
    expect(kobo(ALL, 'lekki', '2026-12-15T05:00:00.000Z')).toBe(89_000n);
  });

  it('BR-PRC-02 a device whose clock is wrong switches at the same moment, by server time', () => {
    // The device is 7 minutes behind: it says 05:53 Lagos when it is 06:00.
    const deviceNow = Date.parse('2026-12-15T04:53:00Z');
    const offset = 7 * 60 * 1000;
    const onDevice = (now: number) =>
      priceInForce(ALL, 'PMS', 'lekki', new Date(correctedTime(now, offset)))?.priceKobo;
    expect(onDevice(deviceNow - 1)).toBe(86_500n);
    expect(onDevice(deviceNow)).toBe(89_000n);
  });
});
