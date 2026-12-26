import { Text } from 'react-native';
import { t } from '../i18n';
import { Button, Screen, styles } from '../ui';

/** DEV-02: shown once a manager has removed this device and the app has wiped its business data. */
export function RemovedScreen({
  tenantName,
  onRegisterAgain,
}: {
  tenantName: string;
  onRegisterAgain: () => void;
}) {
  return (
    <Screen
      scroll
      title={t('removed.title')}
      subtitle={tenantName}
      footer={<Button title={t('removed.registerAgain')} onPress={onRegisterAgain} />}
    >
      <Text style={styles.note}>{t('removed.what', { tenant: tenantName })}</Text>
      <Text style={styles.note}>{t('removed.again')}</Text>
    </Screen>
  );
}
