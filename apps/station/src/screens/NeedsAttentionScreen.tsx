import { Text, View } from 'react-native';
import type { AttentionItem } from '../sync/outbox';
import { Button, Screen, styles } from '../ui';

/**
 * DEV-09: changes the server refused. They stay on the device with the server's reason, never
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
      title="Needs attention"
      subtitle={
        items.length === 0
          ? 'Nothing was refused.'
          : `${items.length} change${items.length === 1 ? '' : 's'} the server did not accept`
      }
    >
      {items.map((item) => (
        <View key={item.opId} accessibilityLabel={`Refused ${item.table}`} style={{ gap: 4 }}>
          <Text style={styles.label}>
            {item.table} · {formatLagos(item.createdAt)}
          </Text>
          <Text style={styles.note}>{item.reason}</Text>
          <Text style={styles.note}>Code: {item.code}</Text>
        </View>
      ))}
      <Button title="Back" variant="secondary" onPress={onBack} />
    </Screen>
  );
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
