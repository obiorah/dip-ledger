import { useState } from 'react';
import { Text, View } from 'react-native';
import {
  formatMeter,
  formatNaira,
  formatVolume,
  ROLE_KEYS,
  type RoleKey,
} from '@dip-ledger/domain';
import { t } from '../i18n';
import { isUncharged, type CardReport, type ReportNozzle, type ReportState } from '../sync/reports';
import { Button, ErrorText, Line, Screen, SectionHeading, styles } from '../ui';
import { CardTerminals, type EnterTerminal } from './CardTerminals';
import { CashFigures, varianceText } from './CashFigures';
import { formatLagos } from './NeedsAttentionScreen';
import { unitShort } from './SellScreen';

/** SHF-15: what one shift sold, how it was paid, and who accepted its cash. */
export function ShiftReportScreen({
  report,
  card,
  onEnter,
  mayReplace,
  onShare,
  onPrint,
  onSales,
  onBack,
}: {
  report: ReportState;
  card: CardReport;
  /** Missing for an older day read from the server (ADR 0011): it is for reading. */
  onEnter?: EnterTerminal;
  /** ADR 0038: whether a total that was entered may still be replaced. */
  mayReplace?: boolean;
  /** Makes a PDF and opens Android's share sheet. */
  onShare?: () => Promise<void>;
  /** SHF-15: prints on the phone's Bluetooth printer; rejects when it did not print. */
  onPrint?: () => Promise<void>;
  /** SHF-15: for a manager or owner, the shift's sales, for reading. */
  onSales?: () => void;
  onBack: () => void;
}) {
  return (
    <Screen
      onBack={onBack}
      scroll
      title={t('report.title')}
      subtitle={[workerText(report), timesText(report)].filter(Boolean).join(' · ')}
    >
      <ReportBody
        report={report}
        card={card}
        onEnter={onEnter}
        mayReplace={mayReplace}
        onShare={onShare}
        onPrint={onPrint}
        onSales={onSales}
      />
    </Screen>
  );
}

/**
 * SHF-15 (station redesign, 05-review): the figures of a counted shift, on the report and on the shift
 * screen. Meters: each nozzle with its litres, meters, price and value, then pump tests, not sold. Money: how
 * the expected cash comes about and what was declared. Counts and approvals: every count and its decision.
 * Then the shift's card terminals (with `card`, for who may enter one) and Share as PDF.
 */
export function ReportBody({
  report,
  card,
  onEnter,
  mayReplace,
  onShare,
  onPrint,
  onSales,
  shareLook = 'primary',
  difference = true,
}: {
  report: ReportState;
  card?: CardReport;
  onEnter?: EnterTerminal;
  /** ADR 0038: whether a total that was entered may still be replaced. */
  mayReplace?: boolean;
  onShare?: () => Promise<void>;
  onPrint?: () => Promise<void>;
  /** SHF-15: the shift's sales, for reading; beside the value by the meters, for information only. */
  onSales?: () => void;
  /** NFR-16: secondary on the shift screen, where Approve is the one primary button. */
  shareLook?: 'primary' | 'secondary';
  /** False on the shift screen, which shows the difference large at the top. */
  difference?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const [notPrinted, setNotPrinted] = useState(false);

  /** SHF-15: a printer that is off or out of paper leaves the report here, to try again. */
  const print = async () => {
    if (!onPrint) return;
    setPrinting(true);
    setNotPrinted(false);
    await onPrint().catch(() => setNotPrinted(true));
    setPrinting(false);
  };

  const share = async () => {
    if (!onShare) return;
    setBusy(true);
    setError(null);
    await onShare().catch(() => setError(t('report.notShared')));
    setBusy(false);
  };

  return (
    <>
      {stateTexts(report).map((text) => (
        <Text key={text} style={styles.note}>
          {text}
        </Text>
      ))}
      <View>
        <SectionHeading>{t('shift.meters')}</SectionHeading>
        {report.nozzles.map((nozzle) => {
          const prices = priceTexts(nozzle);
          return (
            <Line
              key={nozzle.nozzleId}
              label={nozzleName(nozzle)}
              hint={[meterText(nozzle), ...prices]}
              hintFigures={[true, ...prices.map(() => false)]}
              value={
                <View style={{ marginLeft: 'auto' }}>
                  <Text style={styles.lineFigure}>{soldText(nozzle)}</Text>
                  <Text style={styles.lineFigure}>₦{formatNaira(nozzle.valueKobo)}</Text>
                </View>
              }
            />
          );
        })}
        {testLines(report).map(([label, value]) => (
          <Line key={value} label={label} value={value} />
        ))}
        {report.latePriceReading ? <Text style={styles.note}>{t('close.late')}</Text> : null}
      </View>
      <View>
        <SectionHeading>{t('report.money')}</SectionHeading>
        <CashFigures count={report.counts.at(-1)!} difference={difference} shop={report.shop} />
        {isUncharged(report) ? <Text style={styles.note}>{t('report.uncharged')}</Text> : null}
      </View>
      <View>
        <SectionHeading>{t('report.counts')}</SectionHeading>
        {report.counts.map((count, index) => (
          <View key={count.id} style={{ paddingVertical: 9, gap: 2 }}>
            <Text style={styles.lineText}>{countLine(report, index)}</Text>
            <Text style={styles.note}>{decisionText(report, index)}</Text>
          </View>
        ))}
      </View>
      {card ? <CardTerminals card={card} onEnter={onEnter} mayReplace={mayReplace} /> : null}
      {onSales ? (
        <Button title={t('shiftSales.see')} variant="secondary" onPress={onSales} />
      ) : null}
      <ErrorText>{error}</ErrorText>
      {onShare ? (
        <Button
          title={t('report.share')}
          variant={shareLook}
          busy={busy}
          disabled={printing}
          onPress={() => void share()}
        />
      ) : null}
      <ErrorText>{notPrinted ? t('report.notPrinted') : null}</ErrorText>
      {onPrint ? (
        <Button
          title={t(notPrinted ? 'report.tryAgain' : 'report.print')}
          variant="secondary"
          busy={printing}
          disabled={busy}
          onPress={() => void print()}
        />
      ) : null}
    </>
  );
}

/** What the reader should know about the figures before reading them. */
export function stateTexts(report: ReportState): string[] {
  return [
    ...(report.version > 1 ? [t('report.corrected', { version: report.version })] : []),
    ...(report.status === 'closed'
      ? []
      : [t(report.status === 'reopened' ? 'report.reopened' : 'report.waiting')]),
  ];
}

const ROLE_TEXT = {
  owner: 'role.owner',
  station_manager: 'role.station_manager',
  pump_attendant: 'role.pump_attendant',
  mart_cashier: 'role.mart_cashier',
  storekeeper: 'role.storekeeper',
  accountant: 'role.accountant',
} as const satisfies Record<RoleKey, string>;

/** SHF-15 (ADR 0007 item 12): who worked the shift, with their role, such as "Tunde Bakare, Station manager". */
export function workerText(
  report: Pick<ReportState, 'attendantName' | 'attendantRole'>,
): string | null {
  const role = (ROLE_KEYS as readonly string[]).includes(report.attendantRole ?? '')
    ? t(ROLE_TEXT[report.attendantRole as RoleKey])
    : null;
  if (!report.attendantName) return role;
  return role ? t('report.worker', { name: report.attendantName, role }) : report.attendantName;
}

export function timesText(report: ReportState): string {
  return t('report.times', {
    from: formatLagos(report.openedAt),
    to: formatLagos(report.closedAt),
  });
}

/** The nozzle's full name with its product: "Pump 1 A · Premium Motor Spirit". */
export function nozzleName(nozzle: ReportNozzle): string {
  return `${nozzle.label} · ${nozzle.productName}`;
}

/** What the nozzle sold, by the meters and net of pump tests: "40.0 L". */
export function soldText(nozzle: ReportNozzle): string {
  return `${formatVolume(nozzle.soldMilli)} ${unitShort(nozzle.unit)}`;
}

/** The opening and closing meters: "1,052.5 to 1,092.5". */
export function meterText(nozzle: ReportNozzle): string {
  return t('report.meterRange', {
    from: formatMeter(nozzle.openingMeter),
    to: formatMeter(nozzle.closingMeter),
  });
}

/**
 * The price it sold at, "at ₦950.00", or one line per price after a price change (BR-SHF-05), "12.0 L at
 * ₦950.00", with "(estimate)" where the meter at the change was entered late.
 */
export function priceTexts(nozzle: ReportNozzle): string[] {
  const [only, ...more] = nozzle.prices;
  if (!only) return [];
  if (more.length === 0) {
    return [
      t(only.estimated ? 'report.atPriceEstimate' : 'report.atPrice', {
        price: formatNaira(only.priceKobo),
      }),
    ];
  }
  return nozzle.prices.map((part) =>
    t(part.estimated ? 'report.estimated' : 'report.at', {
      quantity: `${formatVolume(part.soldMilli)} ${unitShort(nozzle.unit)}`,
      price: formatNaira(part.priceKobo),
    }),
  );
}

/** BR-SHF-02: pump tests, not sold, in all, one line for each unit (LPG's kg are never added to litres). */
export function testLines(report: ReportState): [string, string][] {
  const byUnit = new Map<string, bigint>();
  for (const nozzle of report.nozzles) {
    byUnit.set(nozzle.unit, (byUnit.get(nozzle.unit) ?? 0n) + nozzle.testedMilli);
  }
  return [...byUnit].map(([unit, milli]) => [
    t('report.testsLine'),
    `${formatVolume(milli)} ${unitShort(unit)}`,
  ]);
}

/** SHF-12, SHF-15: one count of the cash: "Count 1, 23 Dec, 2:04 pm: ₦1,239,000.00 declared. Short by …". */
export function countLine(report: ReportState, index: number): string {
  const count = report.counts[index]!;
  return t('report.count', {
    number: index + 1,
    time: formatLagos(count.declaredAt),
    amount: formatNaira(count.declaredCashKobo),
    variance: varianceText(count.varianceKobo),
  });
}

/** SHF-11, SHF-12: what was decided about a count, or that it waits. */
export function decisionText(report: ReportState, index: number): string {
  const count = report.counts[index]!;
  const { decision } = count;
  return decision
    ? t(decision.approved ? 'report.approved' : 'report.sentBack', {
        // A decision made here has no name until the server's copy comes.
        by: decision.byName ?? t('report.here'),
        comment: decision.comment,
      })
    : t(count.band === 'automatic' ? 'report.automatic' : 'report.undecided');
}

/** SHF-12, SHF-15: one count of the cash and what was decided about it, as one sentence. */
export function countText(report: ReportState, index: number): string {
  return [countLine(report, index), decisionText(report, index)].join(' ');
}
