import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { VarianceDecisionInput } from '@dip-ledger/contracts';
import { formatMeter, formatNaira, formatVolume } from '@dip-ledger/domain';
import { t } from '../i18n';
import type { EnterTerminal } from './CardTerminals';
import type { CardReport, ReportState } from '../sync/reports';
import {
  hasLateReading,
  takings,
  testedMilli,
  type NozzleState,
  type ShiftState,
  type varianceStep,
} from '../sync/shifts';
import { body, figures } from '../type';
import {
  Button,
  Card,
  Chip,
  colors,
  Difference,
  ErrorText,
  Field,
  Line,
  Screen,
  SectionHeading,
  styles,
  type ChipTone,
} from '../ui';
import { CashFigures } from './CashFigures';
import { formatLagosIn, formatLagosTime } from './NeedsAttentionScreen';
import { unitShort } from './SellScreen';
import { ReportBody } from './ShiftReportScreen';
import { nameOf, nozzlesOf } from './shiftText';

export type Step = ReturnType<typeof varianceStep>;

/** NFR-16: a shift's state as its chip says it, for the one reading it (SHF-11, ROLE-03). */
export function shiftChip(shift: ShiftState, step: Step): { tone: ChipTone; words: string } {
  if (shift.status === 'open') return { tone: 'open', words: t('shifts.chipOpen') };
  switch (step) {
    case 'recount':
      return { tone: 'wait', words: t('shifts.chipSentBack') };
    case 'decide':
      return { tone: 'wait', words: t('shifts.chipYou') };
    case 'owner':
      return { tone: 'wait', words: t('shifts.chipOwner') };
    case 'someone_else':
      return { tone: 'wait', words: t('shifts.chipManager') };
  }
}

/**
 * "Pump 1 A, 6:02 am to 2:04 pm", or "… to now" while the shift is open. With `today`, a time on another
 * trading day carries its date: "21 Dec, 10:37 pm to now".
 */
export function shiftTimes(
  shift: ShiftState,
  nozzles: readonly NozzleState[],
  today?: { tradingDay: string; dayStart: string },
): string {
  const time = (at: Date) => (today ? formatLagosIn(at, today) : formatLagosTime(at));
  const from = time(shift.openedAt);
  const last = shift.counts.at(-1);
  return shift.status === 'open' || !last
    ? t('home.toNow', { nozzles: nozzlesOf(shift, nozzles), time: from })
    : t('shifts.range', {
        nozzles: nozzlesOf(shift, nozzles),
        from,
        to: time(last.declaredAt),
      });
}

/**
 * NFR-16 (station redesign, the shift screen): one shift, open or waiting for its cash to be decided.
 * Open: what it has sold so far, its last sales and opening meters, Meters at the price change while a
 * price has changed in it (BR-SHF-05), and Close shift. Waiting: the difference and what to do, then the
 * report's figures when this device holds them (SHF-15) or every count so far, and Approve or Send back
 * with a comment (SHF-11, SHF-12), or Count the cash again. Nobody decides their own shift (ROLE-03).
 */
export function ShiftScreen({
  shift,
  nozzles,
  step,
  report,
  card,
  onEnter,
  mayReplace,
  onShare,
  onPrint,
  mayClose,
  repriced,
  onSales,
  onSeeSales,
  onReadings,
  onShop,
  onClose,
  onDecide,
  onRecount,
  onBack,
  today,
}: {
  shift: ShiftState;
  nozzles: readonly NozzleState[];
  step: Step;
  /** The trading day now: a time on another day shows its date. */
  today?: { tradingDay: string; dayStart: string };
  /** SHF-15: the counted shift's report, when this device holds it (who sees the station's reports). */
  report?: ReportState;
  /** The shift's own card terminals, for who may enter one. */
  card?: CardReport;
  onEnter?: EnterTerminal;
  /** ADR 0038: whether a total that was entered may still be replaced. */
  mayReplace?: boolean;
  onShare?: () => Promise<void>;
  onPrint?: () => Promise<void>;
  /** `shift.close` */
  mayClose: boolean;
  /** BR-SHF-05: a price changed in this open shift. */
  repriced: boolean;
  onSales: () => void;
  /**
   * SHF-15: a waiting shift's sales for a manager or owner, for reading, from what is on the phone, so
   * offline too. Missing for someone who may not see them.
   */
  onSeeSales?: () => void;
  onReadings: () => void;
  /** POS-12: sells the forecourt's shop items in this open shift; missing for someone else's. */
  onShop?: () => void;
  onClose: () => void;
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
  const last = shift.counts.at(-1);
  const chip = shiftChip(shift, step);
  const open = shift.status === 'open';
  const deciding = !open && step === 'decide';
  const written = comment.trim().length > 0;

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

  const footer = open ? (
    mayClose ? (
      <Button title={t('home.closeShift')} onPress={onClose} />
    ) : undefined
  ) : deciding ? (
    <>
      <ErrorText>{error}</ErrorText>
      {written ? null : <Text style={styles.note}>{t('shift.commentFirst')}</Text>}
      <View style={page.pair}>
        <View style={page.half}>
          <Button
            title={t('variance.approve')}
            busy={busy}
            disabled={!written}
            onPress={() => void decide('approve')}
          />
        </View>
        <View style={page.half}>
          <Button
            title={t('variance.sendBack')}
            label={t('variance.reject')}
            variant="secondary"
            tall
            disabled={busy || !written}
            onPress={() => void decide('reject')}
          />
        </View>
      </View>
    </>
  ) : step === 'recount' ? (
    <Button title={t('variance.recount')} onPress={onRecount} />
  ) : undefined;

  return (
    <Screen
      onBack={onBack}
      backDisabled={busy}
      scroll
      title={nameOf(shift.attendantName)}
      subtitle={shiftTimes(shift, nozzles, today)}
      footer={footer}
    >
      <Card>
        {open ? (
          <View style={page.row}>
            <Text style={page.state}>{t('cash.notCounted')}</Text>
            <Chip tone={chip.tone}>{chip.words}</Chip>
          </View>
        ) : (
          // NFR-16 (05-review): the difference on a line of its own, the chip under it.
          <View style={page.stack}>
            <Difference varianceKobo={last?.varianceKobo ?? null} large />
            <Chip tone={chip.tone}>{chip.words}</Chip>
          </View>
        )}
        <Text style={styles.note}>
          {t(
            open
              ? 'shift.openNote'
              : step === 'decide'
                ? 'shift.checkThen'
                : step === 'recount' || last?.decision
                  ? 'shift.sentBackNote'
                  : 'shift.waitingNote',
          )}
        </Text>
      </Card>

      {open ? (
        <OpenParts
          shift={shift}
          nozzles={nozzles}
          mayClose={mayClose}
          repriced={repriced}
          onSales={onSales}
          onReadings={onReadings}
          onShop={onShop}
        />
      ) : report ? (
        <ReportBody
          report={report}
          card={card}
          onEnter={onEnter}
          mayReplace={mayReplace}
          onShare={onShare}
          onPrint={onPrint}
          onSales={onSeeSales}
          shareLook="secondary"
          difference={false}
        />
      ) : (
        <>
          <Counts shift={shift} />
          {onSeeSales ? (
            <Button title={t('shiftSales.see')} variant="secondary" onPress={onSeeSales} />
          ) : null}
        </>
      )}

      {deciding ? (
        <Field
          label={t('variance.comment')}
          maxLength={300}
          value={comment}
          onChangeText={setComment}
        />
      ) : !open && step !== 'recount' ? (
        <Text style={styles.note}>
          {t(step === 'owner' ? 'variance.owner' : 'variance.someoneElse')}
        </Text>
      ) : null}
    </Screen>
  );
}

/** An open shift: its sales so far, its last three, Sales, Meters at the price change and its meters. */
function OpenParts({
  shift,
  nozzles,
  mayClose,
  repriced,
  onSales,
  onReadings,
  onShop,
}: {
  shift: ShiftState;
  nozzles: readonly NozzleState[];
  mayClose: boolean;
  repriced: boolean;
  onSales: () => void;
  onReadings: () => void;
  onShop?: () => void;
}) {
  const sells = shift.mode === 'per_transaction';
  const { count, amountKobo } = takings(shift);
  return (
    <>
      {sells ? (
        <Card>
          <Text style={styles.note}>
            {count === 1 ? t('shift.oneSoFar') : t('shift.soFar', { count })}
          </Text>
          <Text style={page.big}>₦{formatNaira(amountKobo)}</Text>
        </Card>
      ) : (
        <Text style={styles.note}>{t('shifts.totalsMode')}</Text>
      )}
      {/* POS-12: the shop's till near the top, beside the shift's own sales. */}
      {onShop ? <Button title={t('shift.shop')} variant="secondary" onPress={onShop} /> : null}
      {sells && shift.sales.length > 0 ? (
        <View>
          <SectionHeading>{t('shift.lastSales')}</SectionHeading>
          {shift.sales.slice(0, 3).map((sale) => {
            const nozzle = nozzles.find((each) => each.id === sale.nozzleId);
            return (
              <Line
                key={sale.id}
                label={`${t(`method.${sale.method}`)} · ${nozzle?.label ?? ''}, ${formatVolume(
                  sale.quantityMilli,
                )} ${unitShort(nozzle?.unit ?? 'litre')}`}
                hint={[
                  formatLagosTime(sale.soldAt),
                  sale.voided
                    ? t('sales.voided', { reason: t(`voidReason.${sale.voided}`) })
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                value={
                  <Text style={[page.amount, sale.voided && page.gone]}>
                    ₦{formatNaira(sale.amountKobo)}
                  </Text>
                }
              />
            );
          })}
        </View>
      ) : null}
      {sells ? (
        <Button
          title={
            // The same count as the line above: a voided sale is listed, not counted.
            count > 1 ? t('shift.seeAll', { count }) : t('home.seeSales')
          }
          variant="secondary"
          onPress={onSales}
        />
      ) : null}
      {mayClose && repriced ? (
        <Button title={t('readings.title')} variant="secondary" onPress={onReadings} />
      ) : null}
      <View>
        <SectionHeading>{t('shift.meters')}</SectionHeading>
        {shift.nozzleIds.map((id) => {
          const nozzle = nozzles.find((each) => each.id === id);
          return (
            <Line
              key={id}
              label={`${nozzle?.label ?? ''} · ${nozzle?.productName ?? ''}`}
              hint={t('report.opening')}
              value={formatMeter(shift.openingMeters[id] ?? '')}
            />
          );
        })}
      </View>
    </>
  );
}

/** SHF-11, SHF-12: every count so far, when this device does not hold the shift's report. */
function Counts({ shift }: { shift: ShiftState }) {
  return (
    <>
      {shift.counts.map((count, index) => (
        <View key={count.id} style={{ gap: 8 }}>
          {shift.counts.length > 1 ? (
            <Text style={styles.label}>{t('variance.count', { number: index + 1 })}</Text>
          ) : null}
          {/* The last count's difference is at the top of the screen already. */}
          <CashFigures count={count} difference={index < shift.counts.length - 1} />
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
            litres: formatVolume(testedMilli(shift)),
            unit: unitShort('litre'),
          })}
        </Text>
      ) : null}
      {hasLateReading(shift) ? <Text style={styles.note}>{t('close.late')}</Text> : null}
    </>
  );
}

const page = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  stack: { alignItems: 'flex-start', gap: 8 },
  state: { ...body(600), fontSize: 18, color: colors.slate, flexShrink: 1 },
  big: { ...figures(600), fontSize: 24, lineHeight: 31, color: colors.ink },
  amount: { ...figures(500), fontSize: 16, color: colors.ink },
  gone: { color: colors.slate, textDecorationLine: 'line-through' },
  pair: { flexDirection: 'row', gap: 10 },
  half: { flex: 1 },
});
