import { useState } from 'react';
import { Text, View } from 'react-native';
import type { VarianceDecisionInput } from '@dip-ledger/contracts';
import { formatQuantity } from '@dip-ledger/domain';
import { t } from '../i18n';
import { hasLateReading, testedMilli, type ShiftState, type varianceStep } from '../sync/shifts';
import { Button, ErrorText, Field, Screen, styles } from '../ui';
import { CashFigures } from './CashFigures';
import { unitName } from './SellScreen';

/** SHF-11, SHF-12: a cash difference that needs a decision, with every count so far. */
export function VarianceScreen({
  shift,
  step,
  onDecide,
  onRecount,
  onBack,
}: {
  shift: ShiftState;
  step: ReturnType<typeof varianceStep>;
  onDecide: (
    declarationId: string,
    decision: VarianceDecisionInput['decision'],
    comment: string,
  ) => Promise<unknown>;
  onRecount: () => void;
  onBack: () => void;
}) {
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const last = shift.counts[shift.counts.length - 1];

  const decide = async (decision: VarianceDecisionInput['decision']) => {
    if (!last) return;
    setBusy(true);
    setError(null);
    try {
      await onDecide(last.id, decision, comment.trim());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
    }
    setBusy(false);
  };

  return (
    <Screen scroll title={t('variance.title')} subtitle={shift.attendantName ?? undefined}>
      {shift.counts.map((count, index) => (
        <View key={count.id} style={{ gap: 8 }}>
          {shift.counts.length > 1 ? (
            <Text style={styles.label}>{t('variance.count', { number: index + 1 })}</Text>
          ) : null}
          <CashFigures count={count} />
          {count.decision && !count.decision.approved ? (
            <Text style={styles.note}>
              {t('variance.rejected', { comment: count.decision.comment })}
            </Text>
          ) : null}
        </View>
      ))}
      {testedMilli(shift) > 0n ? (
        <Text style={styles.note}>
          {t('close.returned', {
            litres: formatQuantity(testedMilli(shift)),
            unit: unitName('litre'),
          })}
        </Text>
      ) : null}
      {hasLateReading(shift) ? <Text style={styles.note}>{t('close.late')}</Text> : null}
      {step === 'decide' ? (
        <>
          <Field
            label={t('variance.comment')}
            maxLength={300}
            value={comment}
            onChangeText={setComment}
          />
          <ErrorText>{error}</ErrorText>
          <Button
            title={t('variance.approve')}
            busy={busy}
            disabled={!comment.trim()}
            onPress={() => void decide('approve')}
          />
          <Button
            title={t('variance.reject')}
            variant="secondary"
            disabled={busy || !comment.trim()}
            onPress={() => void decide('reject')}
          />
        </>
      ) : step === 'recount' ? (
        <Button title={t('variance.recount')} onPress={onRecount} />
      ) : (
        <Text style={styles.note}>
          {t(step === 'owner' ? 'variance.owner' : 'variance.someoneElse')}
        </Text>
      )}
      <Button title={t('common.back')} variant="secondary" disabled={busy} onPress={onBack} />
    </Screen>
  );
}
