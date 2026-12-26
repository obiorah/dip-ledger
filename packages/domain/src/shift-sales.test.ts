import { describe, expect, it } from 'vitest';
import { shiftSalesSums } from './shift-sales.js';

describe('SHF-15 a shift sales list', () => {
  it('SHF-15 adds up the sales by payment method and leaves voided sales out of every sum', () => {
    // 20 L at ₦950 cash = ₦19,000; 10 L by card = ₦9,500; ₦4,750 by transfer;
    // a ₦47,500 cash sale voided (wrong amount) and a ₦950 card sale voided: listed, never added.
    const sums = shiftSalesSums([
      { amountKobo: 19_000_00n, method: 'cash', voided: false },
      { amountKobo: 9_500_00n, method: 'card', voided: false },
      { amountKobo: 4_750_00n, method: 'transfer', voided: false },
      { amountKobo: 47_500_00n, method: 'cash', voided: true },
      { amountKobo: 950_00n, method: 'card', voided: true },
    ]);
    expect(sums).toEqual({
      rungUpKobo: 33_250_00n,
      cashKobo: 19_000_00n,
      cardKobo: 9_500_00n,
      transferKobo: 4_750_00n,
      count: 3,
      voidedCount: 2,
    });
  });

  it('SHF-15 a shift with no sales, or only voided ones, adds up to nothing', () => {
    const none = { rungUpKobo: 0n, cashKobo: 0n, cardKobo: 0n, transferKobo: 0n, count: 0 };
    expect(shiftSalesSums([])).toEqual({ ...none, voidedCount: 0 });
    expect(shiftSalesSums([{ amountKobo: 950_00n, method: 'cash', voided: true }])).toEqual({
      ...none,
      voidedCount: 1,
    });
  });

  it('SHF-15 adds 600 sales exactly, in kobo', () => {
    const sales = Array.from({ length: 600 }, (_, index) => ({
      amountKobo: 1_234_56n + BigInt(index),
      method: (['cash', 'card', 'transfer'] as const)[index % 3]!,
      voided: index % 50 === 0,
    }));
    const sums = shiftSalesSums(sales);
    const kept = sales.filter((sale) => !sale.voided);
    expect(sums.count).toBe(588);
    expect(sums.voidedCount).toBe(12);
    expect(sums.rungUpKobo).toBe(kept.reduce((sum, sale) => sum + sale.amountKobo, 0n));
    expect(sums.cashKobo + sums.cardKobo + sums.transferKobo).toBe(sums.rungUpKobo);
  });
});
