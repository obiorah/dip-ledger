import { useState } from 'react';
import { Text, View } from 'react-native';
import { t } from '../i18n';
import type { PumpState } from '../sync/local-sync';
import { Button, Card, colors, ErrorText, Field, Screen, styles } from '../ui';

/**
 * SET-06, SET-S4: a station manager takes a pump out of service, or puts it back, with a reason for each. Saved
 * on the device at once and uploaded later, so it works offline.
 */
export function PumpsScreen({
  pumps,
  mayChange,
  onChange,
  onBack,
}: {
  pumps: readonly PumpState[];
  mayChange: boolean;
  onChange: (pump: PumpState, outOfService: boolean, reason: string) => Promise<unknown>;
  onBack: () => void;
}) {
  const [asking, setAsking] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (pump: PumpState, outOfService: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await onChange(pump, outOfService, reason.trim());
      setAsking(null);
      setReason('');
    } catch (failure) {
      // e.g. SecureRandomUnavailableError, whose message is written for this person (DEV-05).
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen
      onBack={onBack}
      scroll
      title={t('pumps.title')}
      subtitle={pumps.length === 0 ? t('pumps.none') : undefined}
    >
      <ErrorText>{error}</ErrorText>
      {pumps.map((pump) => (
        <Card key={pump.id}>
          <View style={{ gap: 4 }}>
            <Text style={styles.cardTitle}>
              {pump.name}
              {pump.nozzles.length > 0 ? ` · ${pump.nozzles.join(', ')}` : ''}
            </Text>
            <Text style={[styles.note, pump.outOfService && { color: colors.over }]}>
              {pump.outOfService
                ? t('pumps.out', { reason: pump.reason ?? t('pumps.noReason') })
                : t('pumps.working')}
            </Text>
          </View>
          {!mayChange ? null : asking === pump.id ? (
            <>
              <Field
                label={t('pumps.reason')}
                placeholder={t(pump.outOfService ? 'pumps.backExample' : 'pumps.reasonExample')}
                maxLength={300}
                value={reason}
                onChangeText={setReason}
              />
              <Button
                title={t(pump.outOfService ? 'pumps.confirmBack' : 'pumps.confirmOut')}
                variant={pump.outOfService ? 'primary' : 'destructive'}
                busy={busy}
                disabled={!reason.trim()}
                onPress={() => void change(pump, !pump.outOfService)}
              />
              <Button
                title={t('common.cancel')}
                variant="secondary"
                onPress={() => setAsking(null)}
              />
            </>
          ) : (
            <Button
              title={t(pump.outOfService ? 'pumps.backInService' : 'pumps.takeOut', {
                pump: pump.name,
              })}
              variant="secondary"
              onPress={() => {
                setAsking(pump.id);
                setReason('');
                setError(null);
              }}
            />
          )}
        </Card>
      ))}
    </Screen>
  );
}
