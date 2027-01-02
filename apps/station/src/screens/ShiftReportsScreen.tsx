import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { serverUnreachable } from '../api';
import { dayTitle, shortDay } from '../calendar';
import { t } from '../i18n';
import {
  dayCard,
  shiftCard,
  shopTillCards,
  type CardReport,
  type PastDay,
  type ReportState,
  type TerminalState,
} from '../sync/reports';
import { Button, Notice, Screen, SectionHeading, styles, Switch, type ChipTone } from '../ui';
import { CardTerminals, type EnterTerminal } from './CardTerminals';
import { DayPicker } from './DayPicker';
import { ReportCard } from './ShiftsScreen';
import type { ShopTill } from '../till/shop-tills';

type Pick = 'today' | 'yesterday' | 'other';

/** An older day, read from the server (ADR 0011). */
type Older =
  | { state: 'loading' }
  | { state: 'ready'; past: PastDay }
  | { state: 'offline' }
  | { state: 'failed' };

/**
 * SHF-13, SHF-15 (station redesign, Shift reports): a trading day's counted shifts and the card terminals
 * that served all of them. Today and yesterday come from the phone, offline too; an older day is read
 * from the server, for reading only, or from the phone's copy while offline if it still holds one.
 */
export function ShiftReportsScreen({
  stationName,
  today,
  yesterday,
  day,
  onDay,
  reports,
  terminals,
  shopTills = [],
  openShifts,
  chipOf,
  onEnter,
  mayReplace,
  onReport,
  loadDay,
  onPastReport,
  onBack,
}: {
  stationName: string;
  /** Trading days by server-corrected time: "2026-12-20". */
  today: string;
  yesterday: string;
  day: string;
  onDay: (day: string) => void;
  /** Of every day on this phone. */
  reports: readonly ReportState[];
  terminals: readonly TerminalState[];
  shopTills?: readonly ShopTill[];
  /** Shifts of this day on the phone that have not closed. */
  openShifts: number;
  /** A waiting shift's chip, as Shifts shows it. */
  chipOf: (report: ReportState) => { tone: ChipTone; words: string } | undefined;
  onEnter: EnterTerminal;
  /** ADR 0038: whether a total that was entered may still be replaced. */
  mayReplace?: boolean;
  onReport: (report: ReportState) => void;
  /** Rejects with a NetworkError when the server cannot be reached. */
  loadDay: (day: string) => Promise<PastDay>;
  onPastReport: (past: PastDay, report: ReportState) => void;
  onBack: () => void;
}) {
  const [picking, setPicking] = useState(false);
  const [older, setOlder] = useState<Older>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const onPhone = day === today || day === yesterday;
  const pick: Pick = day === today ? 'today' : day === yesterday ? 'yesterday' : 'other';
  const mine = reports.filter((report) => report.tradingDay === day);

  useEffect(() => {
    if (onPhone) return;
    let current = true;
    setOlder({ state: 'loading' });
    loadDay(day).then(
      (past) => current && setOlder({ state: 'ready', past }),
      (error: unknown) =>
        current && setOlder({ state: serverUnreachable(error) ? 'offline' : 'failed' }),
    );
    return () => {
      current = false;
    };
    // loadDay is a new function at each render of the app; the day and a retry are what count.
  }, [day, onPhone, attempt]);

  const list = (
    shown: readonly ReportState[],
    open: number,
    cardOf: (report: ReportState) => CardReport,
    onOpen: (report: ReportState) => void,
  ) => (
    <>
      {open > 0 ? (
        <Text style={styles.note}>
          {t(open === 1 ? 'reports.oneOpen' : 'reports.open', { count: open })}
        </Text>
      ) : shown.length > 0 ? (
        <Text style={styles.note}>
          {shown.length === 1
            ? t('reports.oneClosed')
            : t('reports.allClosed', { count: shown.length })}
        </Text>
      ) : null}
      {shown.length === 0 ? <Text style={styles.note}>{t('reports.none')}</Text> : null}
      {shown.map((report) => (
        <ReportCard
          key={report.shiftId}
          report={report}
          chip={chipOf(report)}
          card={cardOf(report)}
          onPress={() => onOpen(report)}
        />
      ))}
    </>
  );

  const phoneDay = (readOnly: boolean) => (
    <>
      {list(
        mine,
        readOnly ? 0 : openShifts,
        (report) => shiftCard(report, terminals, shopTills),
        onReport,
      )}
      {/* Another day starts with an empty form. */}
      <CardTerminals
        key={day}
        card={dayCard(day, reports, terminals, shopTills)}
        onEnter={readOnly ? undefined : onEnter}
        mayReplace={mayReplace}
        note={readOnly ? undefined : t('reports.wholeStation')}
      />
      {shopTillCards(day, reports, terminals, shopTills).map(({ till, card }) => (
        <CardTerminals
          key={till.tillId}
          card={card}
          tillOf={till.cashierName ?? t('till.decide.aCashier')}
          note={t('card.tillLater')}
        />
      ))}
    </>
  );

  const olderDay = () => {
    switch (older.state) {
      case 'loading':
        return <Text style={styles.note}>{t('reports.loading')}</Text>;
      case 'ready': {
        const { past } = older;
        return (
          <>
            {list(
              past.reports,
              past.openShifts,
              (report) => past.cards[report.shiftId]!,
              (report) => onPastReport(past, report),
            )}
            <CardTerminals key={day} card={past.card} />
          </>
        );
      }
      case 'offline':
        return mine.length > 0 ? (
          <>
            <Notice>
              <Text style={styles.note}>{t('reports.phoneCopy')}</Text>
            </Notice>
            {phoneDay(true)}
          </>
        ) : (
          <Notice>
            <Text style={styles.label}>{t('reports.offline')}</Text>
            <Text style={styles.note}>{t('reports.offlineText')}</Text>
          </Notice>
        );
      case 'failed':
        return (
          <>
            <Notice>
              <Text style={styles.label}>{t('reports.failed')}</Text>
            </Notice>
            <Button
              title={t('reports.tryAgain')}
              variant="secondary"
              onPress={() => setAttempt((count) => count + 1)}
            />
          </>
        );
    }
  };

  return (
    <Screen onBack={onBack} scroll title={t('reports.title')} subtitle={stationName}>
      <Switch
        label={t('reports.day')}
        options={[
          { value: 'today' as Pick, title: t('reports.today') },
          { value: 'yesterday' as Pick, title: t('reports.yesterday') },
          {
            value: 'other' as Pick,
            title: pick === 'other' ? shortDay(day) : t('reports.pick'),
            icon: (color: string) => (
              <MaterialCommunityIcons name="calendar-blank-outline" size={22} color={color} />
            ),
          },
        ]}
        value={pick}
        onChange={(next) =>
          next === 'today'
            ? onDay(today)
            : next === 'yesterday'
              ? onDay(yesterday)
              : setPicking(true)
        }
      />
      <SectionHeading>{dayTitle(day, today)}</SectionHeading>
      {onPhone ? phoneDay(false) : olderDay()}
      {picking ? (
        <DayPicker
          today={today}
          picked={day}
          onPick={(next) => {
            setPicking(false);
            onDay(next);
          }}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </Screen>
  );
}
