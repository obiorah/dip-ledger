import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { t } from './i18n';
import type { AnnouncementState } from './sync/from-dip-ledger';
import { Card, IconButton, Screen, colors, styles } from './ui';

/** BR-SUB-03: why no shift or till can be opened, and whom to call. */
export function ReadOnlyNotice({ owner }: { owner: boolean }) {
  return (
    <Card tone="needs">
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
        <MaterialCommunityIcons name="lock-clock" size={26} color={colors.ink} />
        <View style={{ flex: 1, gap: 6 }}>
          <Text accessibilityRole="header" style={styles.sectionHeading}>
            {t('readOnly.title')}
          </Text>
          <Text style={styles.note}>{t('readOnly.why')}</Text>
          <Text style={styles.note}>{t(owner ? 'readOnly.owner' : 'readOnly.call')}</Text>
        </View>
      </View>
    </Card>
  );
}

/** BR-SUB-03: in place of the form that would open a shift or a till. */
export function ReadOnlyScreen({
  title,
  owner,
  onBack,
  children,
}: {
  title: string;
  owner: boolean;
  onBack: () => void;
  children?: React.ReactNode;
}) {
  return (
    <Screen scroll title={title} onBack={onBack}>
      <ReadOnlyNotice owner={owner} />
      {children}
    </Screen>
  );
}

/** ADM-08: one line from Dip Ledger on Home. A tap shows the rest; the cross puts it away for this person. */
export function AnnouncementLine({
  item,
  onPutAway,
}: {
  item: AnnouncementState;
  onPutAway: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View
      testID="announcement"
      style={{
        flexDirection: 'row',
        alignItems: open ? 'flex-start' : 'center',
        backgroundColor: colors.lineSoft,
        borderRadius: 12,
        paddingLeft: 14,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('news.read', { title: item.title })}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((was) => !was)}
        style={{ flex: 1, minHeight: 48, justifyContent: 'center', paddingVertical: 10, gap: 4 }}
      >
        <Text style={styles.label} numberOfLines={open ? undefined : 1}>
          {item.title}
        </Text>
        {open ? <Text style={styles.note}>{item.body}</Text> : null}
      </Pressable>
      <IconButton label={t('news.putAway')} onPress={onPutAway}>
        <MaterialCommunityIcons name="close" size={22} color={colors.ink} />
      </IconButton>
    </View>
  );
}
