import { Text, View } from 'react-native';
import { formatNaira, nextPriceChange, priceInForce } from '@dip-ledger/domain';
import { formatLagos } from './screens/NeedsAttentionScreen';
import { usePriceClock } from './price-clock';
import type { FuelPrices } from './sync/local-sync';
import { t } from './i18n';
import { figures } from './type';
import { SectionHeading, colors, styles } from './ui';

/**
 * SET-10, SET-11: the station's fuel prices now, with a banner for each change still to come. A
 * price switches at its effective time by server-corrected time, offline too.
 */
export function FuelPriceBoard({
  fuel,
  stationId,
  clockOffsetMs,
  now = Date.now,
}: {
  fuel: readonly FuelPrices[];
  stationId: string;
  clockOffsetMs: number | null;
  now?: () => number;
}) {
  const moment = usePriceClock(fuel, stationId, clockOffsetMs, now);
  const rows = fuel.map((product) => ({
    ...product,
    price: priceInForce(product.prices, product.productId, stationId, moment),
    change: nextPriceChange(product.prices, product.productId, stationId, moment),
  }));

  const priced = rows.filter((row) => row.price || row.change);
  if (priced.length === 0) return null;
  return (
    <View accessibilityLabel={t('prices.label')} style={{ gap: 8 }}>
      {priced.map((row) =>
        row.change ? (
          <View key={`${row.productId}-change`} accessibilityRole="alert" style={styles.notice}>
            <Text style={styles.label}>
              {row.change.price
                ? t('prices.changes', {
                    name: row.name,
                    price: formatNaira(row.change.price.priceKobo),
                    at: formatLagos(row.change.at.toISOString()),
                  })
                : t('prices.ends', {
                    name: row.name,
                    at: formatLagos(row.change.at.toISOString()),
                  })}
            </Text>
          </View>
        ) : null,
      )}
      <SectionHeading>{t('prices.now')}</SectionHeading>
      <View style={board.grid}>
        {priced.map((row) => {
          const price = row.price ? formatNaira(row.price.priceKobo) : null;
          return (
            <View
              key={row.productId}
              accessible
              accessibilityLabel={
                price
                  ? `${row.name} ${t('prices.perUnit', { price, unit: row.unit })}`
                  : `${row.name} ${t('prices.none')}`
              }
              style={[styles.card, board.card]}
            >
              <Text style={styles.note}>{row.name}</Text>
              {price ? (
                <>
                  <Text style={board.price}>₦{price}</Text>
                  <Text style={styles.note}>{t('prices.per', { unit: row.unit })}</Text>
                </>
              ) : (
                <Text style={styles.label}>{t('prices.none')}</Text>
              )}
            </View>
          );
        })}
      </View>
    </View>
  );
}

/** NFR-16: a card a fuel, two to a row on a phone. */
const board = {
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  card: { flexBasis: '45%', flexGrow: 1, padding: 14, gap: 4 },
  price: { ...figures(600), fontSize: 19, lineHeight: 25, color: colors.ink },
} as const;
