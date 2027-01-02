import { useState } from 'react';
import { Text, View } from 'react-native';
import { formatNaira, parseNaira, terminalTotalToReplace } from '@dip-ledger/domain';
import { t } from '../i18n';
import { PhotoField, usePhotoCamera } from '../photos/PhotoCamera';
import type { TakenPhoto } from '../photos/photo-store';
import type { CardReport, TerminalChangeShown } from '../sync/reports';
import { formatLagosTime } from './NeedsAttentionScreen';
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

/** ADR 0038: a total that replaced another, with the one before, when, who and why. */
export function changeText(change: TerminalChangeShown): string {
  const figures = {
    when: formatLagosTime(change.at),
    before: formatNaira(change.beforeKobo),
    after: formatNaira(change.totalKobo),
  };
  return [
    change.byName
      ? t('card.changedBy', { ...figures, name: change.byName })
      : t('card.changed', figures),
    change.reason ? t('card.changeReason', { reason: change.reason }) : t('card.noReason'),
    ...(change.late ? [t('card.late')] : []),
  ].join(' ');
}

/** SHF-13: saves a terminal's total, with the slip's photo (NFR-22) to queue after it, if one was taken. */
export type EnterTerminal = (
  label: string,
  totalKobo: bigint,
  photo?: TakenPhoto | null,
  /** ADR 0038: needed when it replaces an earlier total. */
  reason?: string | null,
) => Promise<unknown>;

/**
 * SHF-13, BR-SHF-09 (station redesign, Card terminals): the terminals' end-of-day totals against the card
 * sales, apart from the cash, in a card. "Enter a terminal total" opens the form in the card; without
 * `onEnter` (an older day, for reading) there is none.
 */
export function CardTerminals({
  card,
  onEnter,
  mayReplace = true,
  note,
  tillOf,
}: {
  card: CardReport;
  /** PRD-GAPS No. 112: on a shop till's card, its cashier. */
  tillOf?: string;
  onEnter?: EnterTerminal;
  /** ADR 0038: false once the trading day has ended, except for an owner. */
  mayReplace?: boolean;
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
  const [reason, setReason] = useState('');
  const right = kobo !== null && kobo >= 0n;
  const standing = label.trim() ? terminalTotalToReplace(card.terminals, label) : null;
  const replaces = right && standing !== null && standing.totalKobo !== kobo;
  const ready = right && label.trim() !== '' && (!replaces || (mayReplace && reason.trim() !== ''));

  const tillInDay = tillOf !== undefined && card.basis === 'day';
  const basis = tillOf
    ? tillInDay
      ? t('card.tillInDay')
      : null
    : card.inShifts
      ? null
      : basisText(card);

  const save = async () => {
    if (!onEnter || !ready) return;
    setBusy(true);
    setError(null);
    try {
      await onEnter(label.trim(), kobo, photo, replaces ? reason.trim() : null);
      setReason('');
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
      <SectionHeading>
        {tillOf ? t('card.tillTitle', { name: tillOf }) : t('card.title')}
      </SectionHeading>
      {card.inShifts ? (
        <Text style={styles.note}>{t('card.inShifts')}</Text>
      ) : (
        <Line label={t('card.sales')} value={`₦${formatNaira(card.cardSalesKobo)}`} />
      )}
      {card.terminals.map((terminal) => (
        <View key={terminal.label}>
          <Line
            label={t('card.terminalTotal', { label: terminal.label })}
            value={`₦${formatNaira(terminal.totalKobo)}`}
          />
          {(terminal.changes ?? []).map((change, index) => (
            <Text key={index} style={styles.note}>
              {`${t('card.corrected')} ${changeText(change)}`}
            </Text>
          ))}
        </View>
      ))}
      {card.inShifts || tillInDay ? null : card.differenceKobo === null ? (
        <Text style={[styles.note, { marginTop: 8 }]}>{cardText(card)}</Text>
      ) : (
        <FigureLine
          sum
          label={t('report.cardDifference')}
          hint={cardText(card)}
          value={<Difference varianceKobo={card.differenceKobo} />}
        />
      )}
      {basis ? <Text style={styles.note}>{basis}</Text> : null}
      {card.withShop ? <Text style={styles.note}>{t('card.withShop')}</Text> : null}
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
          {replaces && mayReplace ? (
            <Field
              label={t('card.reason')}
              maxLength={300}
              value={reason}
              onChangeText={setReason}
            />
          ) : null}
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
            disabled={!ready}
            onPress={() => void save()}
          />
          {card.terminals.length > 0 ? (
            <Text style={styles.note}>{t(mayReplace ? 'card.correct' : 'card.ownerOnly')}</Text>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

/** A figure with its name, read out as one, the figure right-aligned in IBM Plex Mono. */
export function Line({ label, value }: { label: string; value: string }) {
  return <FigureRow label={label} value={value} />;
}
