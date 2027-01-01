import { useState } from 'react';
import { Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { t } from '../i18n';
import { Button, Screen, Steps, colors, styles } from '../ui';
import type { WalkthroughCard } from './cards';

/** ONB-07: one task a screen, as a picture, a few words and where to tap. Skip is on every one. */
export function WalkthroughScreen({
  cards,
  onDone,
  onLeave,
}: {
  cards: readonly WalkthroughCard[];
  /** Skipped, or read to the end. */
  onDone: () => void;
  /** Opened from Settings: Back on the first screen returns there. */
  onLeave?: () => void;
}) {
  const [at, setAt] = useState(0);
  const card = cards[at]!;
  const last = at === cards.length - 1;
  return (
    <Screen
      key={card.key}
      scroll
      title={card.title}
      onBack={at > 0 ? () => setAt(at - 1) : onLeave}
      footer={
        <View style={{ gap: 4 }}>
          <Button
            title={last ? t('tour.done') : t('tour.next')}
            onPress={last ? onDone : () => setAt(at + 1)}
          />
          <Button title={t('tour.skip')} variant="text" onPress={onDone} />
        </View>
      }
    >
      <Steps count={cards.length} at={at} />
      <View style={{ alignItems: 'center', paddingVertical: 24 }}>
        <View
          style={{
            width: 152,
            height: 152,
            borderRadius: 76,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: colors.paper,
          }}
        >
          <MaterialCommunityIcons name={card.icon} size={84} color={colors.ink} />
        </View>
      </View>
      <Text style={[styles.note, { fontSize: 20, lineHeight: 30, color: colors.ink }]}>
        {card.text}
      </Text>
    </Screen>
  );
}
