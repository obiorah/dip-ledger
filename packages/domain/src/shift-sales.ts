import { nonCashFromSales } from './shifts.js';

/** SHF-15: a sale of a shift, as its list adds it up. Kobo. */
export interface ListedSale {
  amountKobo: bigint;
  method: string;
  voided: boolean;
}

export interface ShiftSalesSums {
  rungUpKobo: bigint;
  cashKobo: bigint;
  cardKobo: bigint;
  transferKobo: bigint;
  count: number;
  voidedCount: number;
}

/**
 * SHF-15: what a shift's sales add up to. Voided sales stay in the list but are left out of every sum.
 * Cash is what was rung up as cash (BR-SHF-06: the sales less card and transfer).
 */
export function shiftSalesSums(sales: readonly ListedSale[]): ShiftSalesSums {
  const kept = sales.filter((sale) => !sale.voided);
  const rungUpKobo = kept.reduce((sum, sale) => sum + sale.amountKobo, 0n);
  const { cardKobo, transferKobo } = nonCashFromSales(kept);
  return {
    rungUpKobo,
    cashKobo: rungUpKobo - cardKobo - transferKobo,
    cardKobo,
    transferKobo,
    count: kept.length,
    voidedCount: sales.length - kept.length,
  };
}
