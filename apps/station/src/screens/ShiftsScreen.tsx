import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatNaira } from '@dip-ledger/domain';
import { t } from '../i18n';
import type { ReportState } from '../sync/reports';
import type { NozzleState, ShiftState } from '../sync/shifts';
import { body, figures } from '../type';
import { Button, Chip, colors, Difference, Screen, styles, Switch } from '../ui';
import { formatLagosTime } from './NeedsAttentionScreen';
import { shiftChip, shiftTimes, type Step } from './ShiftScreen';
import { workerText } from './ShiftReportScreen';
import { nameOf, takingsText } from './shiftText';

type Tab = 'waiting' | 'open' | 'closed';

/**
 * SHF-01, SHF-02 (station redesign, Shifts): an attendant sees their own shifts; a manager the station's,
 * by Waiting, Open and Closed, Waiting first when a shift waits. A card opens the shift; a closed one its
 * report (SHF-15). Open a shift stays in the footer for everyone with `shift.open`.
 */
export function ShiftsScreen({
  shifts,
  closed,
  nozzles,
  wholeStation,
  stepOf,
  mayOpen,
  onOpen,
  onShift,
  onReport,
  onBack,
}: {
  shifts: readonly ShiftState[];
  /** SHF-15: today's closed shifts at this station, for who sees the station's shifts. */
  closed: readonly ReportState[];
  nozzles: readonly NozzleState[];
  wholeStation: boolean;
  /** SHF-11, ROLE-03: what this person may do with a waiting shift. */
  stepOf: (shift: ShiftState) => Step;
  mayOpen: boolean;
  onOpen: () => void;
  onShift: (shift: ShiftState) => void;
  onReport: (report: ReportState) => void;
  onBack: () => void;
}) {
  const waiting = shifts.filter((shift) => shift.status === 'pending_approval');
  const open = shifts.filter((shift) => shift.status === 'open');
  const [tab, setTab] = useState<Tab>(waiting.length > 0 ? 'waiting' : 'open');

  const card = (shift: ShiftState) => {
    const chip = shiftChip(shift, stepOf(shift));
    const name = nameOf(shift.attendantName);
    const times = shiftTimes(shift, nozzles);
    const variance = shift.status === 'open' ? null : (shift.counts.at(-1)?.varianceKobo ?? null);
    const value =
      shift.status === 'open'
        ? takingsText(shift)
        : `₦${formatNaira(shift.counts.at(-1)?.declaredCashKobo ?? 0n)}`;
    return (
      <Pressable
        key={shift.id}
        accessibilityRole="button"
        accessibilityLabel={[name, chip.words, times, value].join(', ')}
        onPress={() => onShift(shift)}
        style={({ pressed }) => [styles.card, list.card, pressed && styles.pressed]}
      >
        <View style={list.row}>
          <Text style={list.title}>{name}</Text>
          <Chip tone={chip.tone}>{chip.words}</Chip>
        </View>
        <Text style={styles.note}>{times}</Text>
        <View style={list.row}>
          <Text
            style={
              shift.status === 'open' && shift.mode !== 'per_transaction'
                ? list.sentence
                : list.money
            }
          >
            {value}
          </Text>
          <Difference varianceKobo={variance} />
        </View>
      </Pressable>
    );
  };

  const closedCard = (report: ReportState) => {
    const name = workerText(report) ?? nameOf(report.attendantName);
    const times = t('shifts.closedRange', {
      from: formatLagosTime(report.openedAt),
      to: formatLagosTime(report.closedAt),
    });
    const words = t(report.status === 'reopened' ? 'shifts.chipReopened' : 'shifts.chipClosed');
    const variance = report.counts.at(-1)?.varianceKobo ?? null;
    return (
      <Pressable
        key={report.shiftId}
        accessibilityRole="button"
        accessibilityLabel={[name, words, times].join(', ')}
        onPress={() => onReport(report)}
        style={({ pressed }) => [styles.card, list.card, pressed && styles.pressed]}
      >
        <View style={list.row}>
          <Text style={list.title}>{name}</Text>
          <Chip tone={report.status === 'reopened' ? 'wait' : 'closed'}>{words}</Chip>
        </View>
        <Text style={styles.note}>{times}</Text>
        <View style={list.row}>
          <Text style={list.money}>
            ₦{formatNaira(report.counts.at(-1)?.declaredCashKobo ?? 0n)}
          </Text>
          <Difference varianceKobo={variance} />
        </View>
      </Pressable>
    );
  };

  const empty = (key: 'shifts.noneWaiting' | 'shifts.noneHere' | 'shifts.noneClosed') => (
    <Text style={styles.note}>{t(key)}</Text>
  );

  return (
    <Screen
      onBack={onBack}
      scroll
      title={t('shifts.title')}
      subtitle={
        shifts.length > 0 || (wholeStation && closed.length > 0)
          ? undefined
          : t(wholeStation ? 'shifts.noneHere' : 'shifts.none')
      }
      footer={mayOpen ? <Button title={t('shifts.open')} onPress={onOpen} /> : undefined}
    >
      {wholeStation ? (
        <>
          <Switch
            label={t('shifts.byState')}
            options={[
              { value: 'waiting' as Tab, title: t('shifts.tabWaiting', { count: waiting.length }) },
              { value: 'open' as Tab, title: t('shifts.tabOpen', { count: open.length }) },
              { value: 'closed' as Tab, title: t('shifts.tabClosed', { count: closed.length }) },
            ]}
            value={tab}
            onChange={setTab}
          />
          {tab === 'waiting'
            ? waiting.length > 0
              ? waiting.map(card)
              : empty('shifts.noneWaiting')
            : tab === 'open'
              ? open.length > 0
                ? open.map(card)
                : empty('shifts.noneHere')
              : closed.length > 0
                ? closed.map(closedCard)
                : empty('shifts.noneClosed')}
        </>
      ) : (
        [...waiting, ...open].map(card)
      )}
    </Screen>
  );
}

const list = StyleSheet.create({
  card: { gap: 8, minHeight: 64 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  title: { ...body(600), fontSize: 17, color: colors.ink, flexShrink: 1 },
  money: { ...figures(500), fontSize: 16, color: colors.ink, flexShrink: 1 },
  sentence: { ...body(400), fontSize: 15, color: colors.slate, flexShrink: 1 },
});
