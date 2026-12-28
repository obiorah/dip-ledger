import { View } from 'react-native';
import { formatNaira, shiftMartCashKobo } from '@dip-ledger/domain';
import { t } from '../i18n';
import type { CountState } from '../sync/shifts';
import type { ShopTakings } from '../till/shop-takings';
import { Difference, Line } from '../ui';

/** BR-SHF-07 in words: below zero is a shortage. */
export function varianceText(varianceKobo: bigint): string {
  if (varianceKobo === 0n) return t('cash.exact');
  return varianceKobo < 0n
    ? t('cash.short', { amount: formatNaira(-varianceKobo) })
    : t('cash.over', { amount: formatNaira(varianceKobo) });
}

/**
 * SHF-10 (station redesign, 05-review "Money"): how the expected cash comes about, and what was declared
 * against it, as `Line` rows. The difference closes them with its mark, unless the screen already shows it
 * large at the top (`difference={false}`).
 */
export function CashFigures({
  count,
  difference = true,
  shop,
}: {
  count: Pick<
    CountState,
    | 'expectedSalesKobo'
    | 'cardKobo'
    | 'transferKobo'
    | 'expectedCashKobo'
    | 'declaredCashKobo'
    | 'varianceKobo'
  >;
  difference?: boolean;
  /** POS-12: the shift's shop card and transfer sales, not cash, on their own lines. */
  shop?: ShopTakings;
}) {
  const naira = (kobo: bigint) => `₦${formatNaira(kobo)}`;
  const martCashKobo = shiftMartCashKobo(count);
  return (
    <View>
      <Line label={t('cash.sales')} value={naira(count.expectedSalesKobo)} />
      <Line label={t('cash.card')} value={naira(count.cardKobo)} />
      <Line label={t('cash.transfer')} value={naira(count.transferKobo)} />
      {martCashKobo !== 0n ? <Line label={t('cash.mart')} value={naira(martCashKobo)} /> : null}
      <Line sum label={t('cash.expected')} value={naira(count.expectedCashKobo)} />
      <Line label={t('cash.declared')} value={naira(count.declaredCashKobo)} />
      {difference ? (
        <Line
          sum
          label={t('cash.variance')}
          value={<Difference varianceKobo={count.varianceKobo} />}
        />
      ) : null}
      {shop && shop.cardKobo !== 0n ? (
        <Line label={t('cash.martCard')} value={naira(shop.cardKobo)} />
      ) : null}
      {shop && shop.transferKobo !== 0n ? (
        <Line label={t('cash.martTransfer')} value={naira(shop.transferKobo)} />
      ) : null}
    </View>
  );
}
