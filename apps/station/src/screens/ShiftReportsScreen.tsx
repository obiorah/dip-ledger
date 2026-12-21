import { Text, View } from 'react-native';
import { t } from '../i18n';
import { dayCard, shiftCard, type ReportState, type TerminalState } from '../sync/reports';
import { Button, Choices, colors, Screen, styles } from '../ui';
import { CardTerminals, cardText } from './CardTerminals';
import { varianceText } from './CashFigures';
import { formatLagos } from './NeedsAttentionScreen';
import { workerText } from './ShiftReportScreen';

const STATE_TEXT = {
  closed: 'reports.closed',
  pending_approval: 'reports.waiting',
  reopened: 'reports.reopened',
} as const;

/** SHF-13, SHF-15: a trading day's closed shifts, and the card terminals that served all of them. */
export function ShiftReportsScreen({
  days,
  day,
  onDay,
  reports,
  terminals,
  openShifts,
  onEnter,
  onReport,
  onBack,
}: {
  /** The trading days this device can show, newest first: "2026-12-20". */
  days: readonly { day: string; title: string }[];
  day: string;
  onDay: (day: string) => void;
  /** Of every day on this device. */
  reports: readonly ReportState[];
  terminals: readonly TerminalState[];
  /** Shifts of this day that have not closed. */
  openShifts: number;
  onEnter: (label: string, totalKobo: bigint) => Promise<unknown>;
  onReport: (report: ReportState) => void;
  onBack: () => void;
}) {
  const mine = reports.filter((report) => report.tradingDay === day);
  return (
    <Screen scroll title={t('reports.title')}>
      <Choices
        label={t('reports.day')}
        options={days.map((each) => ({ value: each.day, title: each.title }))}
        value={day}
        onChange={onDay}
      />
      {openShifts > 0 ? (
        <Text style={styles.note}>
          {t(openShifts === 1 ? 'reports.oneOpen' : 'reports.open', { count: openShifts })}
        </Text>
      ) : null}
      {mine.length === 0 ? <Text style={styles.note}>{t('reports.none')}</Text> : null}
      {mine.map((report) => {
        const names = report.nozzles.map(({ label }) => label).join(', ');
        const card = shiftCard(report, terminals);
        return (
          <View key={report.shiftId} style={{ gap: 6 }}>
            <Text style={styles.label}>
              {workerText(report) ? `${workerText(report)} · ` : ''}
              {names}
            </Text>
            <Text style={styles.note}>
              {t(STATE_TEXT[report.status], {
                time: formatLagos(report.closedAt.toISOString()),
              })}{' '}
              {varianceText(report.counts.at(-1)!.varianceKobo)}
            </Text>
            {card.alert ? (
              <Text style={[styles.note, { color: colors.danger }]}>{cardText(card)}</Text>
            ) : null}
            <Button
              title={t('reports.view', { name: names })}
              variant="secondary"
              onPress={() => onReport(report)}
            />
          </View>
        );
      })}
      <Text style={styles.note}>{t('reports.wholeStation')}</Text>
      {/* Another day starts with an empty form. */}
      <CardTerminals key={day} card={dayCard(day, reports, terminals)} onEnter={onEnter} />
      <Button title={t('common.back')} variant="secondary" onPress={onBack} />
    </Screen>
  );
}
