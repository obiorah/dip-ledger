import { formatNaira } from '@dip-ledger/domain';
import { t } from './i18n';
import { basisText, cardText } from './screens/CardTerminals';
import { varianceText } from './screens/CashFigures';
import {
  countText,
  nozzleLines,
  stateTexts,
  timesText,
  workerText,
} from './screens/ShiftReportScreen';
import { isUncharged, type CardReport, type ReportState } from './sync/reports';

// SHF-15: a shift report as a page to share. Made on the device, so it works without a connection.

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
/** Names and comments are typed by people: nothing in them may become markup. */
const esc = (text: string) => text.replace(/[&<>"']/g, (character) => ENTITIES[character]!);
const line = (text: string) => `<p>${esc(text)}</p>`;
const section = (title: string, rows: readonly (readonly [string, string])[], after = '') =>
  `<section><h2>${esc(title)}</h2><table>${rows
    .map(([label, value]) => `<tr><th>${esc(label)}</th><td>${esc(value)}</td></tr>`)
    .join('')}</table>${after}</section>`;
const money = (kobo: bigint) => `₦${formatNaira(kobo)}`;

const STYLE = `
body{font-family:sans-serif;color:#0f1e3d;font-size:13px;margin:24px}
h1{font-size:20px;margin:0 0 4px}
h2{font-size:15px;margin:18px 0 4px}
p{margin:4px 0}
table{width:100%;border-collapse:collapse}
th,td{border-bottom:1px solid #dcd9cf;padding:5px 0;text-align:left;font-weight:normal}
td{text-align:right}
section{break-inside:avoid}`;

export function reportHtml(
  report: ReportState,
  card: CardReport,
  station: { businessName: string; stationName: string },
): string {
  const last = report.counts.at(-1)!;
  const body = [
    `<h1>${esc(t('report.title'))}</h1>`,
    line(`${station.businessName}, ${station.stationName}`),
    line(
      [workerText(report), timesText(report), t('report.tradingDay', { day: report.tradingDay })]
        .filter(Boolean)
        .join(' · '),
    ),
    ...stateTexts(report).map(line),
    ...report.nozzles.map((nozzle) =>
      section(`${nozzle.label} · ${nozzle.productName}`, nozzleLines(nozzle)),
    ),
    report.latePriceReading ? line(t('close.late')) : '',
    section(
      t('report.payments'),
      [
        [t('cash.sales'), money(last.expectedSalesKobo)],
        [t('cash.card'), money(last.cardKobo)],
        [t('cash.transfer'), money(last.transferKobo)],
        [t('cash.expected'), money(last.expectedCashKobo)],
        [t('cash.declared'), money(last.declaredCashKobo)],
        [t('cash.variance'), varianceText(last.varianceKobo)],
      ],
      isUncharged(report) ? line(t('report.uncharged')) : '',
    ),
    section(t('card.title'), [
      ...card.terminals.map(({ label, totalKobo }) => [label, money(totalKobo)] as const),
      [t('card.sales'), money(card.cardSalesKobo)],
      [t('report.cardDifference'), [cardText(card), basisText(card)].filter(Boolean).join(' ')],
    ]),
    `<h2>${esc(t('report.counts'))}</h2>`,
    ...report.counts.map((_, index) => line(countText(report, index))),
  ].join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body>${body}</body></html>`;
}
