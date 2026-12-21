import { useState } from 'react';
import { Text, View } from 'react-native';
import { formatNaira, parseNaira } from '@dip-ledger/domain';
import { t } from '../i18n';
import type { CardReport } from '../sync/reports';
import { Button, colors, ErrorText, Field, styles } from '../ui';

/** BR-SHF-09 in words: above zero, the terminals took more than the sales say. */
export function cardText({ differenceKobo }: Pick<CardReport, 'differenceKobo'>): string {
  if (differenceKobo === null) return t('card.notEntered');
  if (differenceKobo === 0n) return t('card.exact');
  return differenceKobo > 0n
    ? t('card.over', { amount: formatNaira(differenceKobo) })
    : t('card.under', { amount: formatNaira(-differenceKobo) });
}

/** BR-SHF-09 (ADR 0007 item 9): which terminal totals the card difference comes from. */
export function basisText({
  basis,
  differenceKobo,
}: Pick<CardReport, 'basis' | 'differenceKobo'>): string | null {
  if (basis === 'day') return t(differenceKobo === null ? 'card.inDay' : 'card.fromDay');
  return basis === 'shift' ? t('card.fromShift') : null;
}

/** SHF-13: the card terminals' end-of-day totals against the card sales, apart from the cash. */
export function CardTerminals({
  card,
  onEnter,
}: {
  card: CardReport;
  onEnter: (label: string, totalKobo: bigint) => Promise<unknown>;
}) {
  const [label, setLabel] = useState('');
  const [total, setTotal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const kobo = parseNaira(total);
  const right = kobo !== null && kobo >= 0n;

  const save = async () => {
    if (!right || !label.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onEnter(label.trim(), kobo);
      setLabel('');
      setTotal('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
    }
    setBusy(false);
  };

  return (
    <View style={{ gap: 8 }}>
      <Text style={[styles.label, { fontSize: 18 }]}>{t('card.title')}</Text>
      {card.terminals.map((terminal) => (
        <Line
          key={terminal.label}
          label={terminal.label}
          value={`₦${formatNaira(terminal.totalKobo)}`}
        />
      ))}
      <Line label={t('card.sales')} value={`₦${formatNaira(card.cardSalesKobo)}`} />
      <Text style={[styles.label, card.alert && { color: colors.danger }]}>{cardText(card)}</Text>
      {basisText(card) ? <Text style={styles.note}>{basisText(card)}</Text> : null}
      {card.alert ? <Text style={styles.note}>{t('card.alert')}</Text> : null}
      <Field label={t('card.terminal')} maxLength={40} value={label} onChangeText={setLabel} />
      <Field
        label={t('card.total')}
        keyboardType="decimal-pad"
        value={total}
        onChangeText={setTotal}
      />
      <ErrorText>{total.trim() && !right ? t('card.amount') : error}</ErrorText>
      <Button
        title={t('card.save')}
        variant="secondary"
        busy={busy}
        disabled={!right || !label.trim()}
        onPress={() => void save()}
      />
      {card.terminals.length > 0 ? <Text style={styles.note}>{t('card.correct')}</Text> : null}
    </View>
  );
}

/** A figure with its name, read out as one. */
export function Line({ label, value }: { label: string; value: string }) {
  return (
    <View
      accessible
      style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}
    >
      <Text style={styles.note}>{label}</Text>
      <Text style={styles.label}>{value}</Text>
    </View>
  );
}
