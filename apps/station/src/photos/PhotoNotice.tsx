import { Text, View } from 'react-native';
import { t } from '../i18n';
import { Button, Notice, styles } from '../ui';
import type { PhotoSummary } from './photo-store';

/**
 * NFR-22: under the sync line on Home, the photos the server did not keep (such as a full plan), each with
 * its reason until dismissed. Nothing when there are none. The photos still to send are said once, on the
 * sync line itself (walk, 30 Dec: Home said it twice).
 */
export function PhotoNotice({
  summary,
  onDismiss,
}: {
  summary: PhotoSummary;
  onDismiss: (id: string) => void;
}) {
  if (summary.notKept.length === 0) return null;
  return (
    <View style={{ gap: 8 }}>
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
