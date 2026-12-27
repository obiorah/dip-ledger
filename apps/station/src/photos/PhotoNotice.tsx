import { Text, View } from 'react-native';
import { t } from '../i18n';
import { Button, Notice, styles } from '../ui';
import type { PhotoSummary } from './photo-store';

/**
 * NFR-22: under the sync line on Home, the photos still to send, and any the server did not keep (such
 * as a full plan), each with its reason until dismissed. Nothing when there are none.
 */
export function PhotoNotice({
  summary,
  onDismiss,
}: {
  summary: PhotoSummary;
  onDismiss: (id: string) => void;
}) {
  if (summary.waiting === 0 && summary.notKept.length === 0) return null;
  return (
    <View style={{ gap: 8 }}>
      {summary.waiting > 0 ? (
        <Text style={styles.note}>
          {summary.waiting === 1
            ? t('photo.waitingOne')
            : t('photo.waitingMany', { count: summary.waiting })}
        </Text>
      ) : null}
      {summary.notKept.map((photo) => (
        <Notice key={photo.id}>
          <Text style={styles.note}>{t('photo.notKept', { reason: photo.problem })}</Text>
          <Button
            title={t('photo.dismiss')}
            variant="text"
            slim
            onPress={() => onDismiss(photo.id)}
          />
        </Notice>
      ))}
    </View>
  );
}
