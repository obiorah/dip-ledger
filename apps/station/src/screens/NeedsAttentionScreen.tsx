import { Text, View } from 'react-native';
import { t } from '../i18n';
import { isHeld, type AttentionItem } from '../sync/outbox';
import { Screen, styles } from '../ui';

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
        <View
          key={item.opId}
          accessibilityLabel={`${t(isHeld(item) ? 'attention.waiting' : 'attention.refused')} ${item.table}`}
          style={{ gap: 4 }}
        >
          <Text style={styles.label}>
            {recordKind(item.table)} · {formatLagos(item.createdAt)}
          </Text>
          <Text style={styles.note}>
            {t(isHeld(item) ? 'attention.waitingForManager' : 'attention.refused')}
          </Text>
          <Text style={styles.note}>{item.reason}</Text>
          <Text style={styles.note}>{t('attention.code', { code: item.code })}</Text>
        </View>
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

export function formatLagos(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-NG', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
