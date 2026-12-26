import { useState } from 'react';
import { Text, View } from 'react-native';
import { formatNaira, isLateReading, meterReadingToMl } from '@dip-ledger/domain';
import { t } from '../i18n';
import type { PriceChangeState, ShiftState } from '../sync/shifts';
import { Button, Card, ErrorText, Field, Screen, styles } from '../ui';
import { formatLagos } from './NeedsAttentionScreen';

const METER = /^\d{1,12}(\.\d{1,2})?$/;
const keyOf = ({ nozzle, effectiveAt }: PriceChangeState) =>
  `${nozzle.id} ${effectiveAt.getTime()}`;

/** BR-SHF-05: asks for the meters at a price change while sales go on at the new price. */
export function ReadingsDue({
  due,
  onEnter,
  secondary = false,
}: {
  due: readonly { shift: ShiftState; changes: readonly PriceChangeState[] }[];
  onEnter: (shift: ShiftState) => void;
  /** On a screen whose own main button is amber (Record a sale), every button here is secondary. */
  secondary?: boolean;
}) {
  // NFR-16: one amber button at a time; the shifts after the first get the secondary look.
  return due.map(({ shift, changes }, index) => {
    const names = [...new Set(changes.map(({ nozzle }) => nozzle.label))].join(', ');
    return (
      <View key={shift.id} accessibilityRole="alert" style={styles.notice}>
        <Text style={styles.label}>{t('readings.due')}</Text>
        <Text style={styles.note}>{t('readings.dueFor', { names })}</Text>
        <Button
          title={t('readings.enter', { names })}
          variant={index === 0 && !secondary ? 'primary' : 'secondary'}
          onPress={() => onEnter(shift)}
        />
      </View>
    );
  });
}

/**
 * BR-SHF-05: what each affected nozzle's meter showed when the price changed. A reading entered before can
 * be put right by typing it again; the last one counts.
 */
export function PriceReadingsScreen({
  shift,
  changes,
  readAt,
  onSave,
  onBack,
}: {
  shift: ShiftState;
  /** Oldest first. */
  changes: readonly PriceChangeState[];
  /** Server-corrected time. */
  readAt: () => Date;
  /** Only the readings that were typed or changed. */
  onSave: (readings: { change: PriceChangeState; meter: string }[]) => Promise<unknown>;
  onBack: () => void;
}) {
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const meterOf = (change: PriceChangeState) => typed[keyOf(change)] ?? change.reading?.meter ?? '';

  /** The reading before this one on the same nozzle, when this one is below it and no reset explains it. */
  const below = (change: PriceChangeState): string | null => {
    const { nozzle } = change;
    if (shift.resets.some((reset) => reset.nozzleId === nozzle.id)) return null;
    const mine = changes.filter((each) => each.nozzle.id === nozzle.id);
    const before = mine.slice(0, mine.indexOf(change)).map(meterOf);
    const last = [shift.openingMeters[nozzle.id] ?? '', ...before]
      .filter((meter) => METER.test(meter))
      .pop();
    const meter = meterOf(change);
    if (!last || !METER.test(meter)) return null;
    return meterReadingToMl(meter)! < meterReadingToMl(last)! ? last : null;
  };
  const changed = changes.filter((change) => {
    const meter = meterOf(change);
    return (
      METER.test(meter) &&
      (!change.reading || meterReadingToMl(meter) !== meterReadingToMl(change.reading.meter))
    );
  });
  const ready =
    changed.length > 0 &&
    changes.every(
      (change) => (meterOf(change) === '' || METER.test(meterOf(change))) && !below(change),
    );

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave(changed.map((change) => ({ change, meter: meterOf(change) })));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  return (
    <Screen
      onBack={onBack}
      backDisabled={busy}
      scroll
      title={t('readings.title')}
      subtitle={t(changes.length > 0 ? 'readings.intro' : 'readings.none')}
      footer={
        changes.length > 0 ? (
          <Button
            title={t('readings.save')}
            busy={busy}
            disabled={!ready}
            onPress={() => void save()}
          />
        ) : undefined
      }
    >
      {changes.map((change) => {
        const meter = meterOf(change);
        const time = formatLagos(change.effectiveAt.toISOString());
        const last = below(change);
        const late = isLateReading({
          effectiveAt: change.effectiveAt,
          readAt: change.reading && !changed.includes(change) ? change.reading.readAt : readAt(),
        });
        return (
          <Card key={keyOf(change)}>
            <Text style={styles.cardTitle}>
              {t('readings.change', {
                product: change.nozzle.productName,
                price: formatNaira(change.priceKobo),
                time,
              })}
            </Text>
            <Field
              label={t('readings.meter', { nozzle: change.nozzle.label, time })}
              keyboardType="decimal-pad"
              maxLength={15}
              value={meter}
              onChangeText={(text) =>
                setTyped((current) => ({ ...current, [keyOf(change)]: text.trim() }))
              }
            />
            {meter !== '' && !METER.test(meter) ? (
              <ErrorText>{t('open.badMeter')}</ErrorText>
            ) : last ? (
              <ErrorText>{t('readings.down', { meter: last })}</ErrorText>
            ) : late ? (
              <Text style={styles.note}>{t('readings.late')}</Text>
            ) : null}
          </Card>
        );
      })}
      <ErrorText>{error}</ErrorText>
    </Screen>
  );
}
