import { Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { FEATURE_NAMES, type FeatureKey } from '@dip-ledger/domain';
import { t } from './i18n';
import { Card, Screen, colors, styles } from './ui';

// BIL-08, BR-SUB-09: what the business's plan lets this phone do, by the last sync. The server checks every upload.

/** BIL-08: why something cannot be started, what still can be done, and who can change it. */
export function NotInPlanNotice({ feature, owner }: { feature: FeatureKey; owner: boolean }) {
  return (
    <Card tone="needs">
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
        <MaterialCommunityIcons name="lock-outline" size={26} color={colors.ink} />
        <View style={{ flex: 1, gap: 6 }}>
          <Text accessibilityRole="header" style={styles.sectionHeading}>
            {t('plan.title')}
          </Text>
          <Text style={styles.note}>{t('plan.why', { feature: FEATURE_NAMES[feature] })}</Text>
          <Text style={styles.note}>{t(owner ? 'plan.owner' : 'plan.ask')}</Text>
        </View>
      </View>
    </Card>
  );
}

/** BIL-08: in place of the form that would start it. */
export function NotInPlanScreen({
  title,
  onBack,
  children,
  ...notice
}: {
  title: string;
  feature: FeatureKey;
  owner: boolean;
  onBack: () => void;
  children?: React.ReactNode;
}) {
  return (
    <Screen scroll title={title} onBack={onBack}>
      <NotInPlanNotice {...notice} />
      {children}
    </Screen>
  );
}
