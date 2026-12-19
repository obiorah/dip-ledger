import { Text, View } from 'react-native';
import { isHeld, type AttentionItem } from '../sync/outbox';
import { Button, Screen, styles } from '../ui';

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
      scroll
      title="Needs attention"
      subtitle={
        items.length === 0
          ? 'Nothing was refused or held.'
          : `${items.length} change${items.length === 1 ? '' : 's'} not applied. Nothing is lost: a manager sees them too.`
      }
    >
      {items.map((item) => (
        <View
          key={item.opId}
          accessibilityLabel={`${isHeld(item) ? 'Waiting' : 'Refused'} ${item.table}`}
          style={{ gap: 4 }}
        >
          <Text style={styles.label}>
            {recordKind(item.table)} · {formatLagos(item.createdAt)}
          </Text>
          <Text style={styles.note}>{isHeld(item) ? 'Waiting for a manager' : 'Refused'}</Text>
          <Text style={styles.note}>{item.reason}</Text>
          <Text style={styles.note}>Code: {item.code}</Text>
        </View>
      ))}
      <Button title="Back" variant="secondary" onPress={onBack} />
    </Screen>
  );
}

/** A synced table's name in words: `fuel_sales` is shown as "Fuel sales". */
function recordKind(table: string): string {
  const words = table.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Times are shown in Africa/Lagos (BR-NUM). */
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
