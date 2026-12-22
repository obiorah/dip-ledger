import { useState } from 'react';
import { Text, View } from 'react-native';
import type { CashCount, ShiftClosingNozzle } from '@dip-ledger/contracts';
import {
  cashVarianceKobo,
  correctedTime,
  countedCashKobo,
  formatNaira,
  formatQuantity,
  meterReadingToMl,
  NOTES_NAIRA,
  parseNaira,
  varianceBand,
  type NozzleResult,
  type VarianceBand,
  type VarianceThresholds,
} from '@dip-ledger/domain';
import { t } from '../i18n';
import type { FuelPrices } from '../sync/local-sync';
import {
  closingTotals,
  hasLateReading,
  nonCashOf,
  type ClosingProblem,
  type NozzleState,
  type ShiftState,
} from '../sync/shifts';
import { Button, ErrorText, Field, Screen, styles } from '../ui';
import { CashFigures } from './CashFigures';
import { formatLagos } from './NeedsAttentionScreen';
import { unitName } from './SellScreen';

/** What the person agreed to. Card and transfer are null when the shift's sales say them. */
export interface ShiftCount {
  /** Null for a recount: only the money is counted again (SHF-12). */
  closingMeters: ShiftClosingNozzle[] | null;
  cashCount: CashCount | null;
  cardKobo: bigint | null;
  transferKobo: bigint | null;
  expectedSalesKobo: bigint;
  expectedCashKobo: bigint;
  declaredCashKobo: bigint;
  varianceKobo: bigint;
  band: VarianceBand;
}

const METER = /^\d{1,12}(\.\d{1,2})?$/;
const BAND_TEXT = {
  automatic: 'close.automatic',
  manager: 'close.manager',
  owner: 'close.owner',
} as const;

function problemText(problem: ClosingProblem): string {
  const { nozzle } = problem;
  switch (problem.code) {
    case 'METER_WENT_DOWN':
      return t('close.down', { nozzle });
    case 'TESTS_ABOVE_METER':
      return t('close.testsAbove', { nozzle });
    case 'NO_PRICE':
      return t('close.noPrice', { nozzle });
    case 'NOT_HERE':
      return t('close.notHere', { nozzle });
    case 'INTERIM_READING_MISSING':
      return t('close.interim', { nozzle, time: formatLagos(problem.at.toISOString()) });
  }
}

/**
 * SHF-07, SHF-09, SHF-10: closing meters, card and transfer totals where sales are not rung up, the cash
 * by total or by note, then expected cash, declared cash and the difference before anything is saved.
 * For a shift sent back it takes the money only (SHF-12).
 */
export function CloseShiftScreen({
  shift,
  nozzles,
  fuel,
  stationId,
  limits,
  clockOffsetMs,
  onSubmit,
  onReadings,
  onBack,
  now = Date.now,
}: {
  shift: ShiftState;
  nozzles: readonly NozzleState[];
  fuel: readonly FuelPrices[];
  stationId: string;
  limits: VarianceThresholds;
  clockOffsetMs: number | null;
  onSubmit: (count: ShiftCount) => Promise<unknown>;
  /** BR-SHF-05: the price changed while this screen was open. */
  onReadings: () => void;
  onBack: () => void;
  now?: () => number;
}) {
  const last = shift.counts[shift.counts.length - 1] ?? null;
  const totalsMode = shift.mode === 'totals';
  const held = nozzles.filter((nozzle) => shift.nozzleIds.includes(nozzle.id));
  const [meters, setMeters] = useState<Readonly<Record<string, string>>>({});
  const [card, setCard] = useState('');
  const [transfer, setTransfer] = useState('');
  const [byNotes, setByNotes] = useState(false);
  const [cash, setCash] = useState('');
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({});
  const [coins, setCoins] = useState('');
  const [review, setReview] = useState<{ count: ShiftCount; sold: NozzleResult[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsReading, setNeedsReading] = useState(false);

  // An empty box in a count by notes is none of them; a total must be typed, even when it is 0.
  const coinsKobo = coins.trim() ? parseNaira(coins) : 0n;
  const notesReadable = Object.values(notes).every((text) => /^\d{0,6}$/.test(text));
  const noteCounts = Object.fromEntries(
    NOTES_NAIRA.map((note) => [note, Number(notes[note] || 0)] as const).filter(([, n]) => n > 0),
  );
  const counted =
    notesReadable && coinsKobo !== null ? countedCashKobo(noteCounts, coinsKobo) : null;
  const anyNotes = coins.trim() !== '' || Object.values(notes).some((text) => text !== '');
  const declaredCashKobo = byNotes ? (anyNotes ? counted : null) : parseNaira(cash);
  const entered = totalsMode
    ? { cardKobo: parseNaira(card), transferKobo: parseNaira(transfer) }
    : null;
  const metersReady = last !== null || held.every((nozzle) => METER.test(meters[nozzle.id] ?? ''));
  const badAmount = [card, transfer, ...(byNotes ? [coins] : [cash])].some(
    (text) => text.trim() !== '' && parseNaira(text) === null,
  );
  const ready =
    metersReady &&
    !badAmount &&
    declaredCashKobo !== null &&
    (!entered || (entered.cardKobo !== null && entered.transferKobo !== null));

  const down = (nozzle: NozzleState) => {
    // SHF-09, SET-05: a replaced meter starts again; the totals still check it.
    if (shift.resets.some((reset) => reset.nozzleId === nozzle.id)) return false;
    const [from, to] = [shift.openingMeters[nozzle.id] ?? '', meters[nozzle.id] ?? ''].map(
      (text) => (METER.test(text) ? meterReadingToMl(text) : null),
    );
    return from != null && to != null && to < from;
  };

  const work = ():
    { count: ShiftCount; sold: NozzleResult[] } | { problem: ClosingProblem } | null => {
    if (!ready || declaredCashKobo === null) return null;
    const nonCash = entered
      ? { cardKobo: entered.cardKobo!, transferKobo: entered.transferKobo! }
      : (last ?? nonCashOf(shift.sales));
    let expectedSalesKobo: bigint;
    let sold: NozzleResult[] = [];
    if (last) expectedSalesKobo = last.expectedSalesKobo;
    else {
      const outcome = closingTotals(
        shift,
        nozzles,
        fuel.flatMap((product) => product.prices),
        stationId,
        meters,
        new Date(correctedTime(now(), clockOffsetMs)),
        nonCash,
      );
      if ('problem' in outcome) return { problem: outcome.problem };
      ({ expectedSalesKobo, nozzles: sold } = outcome.totals);
    }
    const expectedCashKobo = expectedSalesKobo - nonCash.cardKobo - nonCash.transferKobo;
    const varianceKobo = cashVarianceKobo(declaredCashKobo, expectedCashKobo);
    return {
      sold,
      count: {
        closingMeters: last
          ? null
          : held.map((nozzle) => ({ nozzle_id: nozzle.id, closing_meter: meters[nozzle.id]! })),
        cashCount: byNotes ? { notes: noteCounts, coins_kobo: coinsKobo!.toString() } : null,
        cardKobo: entered?.cardKobo ?? null,
        transferKobo: entered?.transferKobo ?? null,
        expectedSalesKobo,
        expectedCashKobo,
        declaredCashKobo,
        varianceKobo,
        band: varianceBand(varianceKobo, limits),
      },
    };
  };

  const refuse = (problem: ClosingProblem) => {
    setReview(null);
    setError(problemText(problem));
    setNeedsReading(problem.code === 'INTERIM_READING_MISSING');
  };

  const check = () => {
    const outcome = work();
    if (!outcome) return;
    if ('problem' in outcome) return refuse(outcome.problem);
    setNeedsReading(false);
    setError(null);
    setReview(outcome);
  };

  const submit = async () => {
    // A sale may have arrived, or a price changed, while the figures were being read.
    const outcome = work();
    if (!outcome || !review) return;
    if ('problem' in outcome) return refuse(outcome.problem);
    if (
      outcome.count.expectedCashKobo !== review.count.expectedCashKobo ||
      outcome.count.band !== review.count.band
    ) {
      setReview(outcome);
      setError(t('close.moved'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(outcome.count);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
      setBusy(false);
    }
  };

  const title = t(last ? 'close.recountTitle' : 'close.title');
  if (review) {
    const { count, sold } = review;
    const shownNonCash =
      count.cardKobo !== null && count.transferKobo !== null
        ? { cardKobo: count.cardKobo, transferKobo: count.transferKobo }
        : (last ?? nonCashOf(shift.sales));
    return (
      <Screen scroll title={t('close.review')} subtitle={shift.attendantName ?? undefined}>
        {sold.map((result) => {
          const nozzle = held.find((each) => each.id === result.nozzleId);
          const unit = unitName(nozzle?.unit ?? 'litre');
          return (
            <View key={result.nozzleId} style={{ gap: 2 }}>
              <Text style={styles.note}>
                {t('close.sold', {
                  nozzle: nozzle?.label ?? '',
                  litres: formatQuantity(result.sold),
                  unit,
                  amount: formatNaira(result.valueKobo),
                })}
              </Text>
              {result.segments.length > 1
                ? result.segments.map((segment) => (
                    <Text key={segment.from.getTime()} style={styles.note}>
                      {t('close.segment', {
                        litres: formatQuantity(segment.sold),
                        unit,
                        price: formatNaira(segment.priceKobo),
                        amount: formatNaira(segment.valueKobo),
                      })}
                    </Text>
                  ))
                : null}
              {result.returned > 0n ? (
                <Text style={styles.note}>
                  {t('close.returned', { litres: formatQuantity(result.returned), unit })}
                </Text>
              ) : null}
            </View>
          );
        })}
        {sold.length > 0 && hasLateReading(shift) ? (
          <Text style={styles.note}>{t('close.late')}</Text>
        ) : null}
        <CashFigures
          count={{
            ...count,
            cardKobo: shownNonCash.cardKobo,
            transferKobo: shownNonCash.transferKobo,
          }}
        />
        <Text style={styles.note}>{t(BAND_TEXT[count.band])}</Text>
        <ErrorText>{error}</ErrorText>
        <Button
          title={t(last ? 'close.submitRecount' : 'close.submit')}
          busy={busy}
          onPress={() => void submit()}
        />
        <Button
          title={t('close.change')}
          variant="secondary"
          disabled={busy}
          onPress={() => {
            setError(null);
            setReview(null);
          }}
        />
      </Screen>
    );
  }

  return (
    <Screen scroll title={title} subtitle={shift.attendantName ?? undefined}>
      {last?.decision ? (
        <Text style={styles.note}>{t('close.recountWhy', { comment: last.decision.comment })}</Text>
      ) : null}
      {last
        ? null
        : held.map((nozzle) => {
            const typed = meters[nozzle.id] ?? '';
            return (
              <View key={nozzle.id} style={{ gap: 8 }}>
                <Field
                  label={t('close.meter', { nozzle: nozzle.label })}
                  keyboardType="decimal-pad"
                  maxLength={15}
                  value={typed}
                  onChangeText={(text) =>
                    setMeters((current) => ({ ...current, [nozzle.id]: text.trim() }))
                  }
                />
                <Text style={[styles.note, styles.noteFigures]}>
                  {t('close.opened', { meter: shift.openingMeters[nozzle.id] ?? '' })}
                </Text>
                {typed !== '' && !METER.test(typed) ? (
                  <ErrorText>{t('open.badMeter')}</ErrorText>
                ) : down(nozzle) ? (
                  <ErrorText>{t('close.down', { nozzle: nozzle.label })}</ErrorText>
                ) : null}
              </View>
            );
          })}
      {totalsMode ? (
        <>
          <Field
            label={t('close.card')}
            keyboardType="decimal-pad"
            maxLength={16}
            value={card}
            onChangeText={setCard}
          />
          <Field
            label={t('close.transfer')}
            keyboardType="decimal-pad"
            maxLength={16}
            value={transfer}
            onChangeText={setTransfer}
          />
        </>
      ) : null}
      {byNotes ? (
        <>
          {NOTES_NAIRA.map((note) => (
            <Field
              key={note}
              label={t('close.note', { note: formatNaira(BigInt(note) * 100n).replace('.00', '') })}
              keyboardType="number-pad"
              maxLength={6}
              value={notes[note] ?? ''}
              onChangeText={(text) => setNotes((current) => ({ ...current, [note]: text.trim() }))}
            />
          ))}
          <Field
            label={t('close.coins')}
            keyboardType="decimal-pad"
            maxLength={12}
            value={coins}
            onChangeText={setCoins}
          />
          {notesReadable ? null : <ErrorText>{t('close.badNotes')}</ErrorText>}
          {counted === null ? null : (
            <Text style={styles.label}>{t('close.counted', { amount: formatNaira(counted) })}</Text>
          )}
        </>
      ) : (
        <Field
          label={t('close.cash')}
          keyboardType="decimal-pad"
          maxLength={16}
          value={cash}
          onChangeText={setCash}
        />
      )}
      <Button
        title={t(byNotes ? 'close.byTotal' : 'close.byNotes')}
        variant="secondary"
        onPress={() => setByNotes(!byNotes)}
      />
      {badAmount ? <ErrorText>{t('close.badAmount')}</ErrorText> : null}
      <ErrorText>{error}</ErrorText>
      {needsReading ? <Button title={t('close.enterReadings')} onPress={onReadings} /> : null}
      <Button
        title={t('close.review')}
        variant={needsReading ? 'secondary' : 'primary'}
        disabled={!ready}
        onPress={check}
      />
      <Button title={t('common.back')} variant="secondary" onPress={onBack} />
    </Screen>
  );
}
