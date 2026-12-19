import { describe, expect, it } from 'vitest';
import { correctedTime } from './clock.js';
import { nextPriceChange, priceInForce, replacedPrice, type PriceRecord } from './prices.js';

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

  it('BR-PRC-01 the company price applies once a station price has ended', () => {
    const ending = { ...IKEJA, endsAt: at('2026-12-16T05:00:00Z') };
    const prices = [COMPANY, COMPANY_LATER, ending];
    expect(kobo(prices, 'ikeja', '2026-12-16T04:59:59.999Z')).toBe(87_000n);
    expect(kobo(prices, 'ikeja', '2026-12-16T05:00:00Z')).toBe(89_000n);
  });

  it('BR-PRC-01 an older station price does not come back when a newer one ends', () => {
    const newer = price(88_000n, '2026-12-12T05:00:00Z', 'ikeja', {
      endsAt: at('2026-12-13T05:00:00Z'),
    });
    expect(kobo([COMPANY, IKEJA, newer], 'ikeja', '2026-12-12T12:00:00Z')).toBe(88_000n);
    expect(kobo([COMPANY, IKEJA, newer], 'ikeja', '2026-12-14T12:00:00Z')).toBe(86_500n);
  });

  it('BR-PRC-01 a pack has its own price, apart from the base unit', () => {
    const carton = price(960_000n, '2026-12-01T05:00:00Z', null, { unitId: 'carton' });
    const when = at('2026-12-05T12:00:00Z');
    const both = [COMPANY, carton];
    expect(priceInForce(both, 'PMS', 'ikeja', when)?.priceKobo).toBe(86_500n);
    expect(priceInForce(both, 'PMS', 'ikeja', when, 'carton')?.priceKobo).toBe(960_000n);
  });

  it('SET-11 says when the price next changes and to what', () => {
    expect(nextPriceChange(ALL, 'PMS', 'lekki', at('2026-12-05T12:00:00Z'))).toEqual({
      at: COMPANY_LATER.effectiveAt,
      price: COMPANY_LATER,
    });
    expect(nextPriceChange(ALL, 'PMS', 'lekki', at('2026-12-16T12:00:00Z'))).toBeNull();
    // Ikeja keeps its own price through the company's change, so nothing is pending there.
    expect(nextPriceChange(ALL, 'PMS', 'ikeja', at('2026-12-12T12:00:00Z'))).toBeNull();
    const ending = { ...IKEJA, endsAt: at('2026-12-20T05:00:00Z') };
    expect(
      nextPriceChange([COMPANY, COMPANY_LATER, ending], 'PMS', 'ikeja', at('2026-12-12T12:00:00Z')),
    ).toEqual({ at: ending.endsAt, price: COMPANY_LATER });
  });

  it('SET-12 knows which price each one replaced', () => {
    expect(replacedPrice(ALL, COMPANY)).toBeNull();
    expect(replacedPrice(ALL, COMPANY_LATER)).toBe(COMPANY);
    expect(replacedPrice(ALL, IKEJA)).toBe(COMPANY);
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
