import { Text, View } from 'react-native';
import { formatNaira, nextPriceChange, priceInForce } from '@dip-ledger/domain';
import { formatLagos } from './screens/NeedsAttentionScreen';
import { usePriceClock } from './price-clock';
import type { FuelPrices } from './sync/local-sync';
import { t } from './i18n';
import { body } from './type';
import { colors, styles } from './ui';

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
      <Text style={styles.label}>{t('prices.now')}</Text>
      {priced.map((row) => (
        <View key={row.productId} accessible style={styles.figureRow}>
          <Text style={{ ...body(), color: colors.ink, fontSize: 16 }}>{row.name}</Text>
          {row.price ? (
            <Text style={styles.figureStrong}>
              {t('prices.perUnit', { price: formatNaira(row.price.priceKobo), unit: row.unit })}
            </Text>
          ) : (
            <Text style={styles.note}>{t('prices.none')}</Text>
          )}
        </View>
      ))}
    </View>
  );
}
