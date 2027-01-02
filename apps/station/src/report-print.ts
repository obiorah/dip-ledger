import {
  formatNaira,
  RECEIPT_COLUMNS,
  rowText,
  wrapText,
  type ReceiptLine,
} from '@dip-ledger/domain';
import { t } from './i18n';
import { cardRows, moneyRows, type ReportStation } from './report-pdf';
import {
  countLine,
  decisionText,
  meterText,
  nozzleName,
  priceTexts,
  soldText,
  stateTexts,
  testLines,
  timesText,
  workerText,
} from './screens/ShiftReportScreen';
import { isUncharged, type CardReport, type ReportState } from './sync/reports';
import { receiptBytes } from './till/escpos';
import { base64ToBytes, type PrinterChoice } from './till/printer';

// SHF-15 (ADR 0020): a shift report on the phone's Bluetooth printer. It says what the screen and the PDF say, from
// the same texts, in the printer's fixed columns; nothing is worked out here, so it prints without a connection.

/** What a printer's own fonts have no sign for. Before the columns are laid out, as NGN is longer than ₦. */
const plain = (text: string) =>
  text.replace(/₦/g, 'NGN ').replace(/ · /g, ', ').replace(/[−–]/g, '-').replace(/[‘’]/g, "'");

export function reportLayout(
  report: ReportState,
  card: CardReport,
  station: ReportStation,
  columns: number,
): ReceiptLine[] {
  const out: ReceiptLine[] = [];
  const text = (words: string, extra: Partial<ReceiptLine> = {}) => {
    for (const line of wrapText(plain(words), extra.large ? Math.floor(columns / 2) : columns))
      out.push({ text: line, align: 'left', ...extra });
  };
  const centre = (words: string, extra: Partial<ReceiptLine> = {}) =>
    text(words, { align: 'center', ...extra });
  const row = (label: string, value: string, extra: Partial<ReceiptLine> = {}) => {
    // A sentence, such as the card difference, goes under its label.
    if (plain(value).length > columns) return [label, value].forEach((words) => text(words, extra));
    for (const line of rowText(plain(label), plain(value), columns))
      out.push({ text: line, align: 'left', ...extra });
  };
  const rule = () => out.push({ text: '-'.repeat(columns), align: 'left' });
  const heading = (words: string) => {
    rule();
    text(words, { bold: true });
  };

  centre(station.businessName, { bold: true, large: true });
  centre(station.stationName);
  centre(t('report.title'), { bold: true });
  rule();
  row(t('report.tradingDay'), report.tradingDay);
  const worker = workerText(report);
  if (worker) text(worker);
  text(timesText(report));
  for (const state of stateTexts(report)) text(state);

  heading(t('shift.meters'));
  for (const nozzle of report.nozzles) {
    text(nozzleName(nozzle));
    text(meterText(nozzle));
    for (const price of priceTexts(nozzle)) text(price);
    row(soldText(nozzle), `₦${formatNaira(nozzle.valueKobo)}`);
  }
  for (const [label, value] of testLines(report)) row(label, value);
  if (report.latePriceReading) text(t('close.late'));

  heading(t('report.money'));
  for (const [label, value] of moneyRows(report)) row(label, value);
  if (isUncharged(report)) text(t('report.uncharged'));

  heading(t('card.title'));
  for (const [label, value] of cardRows(card)) row(label, value);

  heading(t('report.counts'));
  report.counts.forEach((_, index) => {
    text(countLine(report, index));
    text(decisionText(report, index));
  });
  rule();
  centre(t('report.poweredBy'));
  return out;
}

/** SHF-15: the report's bytes for the printer this phone uses, with the logo made ready for it. */
export function printableReport(
  report: ReportState,
  card: CardReport,
  station: ReportStation,
  choice: PrinterChoice,
): Uint8Array {
  return receiptBytes(reportLayout(report, card, station, RECEIPT_COLUMNS[choice.paper]), {
    logo: choice.logo ? base64ToBytes(choice.logo) : null,
  });
}
