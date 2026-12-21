import { Text, View } from 'react-native';
import { formatNaira } from '@dip-ledger/domain';
import { t, type StringKey } from '../i18n';
import type { CountState } from '../sync/shifts';
import { colors, FigureRow, styles } from '../ui';

/** BR-SHF-07 in words: below zero is a shortage. */
export function varianceText(varianceKobo: bigint): string {
  if (varianceKobo === 0n) return t('cash.exact');
  return varianceKobo < 0n
    ? t('cash.short', { amount: formatNaira(-varianceKobo) })
    : t('cash.over', { amount: formatNaira(varianceKobo) });
}

/** SHF-10: how the expected cash comes about, and what was declared against it. */
export function CashFigures({
  count,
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
}) {
  const line = (label: StringKey, kobo: bigint) => (
    <FigureRow
      label={t(label)}
      value={`₦${formatNaira(kobo)}`}
      strong={label === 'cash.expected'}
    />
  );
  return (
    <View style={{ gap: 8 }}>
      {line('cash.sales', count.expectedSalesKobo)}
      {line('cash.card', count.cardKobo)}
      {line('cash.transfer', count.transferKobo)}
      {line('cash.expected', count.expectedCashKobo)}
      {line('cash.declared', count.declaredCashKobo)}
      <Text
        style={[
          styles.label,
          { fontSize: 20 },
          {
            color:
              count.varianceKobo === 0n
                ? colors.balanced
                : count.varianceKobo < 0n
                  ? colors.short
                  : colors.over,
          },
        ]}
      >
        {varianceText(count.varianceKobo)}
      </Text>
    </View>
  );
}
