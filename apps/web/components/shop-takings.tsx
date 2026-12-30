// POS-12: what a shift's forecourt shop sales took. Shop cash is in the shift's expected cash on its own
// line; shop card and transfer sales are not cash, so they are shown apart, and the card ones are in the
// terminal comparison.
import type { ShiftDeclarationItem, ShiftReport } from '@dip-ledger/contracts';
import { shiftMartCashKobo } from '@dip-ledger/domain';

export type ShopTakings = NonNullable<ShiftReport['shop']>;

/** The shop cash of a count, worked back from its figures. */
export function shopCashOf(count: ShiftDeclarationItem): bigint {
  return shiftMartCashKobo({
    expectedSalesKobo: BigInt(count.expectedSalesKobo),
    cardKobo: BigInt(count.cardKobo),
    transferKobo: BigInt(count.transferKobo),
    expectedCashKobo: BigInt(count.expectedCashKobo),
    pettyCashKobo: BigInt(count.pettyCashKobo ?? '0'),
  });
}

/** The shop's card and transfer lines that are not nothing, as [label, kobo]. */
export function shopNonCashLines(shop: ShopTakings | undefined): [string, string][] {
  if (!shop) return [];
  return (
    [
      ['Shop sales by card', shop.cardKobo],
      ['Shop sales by transfer', shop.transferKobo],
    ] as [string, string][]
  ).filter(([, kobo]) => BigInt(kobo) !== 0n);
}
