import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { t } from '../i18n';
import type { InboxItem } from '../sync/notifications';
import { Button, Card, colors, Screen, styles } from '../ui';
import { formatLagos } from './NeedsAttentionScreen';

/** Where a notification leads. */
export type InboxTarget = 'variance' | 'shifts';

export function targetOf(item: InboxItem, mayDecide: boolean): InboxTarget | null {
  if (item.held) return null;
  if (item.type === 'approval_decided') return 'shifts';
  const asksDecision = item.type === 'approval_requested' || item.type === 'variance_above_tier2';
  return asksDecision && mayDecide ? 'variance' : null;
}

function linkText(item: InboxItem, target: InboxTarget): string {
  if (target === 'shifts') return t('inbox.shifts');
  // The other one is only for the owner to decide.
  return t(item.type === 'approval_requested' ? 'inbox.decide' : 'inbox.variance');
}

/** NOT-01: what the signed-in person was told. It works offline; what they read here uploads later. */
export function NotificationsScreen({
  items,
  mayDecide,
  onRead,
  onOpen,
  onBack,
}: {
  items: readonly InboxItem[];
  /** Whether this person approves variances here. */
  mayDecide: boolean;
  onRead: (ids: readonly string[]) => Promise<void>;
  onOpen: (item: InboxItem, target: InboxTarget) => Promise<void>;
  onBack: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const unread = items.filter((item) => !item.read).map((item) => item.id);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try {
      await work();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Screen
      onBack={onBack}
      scroll
      title={t('inbox.title')}
      subtitle={items.length === 0 ? t('inbox.none') : undefined}
    >
      {failed ? <Text style={styles.error}>{t('common.notSaved')}</Text> : null}
      {/* Above the list, not below as in 18-alerts: a long list would bury it. */}
      {unread.length > 0 ? (
        <Button
          title={t('inbox.readAll')}
          variant="secondary"
          disabled={busy}
          onPress={() => void run(() => onRead(unread))}
        />
      ) : null}
      {items.map((item) => {
        const target = targetOf(item, mayDecide);
        const content = (
          <>
            <View style={styles.cardHead}>
              <Text style={styles.cardTitle}>{item.title}</Text>
              <Text style={styles.note}>
                {formatLagos(item.createdAt)}
                {item.read ? '' : ` · ${t('inbox.new')}`}
              </Text>
            </View>
            <Text style={styles.note}>{item.body}</Text>
            {item.detail ? <Text style={styles.note}>{item.detail}</Text> : null}
          </>
        );
        // README 5: a card that opens something is pressed as a whole; one with nothing to open is plain text.
        if (!target) {
          return (
            <Card key={item.id} tone={item.read ? 'plain' : 'needs'}>
              {content}
            </Card>
          );
        }
        const link = linkText(item, target);
        return (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={link}
            accessibilityHint={`${item.title}. ${item.body}`}
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => void run(() => onOpen(item, target))}
            style={({ pressed }) => [
              styles.card,
              { minHeight: 56 },
              !item.read && styles.cardNeeds,
              pressed && styles.pressed,
            ]}
          >
            {content}
            <View style={styles.cardLink}>
              <Text style={styles.cardLinkText}>{link}</Text>
              <MaterialCommunityIcons name="chevron-right" size={22} color={colors.ink} />
            </View>
          </Pressable>
        );
      })}
    </Screen>
  );
}
