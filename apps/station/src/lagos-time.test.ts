import { formatLagos, formatLagosIn } from './screens/NeedsAttentionScreen';

describe('NFR-16 one way of writing times, on every phone', () => {
  it('NFR-16 formatLagos writes the Lagos day and time by hand: "23 Dec, 8:16 pm"', () => {
    expect(formatLagos('2026-12-23T19:16:00.000Z')).toBe('23 Dec, 8:16 pm');
    expect(formatLagos(new Date('2026-12-31T23:05:00.000Z'))).toBe('1 Jan, 12:05 am');
    expect(formatLagos('2026-06-01T11:00:00.000Z')).toBe('1 Jun, 12:00 pm');
    expect(formatLagos('not a time')).toBe('not a time');
  });

  it('NFR-16 a time on the trading day shown is written alone; on another day it carries its date', () => {
    const day = { tradingDay: '2026-12-23', dayStart: '06:00' };
    expect(formatLagosIn(new Date('2026-12-23T07:30:00.000Z'), day)).toBe('8:30 am');
    // 2:00 am in Lagos on 24 Dec still belongs to trading day 23 Dec.
    expect(formatLagosIn(new Date('2026-12-24T01:00:00.000Z'), day)).toBe('2:00 am');
    expect(formatLagosIn(new Date('2026-12-21T21:37:00.000Z'), day)).toBe('21 Dec, 10:37 pm');
  });
});
