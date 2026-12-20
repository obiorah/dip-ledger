import { Text, View } from 'react-native';
import { formatNaira } from '@dip-ledger/domain';
import { t, type StringKey } from '../i18n';
import type { CountState } from '../sync/shifts';
import { colors, styles } from '../ui';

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
    <View
      accessible
      style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}
    >
      <Text style={styles.note}>{t(label)}</Text>
      <Text style={styles.label}>₦{formatNaira(kobo)}</Text>
    </View>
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
          count.varianceKobo !== 0n && { color: colors.danger },
        ]}
      >
        {varianceText(count.varianceKobo)}
      </Text>
    </View>
  );
}
