import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { correctedTime, formatNaira, nextPriceChange, priceInForce } from '@dip-ledger/domain';
import { formatLagos } from './screens/NeedsAttentionScreen';
import type { FuelPrices } from './sync/local-sync';
import { colors, styles } from './ui';

/** Timers hold at most about 24.8 days; looking again daily is plenty. */
const LONGEST_WAIT_MS = 24 * 60 * 60 * 1000;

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
  const [at, setAt] = useState(() => correctedTime(now(), clockOffsetMs));
  const moment = new Date(at);
  const rows = fuel.map((product) => ({
    ...product,
    price: priceInForce(product.prices, product.productId, stationId, moment),
    change: nextPriceChange(product.prices, product.productId, stationId, moment),
  }));

  // Look again when the next change is due, and whenever prices or the clock's offset change.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const current = correctedTime(now(), clockOffsetMs);
      setAt(current);
      const due = fuel
        .map((product) =>
          nextPriceChange(product.prices, product.productId, stationId, new Date(current)),
        )
        .flatMap((change) => (change ? [change.at.getTime()] : []));
      if (due.length === 0) return;
      timer = setTimeout(look, Math.min(Math.max(Math.min(...due) - current, 50), LONGEST_WAIT_MS));
    };
    look();
    return () => clearTimeout(timer);
  }, [fuel, stationId, clockOffsetMs, now]);

  const priced = rows.filter((row) => row.price || row.change);
  if (priced.length === 0) return null;
  return (
    <View accessibilityLabel="Fuel prices" style={{ gap: 8 }}>
      {priced.map((row) =>
        row.change ? (
          <View
            key={`${row.productId}-change`}
            accessibilityRole="alert"
            style={{ backgroundColor: '#FFF4E0', borderRadius: 10, padding: 12 }}
          >
            <Text style={styles.label}>
              {row.change.price
                ? `${row.name} changes to ₦${formatNaira(row.change.price.priceKobo)} at ${formatLagos(row.change.at.toISOString())}`
                : `The price of ${row.name} ends at ${formatLagos(row.change.at.toISOString())}`}
            </Text>
          </View>
        ) : null,
      )}
      <Text style={styles.label}>Fuel prices now</Text>
      {priced.map((row) => (
        <View key={row.productId} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Text style={{ color: colors.ink, fontSize: 16 }}>{row.name}</Text>
          <Text style={{ color: colors.ink, fontSize: 16, fontWeight: '700' }}>
            {row.price ? `₦${formatNaira(row.price.priceKobo)} / ${row.unit}` : 'No price yet'}
          </Text>
        </View>
      ))}
    </View>
  );
}
