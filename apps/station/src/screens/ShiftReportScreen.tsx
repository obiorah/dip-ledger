import { useState } from 'react';
import { Text, View } from 'react-native';
import { formatNaira, formatQuantity, ROLE_KEYS, type RoleKey } from '@dip-ledger/domain';
import { t } from '../i18n';
import { isUncharged, type CardReport, type ReportNozzle, type ReportState } from '../sync/reports';
import { Button, ErrorText, Screen, styles } from '../ui';
import { CardTerminals, Line } from './CardTerminals';
import { CashFigures, varianceText } from './CashFigures';
import { formatLagos } from './NeedsAttentionScreen';
import { unitName } from './SellScreen';

/** SHF-15: what one shift sold, how it was paid, and who accepted its cash. */
export function ShiftReportScreen({
  report,
  card,
  onEnter,
  onShare,
  onSales,
  onBack,
}: {
  report: ReportState;
  card: CardReport;
  /** Missing for an older day read from the server (ADR 0011): it is for reading. */
  onEnter?: (label: string, totalKobo: bigint) => Promise<unknown>;
  /** Makes a PDF and opens Android's share sheet. */
  onShare?: () => Promise<void>;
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
        onShare={onShare}
        onSales={onSales}
      />
    </Screen>
  );
}

/**
 * SHF-15: the figures of a counted shift, on the report and on the shift screen: each nozzle, the money,
 * every count and its decision, the shift's card terminals (with `card`, for who may enter one) and Share
 * as PDF.
 */
export function ReportBody({
  report,
  card,
  onEnter,
  onShare,
  onSales,
  shareLook = 'primary',
}: {
  report: ReportState;
  card?: CardReport;
  onEnter?: (label: string, totalKobo: bigint) => Promise<unknown>;
  onShare?: () => Promise<void>;
  /** SHF-15: the shift's sales, for reading; beside the value by the meters, for information only. */
  onSales?: () => void;
  /** NFR-16: secondary on the shift screen, where Approve is the one primary button. */
  shareLook?: 'primary' | 'secondary';
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      {report.nozzles.map((nozzle) => (
        <View key={nozzle.nozzleId} style={{ gap: 4 }}>
          <Text style={[styles.label, { fontSize: 18 }]}>
            {nozzle.label} · {nozzle.productName}
          </Text>
          {nozzleLines(nozzle).map(([label, value]) => (
            <Line key={label} label={label} value={value} />
          ))}
        </View>
      ))}
      {report.latePriceReading ? <Text style={styles.note}>{t('close.late')}</Text> : null}
      <CashFigures count={report.counts.at(-1)!} />
      {isUncharged(report) ? <Text style={styles.note}>{t('report.uncharged')}</Text> : null}
      {report.counts.map((count, index) => (
        <Text key={count.id} style={styles.note}>
          {countText(report, index)}
        </Text>
      ))}
      {card ? <CardTerminals card={card} onEnter={onEnter} /> : null}
      {onSales ? (
        <Button title={t('shiftSales.see')} variant="secondary" onPress={onSales} />
      ) : null}
      <ErrorText>{error}</ErrorText>
      {onShare ? (
        <Button
          title={t('report.share')}
          variant={shareLook}
          busy={busy}
          onPress={() => void share()}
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
    from: formatLagos(report.openedAt.toISOString()),
    to: formatLagos(report.closedAt.toISOString()),
  });
}

/** SHF-15: opening, closing, pump tests, litres sold, price and value, on screen and in the PDF. */
export function nozzleLines(nozzle: ReportNozzle): [string, string][] {
  const amount = (milli: bigint) => `${formatQuantity(milli)} ${unitName(nozzle.unit)}`;
  const [only, ...more] = nozzle.prices;
  return [
    [t('report.opening'), nozzle.openingMeter],
    [t('report.closing'), nozzle.closingMeter],
    [t('report.tests'), amount(nozzle.testedMilli)],
    [t('report.sold'), amount(nozzle.soldMilli)],
    [
      t('report.price'),
      only && more.length === 0
        ? `₦${formatNaira(only.priceKobo)}`
        : nozzle.prices
            .map((part) =>
              t(part.estimated ? 'report.estimated' : 'report.at', {
                quantity: amount(part.soldMilli),
                price: formatNaira(part.priceKobo),
              }),
            )
            .join('; '),
    ],
    [t('report.value'), `₦${formatNaira(nozzle.valueKobo)}`],
  ];
}

/** SHF-12, SHF-15: one count of the cash and what was decided about it. */
export function countText(report: ReportState, index: number): string {
  const count = report.counts[index]!;
  const { decision } = count;
  return [
    t('report.count', {
      number: index + 1,
      time: formatLagos(count.declaredAt.toISOString()),
      amount: formatNaira(count.declaredCashKobo),
      variance: varianceText(count.varianceKobo),
    }),
    decision
      ? t(decision.approved ? 'report.approved' : 'report.sentBack', {
          // A decision made here has no name until the server's copy comes.
          by: decision.byName ?? t('report.here'),
          comment: decision.comment,
        })
      : t(count.band === 'automatic' ? 'report.automatic' : 'report.undecided'),
  ].join(' ');
}
