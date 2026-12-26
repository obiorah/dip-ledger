import { useState } from 'react';
import { Text } from 'react-native';
import { formatQuantity, parseQuantity } from '@dip-ledger/domain';
import { t } from '../i18n';
import type { NozzleState, PumpTestState, ShiftState } from '../sync/shifts';
import {
  Button,
  Card,
  Choices,
  ErrorText,
  Field,
  PrivateField,
  Screen,
  SectionHeading,
  styles,
} from '../ui';
import { formatLagos } from './NeedsAttentionScreen';
import { unitName } from './SellScreen';

export interface NewPumpTest {
  shiftId: string;
  nozzleId: string;
  dispensedMilli: bigint;
  returnedMilli: bigint;
  /** SHF-08 (ADR 0007 item 7): someone else of the station's staff, by staff number. */
  witnessStaffNumber: string;
}

/** SHF-08: fuel pumped to test a nozzle and poured back, with who saw it. What went back is not sold. */
export function PumpTestsScreen({
  shifts,
  nozzles,
  onTest,
  onTakeBack,
  onBack,
}: {
  /** The station's open shifts. */
  shifts: readonly ShiftState[];
  nozzles: readonly NozzleState[];
  onTest: (test: NewPumpTest) => Promise<unknown>;
  onTakeBack: (test: PumpTestState, reason: string) => Promise<unknown>;
  onBack: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [dispensed, setDispensed] = useState('');
  const [returned, setReturned] = useState('');
  const [witness, setWitness] = useState('');
  const [taking, setTaking] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const held = nozzles.filter((nozzle) =>
    shifts.some((shift) => shift.nozzleIds.includes(nozzle.id)),
  );
  const nozzle = held.find((each) => each.id === picked) ?? null;
  const shift = shifts.find((each) => nozzle && each.nozzleIds.includes(nozzle.id));
  const pumped = parseQuantity(dispensed);
  const back = parseQuantity(returned);
  const unreadable =
    (dispensed.trim() !== '' && pumped === null) || (returned.trim() !== '' && back === null);
  const tooMuch = pumped !== null && back !== null && back > pumped;
  const ready =
    shift !== undefined &&
    pumped !== null &&
    pumped > 0n &&
    back !== null &&
    !tooMuch &&
    witness.trim() !== '';

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      await work();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
    }
    setBusy(false);
  };
  const save = () =>
    attempt(async () => {
      if (!nozzle || !shift || pumped === null || back === null) return;
      await onTest({
        shiftId: shift.id,
        nozzleId: nozzle.id,
        dispensedMilli: pumped,
        returnedMilli: back,
        witnessStaffNumber: witness.trim(),
      });
      setSaved(
        t('tests.saved', {
          nozzle: nozzle.label,
          litres: formatQuantity(pumped),
          unit: unitName(nozzle.unit),
        }),
      );
      setPicked(null);
      setDispensed('');
      setReturned('');
      setWitness('');
    });
  const takeBack = (test: PumpTestState) =>
    attempt(async () => {
      await onTakeBack(test, reason.trim());
      setTaking(null);
      setReason('');
    });

  const tests = shifts
    .flatMap((each) => each.tests)
    .sort((a, b) => b.at.getTime() - a.at.getTime());

  return (
    <Screen
      onBack={onBack}
      backDisabled={busy}
      scroll
      title={t('tests.title')}
      subtitle={held.length === 0 ? t('tests.noShift') : undefined}
      footer={
        held.length === 0 ? undefined : (
          <Button
            title={t('tests.save')}
            busy={busy && taking === null}
            disabled={!ready || busy}
            onPress={() => void save()}
          />
        )
      }
    >
      {saved ? <Text style={styles.note}>{saved}</Text> : null}
      {held.length === 0 ? null : (
        <>
          <Choices
            label={t('tests.nozzle')}
            options={held.map((each) => ({
              value: each.id,
              title: each.label,
              hint: each.productName,
            }))}
            value={picked}
            onChange={setPicked}
          />
          <Field
            label={t('tests.dispensed')}
            keyboardType="decimal-pad"
            maxLength={12}
            value={dispensed}
            onChangeText={setDispensed}
          />
          <Field
            label={t('tests.returned')}
            keyboardType="decimal-pad"
            maxLength={12}
            value={returned}
            onChangeText={setReturned}
          />
          {unreadable ? (
            <ErrorText>{t('tests.badLitres')}</ErrorText>
          ) : tooMuch ? (
            <ErrorText>{t('tests.tooMuch')}</ErrorText>
          ) : null}
          <PrivateField
            label={t('tests.witness')}
            accessibilityHint={t('tests.witnessHint')}
            keyboardType="number-pad"
            maxLength={20}
            value={witness}
            onChangeText={setWitness}
          />
          <Text style={styles.note}>{t('tests.witnessHint')}</Text>
        </>
      )}
      <ErrorText>{error}</ErrorText>
      {tests.length > 0 ? <SectionHeading>{t('tests.list')}</SectionHeading> : null}
      {tests.map((test) => {
        const tested = nozzles.find((each) => each.id === test.nozzleId);
        const litres = formatQuantity(test.dispensedMilli);
        const unit = unitName(tested?.unit ?? 'litre');
        return (
          <Card key={test.id}>
            <Text style={styles.cardTitle}>{tested?.label ?? ''}</Text>
            <Text style={styles.note}>
              {t('tests.line', {
                litres,
                unit,
                returned: formatQuantity(test.returnedMilli),
                time: formatLagos(test.at.toISOString()),
              })}
            </Text>
            <Text style={styles.note}>{t('tests.witnessed', { witness: test.witness })}</Text>
            {test.takenBack ? (
              <Text style={styles.note}>{t('tests.takenBack')}</Text>
            ) : taking === test.id ? (
              <>
                <Field
                  label={t('tests.why')}
                  maxLength={300}
                  value={reason}
                  onChangeText={setReason}
                />
                <Button
                  title={t('tests.confirmTakeBack')}
                  variant="destructive"
                  busy={busy}
                  disabled={!reason.trim()}
                  onPress={() => void takeBack(test)}
                />
                <Button
                  title={t('common.cancel')}
                  variant="secondary"
                  disabled={busy}
                  onPress={() => setTaking(null)}
                />
              </>
            ) : (
              <Button
                title={t('tests.takeBack', { nozzle: tested?.label ?? '', litres, unit })}
                variant="secondary"
                disabled={busy}
                onPress={() => {
                  setReason('');
                  setTaking(test.id);
                }}
              />
            )}
          </Card>
        );
      })}
    </Screen>
  );
}
