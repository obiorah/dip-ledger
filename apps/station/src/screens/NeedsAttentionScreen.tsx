import { Text } from 'react-native';
import { tradingDayOf } from '@dip-ledger/domain';
import { t } from '../i18n';
import { isHeld, type AttentionItem } from '../sync/outbox';
import { Card, Screen, styles } from '../ui';

/**
 * DEV-09: changes the server refused, or held for a manager. They stay on the device with the server's reason, never
 * dropped; the server also keeps them in its upload journal for the station manager.
 */
export function NeedsAttentionScreen({
  items,
  onBack,
}: {
  items: readonly AttentionItem[];
  onBack: () => void;
}) {
  return (
    <Screen
      onBack={onBack}
      scroll
      title={t('attention.title')}
      subtitle={
        items.length === 0
          ? t('attention.none')
          : t(items.length === 1 ? 'attention.countOne' : 'attention.countMany', {
              count: items.length,
            })
      }
    >
      {items.map((item) => (
        <Card
          key={item.opId}
          label={`${t(isHeld(item) ? 'attention.waiting' : 'attention.refused')} ${item.table}`}
        >
          <Text style={styles.cardTitle}>
            {recordKind(item.table)} · {formatLagos(item.createdAt)}
          </Text>
          <Text style={styles.note}>
            {t(isHeld(item) ? 'attention.waitingForManager' : 'attention.refused')}
          </Text>
          <Text style={styles.note}>{item.reason}</Text>
          <Text style={styles.note}>{t('attention.code', { code: item.code })}</Text>
        </Card>
      ))}
    </Screen>
  );
}

/** A synced table's name in words: `fuel_sales` is shown as "Fuel sales". */
function recordKind(table: string): string {
  const words = table.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Times are shown in Africa/Lagos (BR-NUM). */
/** West Africa Time: UTC+1 all year, with no daylight saving. */
const LAGOS_OFFSET_MS = 60 * 60 * 1000;

/**
 * The time of day in Lagos, such as "4:12 pm": a sale in the Sales list, an hour heading.
 * Worked out by hand, because the phone's Intl prints "16:12" where Node prints "4:12 pm".
 */
export function formatLagosTime(at: Date): string {
  const lagos = new Date(at.getTime() + LAGOS_OFFSET_MS);
  const hours = lagos.getUTCHours();
  const minutes = String(lagos.getUTCMinutes()).padStart(2, '0');
  const hour = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour}:${minutes} ${hours < 12 ? 'am' : 'pm'}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A day and time in Lagos, such as "23 Dec, 8:16 pm", on screen and in the PDF. Worked out by hand, as
 * `formatLagosTime` is, so every phone writes it the same way.
 */
export function formatLagos(at: string | Date): string {
  const date = typeof at === 'string' ? new Date(at) : at;
  if (Number.isNaN(date.getTime())) return String(at);
  const lagos = new Date(date.getTime() + LAGOS_OFFSET_MS);
  return `${lagos.getUTCDate()} ${MONTHS[lagos.getUTCMonth()]}, ${formatLagosTime(date)}`;
}

/**
 * The time alone when it falls in trading day `day`, else with its date: a shift open since an earlier day
 * reads "21 Dec, 10:37 pm to now", not "10:37 pm to now".
 */
export function formatLagosIn(at: Date, day: { tradingDay: string; dayStart: string }): string {
  return tradingDayOf(at, day.dayStart) === day.tradingDay ? formatLagosTime(at) : formatLagos(at);
}
