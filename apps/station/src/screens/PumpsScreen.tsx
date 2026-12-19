import { useState } from 'react';
import { Text, View } from 'react-native';
import type { PumpState } from '../sync/local-sync';
import { Button, ErrorText, Field, Screen, colors, styles } from '../ui';

/**
 * SET-06, SET-S4: a station manager takes a pump out of service with a reason, or puts it back. Saved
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
  onChange: (pump: PumpState, outOfService: boolean, reason: string | null) => Promise<unknown>;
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
      await onChange(pump, outOfService, outOfService ? reason.trim() : null);
      setAsking(null);
      setReason('');
    } catch (failure) {
      // e.g. SecureRandomUnavailableError, whose message is written for this person (DEV-05).
      setError(
        failure instanceof Error ? failure.message : 'Nothing was saved on this device. Try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen
      scroll
      title="Pumps"
      subtitle={pumps.length === 0 ? 'No pumps are set up at this station yet.' : undefined}
    >
      <ErrorText>{error}</ErrorText>
      {pumps.map((pump) => (
        <View key={pump.id} style={{ gap: 6 }}>
          <Text style={styles.label}>
            {pump.name}
            {pump.nozzles.length > 0 ? ` · ${pump.nozzles.join(', ')}` : ''}
          </Text>
          <Text style={[styles.note, pump.outOfService && { color: colors.danger }]}>
            {pump.outOfService ? `Out of service: ${pump.reason ?? 'no reason given'}` : 'Working'}
          </Text>
          {!mayChange ? null : pump.outOfService ? (
            <Button
              title={`Put ${pump.name} back in service`}
              variant="secondary"
              busy={busy}
              onPress={() => void change(pump, false)}
            />
          ) : asking === pump.id ? (
            <>
              <Field
                label="Reason"
                placeholder="e.g. Leaking hose"
                maxLength={300}
                value={reason}
                onChangeText={setReason}
              />
              <Button
                title="Take out of service"
                busy={busy}
                disabled={!reason.trim()}
                onPress={() => void change(pump, true)}
              />
              <Button title="Cancel" variant="secondary" onPress={() => setAsking(null)} />
            </>
          ) : (
            <Button
              title={`Take ${pump.name} out of service`}
              variant="secondary"
              onPress={() => {
                setAsking(pump.id);
                setReason('');
                setError(null);
              }}
            />
          )}
        </View>
      ))}
      <Button title="Back" variant="secondary" onPress={onBack} />
    </Screen>
  );
}
