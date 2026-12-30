import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { CashCount, ShiftClosingNozzle } from '@dip-ledger/contracts';
import {
  cashVarianceKobo,
  correctedTime,
  countedCashKobo,
  formatMeter,
  formatNaira,
  formatVolume,
  meterReadingToMl,
  NOTES_NAIRA,
  parseNaira,
  shiftMartCashKobo,
  varianceBand,
  type NozzleResult,
  type VarianceBand,
  type VarianceThresholds,
} from '@dip-ledger/domain';
import { t, type StringKey } from '../i18n';
import type { FuelPrices } from '../sync/local-sync';
import {
  closingTotals,
  hasLateReading,
  nonCashOf,
  type ClosingProblem,
  type NozzleState,
  type ShiftState,
} from '../sync/shifts';
import {
  Button,
  Card,
  colors,
  Difference,
  ErrorText,
  Field,
  Line,
  Notice,
  Screen,
  SectionHeading,
  Steps,
  styles,
  Switch,
} from '../ui';
import { formatLagos } from './NeedsAttentionScreen';
import { unitShort } from './SellScreen';
import type { ShopTakings } from '../till/shop-takings';
import type { CashExpenseTotals } from '../expenses/expense-store';

const NO_CASH_OUT: CashExpenseTotals = { approvedKobo: 0n, pendingKobo: 0n, rejectedKobo: 0n };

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
  /** EXP1-03: the approved expenses paid from the shift's cash, taken off the expected cash. */
  pettyCashKobo: bigint;
}

const METER = /^\d{1,12}(\.\d{1,2})?$/;
const BAND_TEXT = {
  automatic: 'close.automatic',
  manager: 'close.manager',
  owner: 'close.owner',
} as const;

/** NFR-16: the three short screens of a closing; a recount has the last two (SHF-12). */
type Step = 'meters' | 'cash' | 'check';
const TITLE: Record<Step, StringKey> = {
  meters: 'close.metersTitle',
  cash: 'close.cashTitle',
  check: 'close.review',
};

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
 * SHF-07, SHF-09, SHF-10: closing meters; then card and transfer totals where sales are not rung up,
 * and the cash by total or by note; then expected cash, declared cash and the difference before anything
 * is saved. For a shift sent back it takes the money only (SHF-12). What is typed is kept going back.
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
  martCashKobo: forecourtCashKobo = 0n,
  martCardKobo = 0n,
  martTransferKobo = 0n,
  expenses = NO_CASH_OUT,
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
  /** POS-12: the cash of the shift's forecourt mart sales, as this device knows it. */
  martCashKobo?: bigint;
  /** POS-12: its shop card and transfer sales; in totals mode the slip's totals include them. */
  martCardKobo?: bigint;
  martTransferKobo?: bigint;
  /** EXP1-03, EXP1-04: the shift's cash expenses as this device knows them. */
  expenses?: CashExpenseTotals;
}) {
  const last = shift.counts[shift.counts.length - 1] ?? null;
  const totalsMode = shift.mode === 'totals';
  const held = nozzles.filter((nozzle) => shift.nozzleIds.includes(nozzle.id));
  const steps: readonly Step[] = last ? ['cash', 'check'] : ['meters', 'cash', 'check'];
  const [step, setStep] = useState<Step>(steps[0]!);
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
  // POS-12: the slip's totals include the shop's sales; only the rest is the fuel's.
  const fuelPart = (text: string, shopKobo: bigint) => {
    const slip = parseNaira(text);
    return slip === null || slip < shopKobo ? null : slip - shopKobo;
  };
  const belowShop = (text: string, shopKobo: bigint) => {
    const slip = parseNaira(text);
    return slip !== null && slip < shopKobo;
  };
  const entered = totalsMode
    ? { cardKobo: fuelPart(card, martCardKobo), transferKobo: fuelPart(transfer, martTransferKobo) }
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

  const totalsOf = (nonCash: { cardKobo: bigint; transferKobo: bigint }) =>
    closingTotals(
      shift,
      nozzles,
      fuel.flatMap((product) => product.prices),
      stationId,
      meters,
      new Date(correctedTime(now(), clockOffsetMs)),
      nonCash,
    );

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
      const outcome = totalsOf(nonCash);
      if ('problem' in outcome) return { problem: outcome.problem };
      ({ expectedSalesKobo, nozzles: sold } = outcome.totals);
    }
    // POS-12: a recount too takes the forecourt cash this device knows now, as the server adds it up
    // again: a shop sale made before the first count may have reached the phone after it.
    const martCashKobo = forecourtCashKobo;
    // EXP1-03: approved expenses paid from the shift's cash are taken off; pending ones wait.
    const pettyCashKobo = expenses.approvedKobo;
    const expectedCashKobo =
      expectedSalesKobo - nonCash.cardKobo - nonCash.transferKobo + martCashKobo - pettyCashKobo;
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
        pettyCashKobo,
      },
    };
  };

  const go = (next: Step) => {
    setError(null);
    setStep(next);
  };

  /** A problem is always with the meters, so it shows on the meters step, with its button. */
  const refuse = (problem: ClosingProblem) => {
    setReview(null);
    setStep('meters');
    setError(problemText(problem));
    setNeedsReading(problem.code === 'INTERIM_READING_MISSING');
  };

  const metersDone = () => {
    // The meters alone decide whether the shift can close; the money does not change that.
    const outcome = totalsOf({ cardKobo: 0n, transferKobo: 0n });
    if ('problem' in outcome) return refuse(outcome.problem);
    setNeedsReading(false);
    go('cash');
  };

  const check = () => {
    const outcome = work();
    if (!outcome) return;
    if ('problem' in outcome) return refuse(outcome.problem);
    setNeedsReading(false);
    setReview(outcome);
    go('check');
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

  const at = steps.indexOf(step);
  const back = () => {
    if (at === 0) return onBack();
    if (step === 'check') setReview(null);
    go(steps[at - 1]!);
  };
  const subtitle = [shift.attendantName, held.map((nozzle) => nozzle.label).join(', ')]
    .filter(Boolean)
    .join(', ');

  const footer =
    step === 'meters' ? (
      <>
        <ErrorText>{error}</ErrorText>
        {needsReading ? <Button title={t('close.enterReadings')} onPress={onReadings} /> : null}
        <Button
          title={t('close.nextCash')}
          variant={needsReading ? 'secondary' : 'primary'}
          disabled={!metersReady}
          onPress={metersDone}
        />
      </>
    ) : step === 'cash' ? (
      <>
        <ErrorText>{error}</ErrorText>
        <Button title={t('close.nextCheck')} disabled={!ready} onPress={check} />
      </>
    ) : (
      <>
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
            setReview(null);
            go(steps[0]!);
          }}
        />
      </>
    );

  return (
    <Screen
      // Each step starts at its top, not where the last one was scrolled to.
      key={step}
      scroll
      onBack={back}
      backDisabled={busy}
      title={t(last && step !== 'check' ? 'close.recountTitle' : TITLE[step])}
      subtitle={subtitle || undefined}
      footer={footer}
    >
      <Steps count={steps.length} at={at} />
      {step === 'meters'
        ? held.map((nozzle) => {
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
                  {t('close.opened', { meter: formatMeter(shift.openingMeters[nozzle.id] ?? '') })}
                </Text>
                {typed !== '' && !METER.test(typed) ? (
                  <ErrorText>{t('open.badMeter')}</ErrorText>
                ) : down(nozzle) ? (
                  <ErrorText>{t('close.down', { nozzle: nozzle.label })}</ErrorText>
                ) : null}
              </View>
            );
          })
        : null}
      {step === 'cash' ? (
        <>
          {last?.decision ? (
            <Notice>
              <Text style={styles.label}>
                {t('close.recountWhy', { comment: last.decision.comment })}
              </Text>
            </Notice>
          ) : null}
          {totalsMode ? (
            <>
              <Field
                label={t('close.card')}
                keyboardType="decimal-pad"
                maxLength={16}
                value={card}
                onChangeText={setCard}
              />
              <ShopPart text={card} shopKobo={martCardKobo} below={belowShop(card, martCardKobo)} />
              <Field
                label={t('close.transfer')}
                keyboardType="decimal-pad"
                maxLength={16}
                value={transfer}
                onChangeText={setTransfer}
              />
              <ShopPart
                text={transfer}
                shopKobo={martTransferKobo}
                below={belowShop(transfer, martTransferKobo)}
              />
            </>
          ) : null}
          <Switch
            label={t('close.countBy')}
            options={[
              { value: 'total', title: t('close.oneTotal') },
              { value: 'notes', title: t('close.notes') },
            ]}
            value={byNotes ? 'notes' : 'total'}
            onChange={(value) => setByNotes(value === 'notes')}
          />
          {byNotes ? (
            <View>
              {NOTES_NAIRA.map((note) => {
                const typed = notes[note] ?? '';
                const name = formatNaira(BigInt(note) * 100n).replace('.00', '');
                return (
                  <View key={note} style={page.noteRow}>
                    <Text style={[styles.label, styles.labelFigures, page.noteName]}>₦{name}</Text>
                    <View style={page.noteField}>
                      <Field
                        label={t('close.note', { note: name })}
                        labelShown={false}
                        keyboardType="number-pad"
                        numeric
                        placeholder="0"
                        maxLength={6}
                        value={typed}
                        onChangeText={(text) =>
                          setNotes((current) => ({ ...current, [note]: text.trim() }))
                        }
                      />
                    </View>
                    <Text style={[styles.figure, page.noteSum]}>
                      {/^\d{1,6}$/.test(typed) && Number(typed) > 0
                        ? `₦${formatNaira(BigInt(note) * 100n * BigInt(typed))}`
                        : ''}
                    </Text>
                  </View>
                );
              })}
              <View style={page.noteRow}>
                <Text style={[styles.label, page.noteName]}>{t('close.coins')}</Text>
                <View style={page.noteField}>
                  <Field
                    label={t('close.coins')}
                    labelShown={false}
                    keyboardType="decimal-pad"
                    placeholder="0"
                    maxLength={12}
                    value={coins}
                    onChangeText={setCoins}
                  />
                </View>
                <Text style={[styles.figure, page.noteSum]}>
                  {coinsKobo !== null && coinsKobo > 0n ? `₦${formatNaira(coinsKobo)}` : ''}
                </Text>
              </View>
              {notesReadable ? null : <ErrorText>{t('close.badNotes')}</ErrorText>}
              {counted === null ? null : (
                <Line sum label={t('close.counted')} value={`₦${formatNaira(counted)}`} />
              )}
            </View>
          ) : (
            <Field
              label={t('close.cash')}
              keyboardType="decimal-pad"
              maxLength={16}
              value={cash}
              onChangeText={setCash}
            />
          )}
          {badAmount ? <ErrorText>{t('close.badAmount')}</ErrorText> : null}
        </>
      ) : null}
      {step === 'check' && review ? (
        <Figures
          {...review}
          shift={shift}
          held={held}
          shop={{ cashKobo: 0n, cardKobo: martCardKobo, transferKobo: martTransferKobo }}
          expenses={expenses}
        />
      ) : null}
    </Screen>
  );
}

/** SHF-08, SHF-09, SHF-10: the difference first, what each nozzle sold, then how the cash adds up. */
function Figures({
  count,
  sold,
  shift,
  held,
  shop,
  expenses,
}: {
  count: ShiftCount;
  sold: NozzleResult[];
  shift: ShiftState;
  held: readonly NozzleState[];
  shop?: ShopTakings;
  expenses: CashExpenseTotals;
}) {
  const last = shift.counts.at(-1) ?? null;
  const nonCash =
    count.cardKobo !== null && count.transferKobo !== null
      ? { cardKobo: count.cardKobo, transferKobo: count.transferKobo }
      : (last ?? nonCashOf(shift.sales));
  const naira = (kobo: bigint) => `₦${formatNaira(kobo)}`;
  const martCashKobo = shiftMartCashKobo({
    expectedSalesKobo: count.expectedSalesKobo,
    expectedCashKobo: count.expectedCashKobo,
    cardKobo: nonCash.cardKobo,
    transferKobo: nonCash.transferKobo,
    pettyCashKobo: count.pettyCashKobo,
  });
  return (
    <>
      <Card style={page.result}>
        <Difference varianceKobo={count.varianceKobo} large />
        <Text style={[styles.note, page.say]}>{t(BAND_TEXT[count.band])}</Text>
      </Card>
      {sold.length > 0 ? (
        <View>
          <SectionHeading>{t('close.soldBy')}</SectionHeading>
          {sold.map((result) => {
            const nozzle = held.find((each) => each.id === result.nozzleId);
            const unit = unitShort(nozzle?.unit ?? 'litre');
            const one = result.segments.length === 1 ? result.segments[0]! : null;
            return (
              <Line
                key={result.nozzleId}
                label={`${nozzle?.label ?? ''} · ${nozzle?.productName ?? ''}`}
                hintFigures
                hint={[
                  ...(one
                    ? [
                        t('close.at', {
                          litres: formatVolume(result.sold),
                          unit,
                          price: formatNaira(one.priceKobo),
                        }),
                      ]
                    : result.segments.map((segment) =>
                        t('close.segment', {
                          litres: formatVolume(segment.sold),
                          unit,
                          price: formatNaira(segment.priceKobo),
                          amount: formatNaira(segment.valueKobo),
                        }),
                      )),
                  result.returned > 0n
                    ? t('close.returned', { litres: formatVolume(result.returned), unit })
                    : '',
                ]}
                value={naira(result.valueKobo)}
              />
            );
          })}
          {hasLateReading(shift) ? <Text style={styles.note}>{t('close.late')}</Text> : null}
        </View>
      ) : null}
      <View>
        <Line label={t('cash.sales')} value={naira(count.expectedSalesKobo)} />
        <Line label={t('cash.card')} value={naira(nonCash.cardKobo)} />
        <Line label={t('cash.transfer')} value={naira(nonCash.transferKobo)} />
        {martCashKobo !== 0n ? <Line label={t('cash.mart')} value={naira(martCashKobo)} /> : null}
        {count.pettyCashKobo !== 0n ? (
          <Line label={t('cash.expenses')} value={`−${naira(count.pettyCashKobo)}`} />
        ) : null}
        <Line sum label={t('cash.expected')} value={naira(count.expectedCashKobo)} />
        <Line label={t('cash.declared')} value={naira(count.declaredCashKobo)} />
        {shop && shop.cardKobo !== 0n ? (
          <Line label={t('cash.martCard')} value={naira(shop.cardKobo)} />
        ) : null}
        {shop && shop.transferKobo !== 0n ? (
          <Line label={t('cash.martTransfer')} value={naira(shop.transferKobo)} />
        ) : null}
        {/* EXP1-03, EXP1-04: listed below the figures; they change nothing. */}
        {expenses.pendingKobo !== 0n ? (
          <Text style={styles.note}>
            {t('cash.pendingExpenses', { amount: formatNaira(expenses.pendingKobo) })}
          </Text>
        ) : null}
        {expenses.rejectedKobo !== 0n ? (
          <Text style={styles.note}>
            {t('cash.rejectedExpenses', { amount: formatNaira(expenses.rejectedKobo) })}
          </Text>
        ) : null}
      </View>
    </>
  );
}

/** POS-12: under a slip total, the shop's part of it; a total below the shop's sales is refused. */
function ShopPart({ text, shopKobo, below }: { text: string; shopKobo: bigint; below: boolean }) {
  if (shopKobo === 0n) return null;
  const amount = formatNaira(shopKobo);
  return (
    <Text style={styles.note} accessibilityLiveRegion={below ? 'polite' : undefined}>
      {below && text.trim() !== ''
        ? t('close.belowShop', { amount })
        : t('close.shopPart', { amount })}
    </Text>
  );
}

const page = StyleSheet.create({
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 5 },
  noteName: { width: 84 },
  noteField: { flex: 1 },
  noteSum: { width: 112, color: colors.ink },
  result: { gap: 8, backgroundColor: colors.paper },
  say: { color: colors.ink, fontSize: 16 },
});
