import { useState } from 'react';
import { Text, View } from 'react-native';
import { formatNaira, parseNaira } from '@dip-ledger/domain';
import { t } from '../i18n';
import { PhotoField, usePhotoCamera } from '../photos/PhotoCamera';
import type { TakenPhoto } from '../photos/photo-store';
import type { CardReport } from '../sync/reports';
import {
  Button,
  Card,
  colors,
  Difference,
  ErrorText,
  Field,
  FigureRow,
  Line as FigureLine,
  SectionHeading,
  styles,
} from '../ui';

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

/** SHF-13: saves a terminal's total, with the slip's photo (NFR-22) to queue after it, if one was taken. */
export type EnterTerminal = (
  label: string,
  totalKobo: bigint,
  photo?: TakenPhoto | null,
) => Promise<unknown>;

/**
 * SHF-13, BR-SHF-09 (station redesign, Card terminals): the terminals' end-of-day totals against the card
 * sales, apart from the cash, in a card. "Enter a terminal total" opens the form in the card; without
 * `onEnter` (an older day, for reading) there is none.
 */
export function CardTerminals({
  card,
  onEnter,
  note,
}: {
  card: CardReport;
  onEnter?: EnterTerminal;
  /** Under the figures, such as when to enter a total here and when in a shift. */
  note?: string;
}) {
  const [entering, setEntering] = useState(false);
  const [label, setLabel] = useState('');
  const [total, setTotal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<TakenPhoto | null>(null);
  const Camera = usePhotoCamera();
  const kobo = parseNaira(total);
  const right = kobo !== null && kobo >= 0n;

  const save = async () => {
    if (!onEnter || !right || !label.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onEnter(label.trim(), kobo, photo);
      setLabel('');
      setTotal('');
      setPhoto(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
    }
    setBusy(false);
  };

  return (
    <Card style={{ gap: 4 }}>
      <SectionHeading>{t('card.title')}</SectionHeading>
      {card.inShifts ? (
        <Text style={styles.note}>{t('card.inShifts')}</Text>
      ) : (
        <Line label={t('card.sales')} value={`₦${formatNaira(card.cardSalesKobo)}`} />
      )}
      {card.terminals.map((terminal) => (
        <Line
          key={terminal.label}
          label={t('card.terminalTotal', { label: terminal.label })}
          value={`₦${formatNaira(terminal.totalKobo)}`}
        />
      ))}
      {card.inShifts ? null : card.differenceKobo === null ? (
        <Text style={[styles.note, { marginTop: 8 }]}>{cardText(card)}</Text>
      ) : (
        <FigureLine
          sum
          label={t('report.cardDifference')}
          hint={cardText(card)}
          value={<Difference varianceKobo={card.differenceKobo} />}
        />
      )}
      {!card.inShifts && basisText(card) ? (
        <Text style={styles.note}>{basisText(card)}</Text>
      ) : null}
      {card.alert ? (
        <Text style={[styles.note, { color: colors.over }]}>{t('card.alert')}</Text>
      ) : null}
      {note ? <Text style={styles.note}>{note}</Text> : null}
      {onEnter && !entering ? (
        <View style={{ marginTop: 8 }}>
          <Button title={t('card.enter')} variant="secondary" onPress={() => setEntering(true)} />
        </View>
      ) : null}
      {onEnter && entering ? (
        <View style={{ gap: 8, marginTop: 8 }}>
          <Field label={t('card.terminal')} maxLength={40} value={label} onChangeText={setLabel} />
          <Field
            label={t('card.total')}
            keyboardType="decimal-pad"
            value={total}
            onChangeText={setTotal}
          />
          {Camera ? (
            <PhotoField
              label={t('photo.slip')}
              photo={photo}
              onChange={setPhoto}
              Camera={Camera}
              disabled={busy}
            />
          ) : null}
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
      ) : null}
    </Card>
  );
}

/** A figure with its name, read out as one, the figure right-aligned in IBM Plex Mono. */
export function Line({ label, value }: { label: string; value: string }) {
  return <FigureRow label={label} value={value} />;
}
