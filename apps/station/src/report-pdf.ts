import { formatNaira } from '@dip-ledger/domain';
import { color, font } from '@dip-ledger/ui';
import { t } from './i18n';
import { PDF_FONTS } from './pdf-fonts';
import { basisText, cardText, changeText } from './screens/CardTerminals';
import { varianceText } from './screens/CashFigures';
import {
  countText,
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
import { shopLines } from './till/shop-takings';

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

/** SHF-15 (05-review "Meters"): each nozzle with its meters and price, its litres and value, then pump tests. */
const meters = (report: ReportState) =>
  `<section><h2>${esc(t('shift.meters'))}</h2><table>${report.nozzles
    .map(
      (nozzle) =>
        `<tr><th>${[nozzleName(nozzle), meterText(nozzle), ...priceTexts(nozzle)]
          .map(esc)
          .join(
            '<br>',
          )}</th><td>${esc(soldText(nozzle))}<br>${esc(money(nozzle.valueKobo))}</td></tr>`,
    )
    .join('')}${testLines(report)
    .map(([label, value]) => `<tr><th>${esc(label)}</th><td>${esc(value)}</td></tr>`)
    .join('')}</table></section>`;

/** A face embedded in the page, so the PDF looks the same with no connection and on any phone. */
const fontFace = (family: string, weight: number, woff2: string) =>
  `@font-face{font-family:"${family}";font-weight:${weight};font-style:normal;` +
  `src:url(data:font/woff2;base64,${woff2}) format("woff2")}`;

// NFR-16: the colours and faces of @dip-ledger/ui, as the --dl-* variables of tokens.css, and only the weights
// used here: display 700 (business name, headings), body 400 (text), figures 500 (every amount and reading).
const STYLE = [
  fontFace(font.display.family, 700, PDF_FONTS.display700),
  fontFace(font.body.family, 400, PDF_FONTS.body400),
  fontFace(font.figures.family, 500, PDF_FONTS.figures500),
  `:root{--dl-ink:${color.ink};--dl-slate:${color.slate};--dl-line:${color.line};` +
    `--dl-font-display:"${font.display.family}",sans-serif;--dl-font-body:"${font.body.family}",sans-serif;` +
    `--dl-font-figures:"${font.figures.family}",monospace}`,
  `
body{font-family:var(--dl-font-body);font-weight:400;color:var(--dl-ink);font-size:13px;margin:24px}
h1,h2,.business{font-family:var(--dl-font-display);font-weight:700}
h1{font-size:18px;margin:0 0 4px}
h2{font-size:15px;margin:18px 0 4px}
p{margin:4px 0}
.print-header{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;border-bottom:1px solid var(--dl-line);padding-bottom:8px;margin-bottom:16px}
.business{font-size:20px}
.logo{display:block;max-width:180px;max-height:60px;margin-bottom:6px}
.powered-by{display:flex;align-items:center;gap:4px;color:var(--dl-slate);font-size:10px;white-space:nowrap}
.powered-by svg{width:12px;height:12px}
table{width:100%;border-collapse:collapse}
th,td{border-bottom:1px solid var(--dl-line);padding:5px 0;text-align:left;font-weight:400;vertical-align:top}
td{text-align:right;font-family:var(--dl-font-figures);font-weight:500}
section{break-inside:avoid}`,
].join('\n');

/** docs/brand/logo/dipledger-gauge-mono.svg: the one-colour gauge, drawn in the text colour. */
const GAUGE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" aria-hidden="true"><g>' +
  '<rect x="22" y="9" width="12" height="46" rx="6" fill="none" stroke="currentColor" stroke-width="3"/>' +
  '<rect x="25" y="30" width="6" height="22" rx="3" fill="currentColor"/>' +
  '<path d="M36 18H42M36 26H40M36 34H42" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>' +
  '</g></svg>';

/** Who the report is headed by. */
export interface ReportStation {
  businessName: string;
  stationName: string;
  /** NFR-25: the business's logo as a data address, when this phone has it. */
  logo?: string | null;
}

/** SHF-15: how the expected cash comes about and what was declared, as the PDF and the printed report give it. */
export function moneyRows(report: ReportState): (readonly [string, string])[] {
  const last = report.counts.at(-1)!;
  const shop = shopLines(last, report.shop);
  return [
    [t('cash.sales'), money(last.expectedSalesKobo)],
    [t('cash.card'), money(last.cardKobo)],
    [t('cash.transfer'), money(last.transferKobo)],
    ...shop.before,
    [t('cash.expected'), money(last.expectedCashKobo)],
    [t('cash.declared'), money(last.declaredCashKobo)],
    [t('cash.variance'), varianceText(last.varianceKobo)],
    // EXP1-03: an expense decided after the count; the count stays as it was.
    ...((last.afterExpenses
      ? [
          [t('cash.expectedAfter'), money(last.afterExpenses.expectedCashKobo)],
          [t('cash.varianceAfter'), varianceText(last.afterExpenses.varianceKobo)],
        ]
      : []) as [string, string][]),
    ...shop.after,
  ];
}

/** SHF-15, BR-SHF-09: the terminals' totals against the card sales. */
export function cardRows(card: CardReport): (readonly [string, string])[] {
  return [
    ...card.terminals.flatMap(({ label, totalKobo, changes }) => [
      [label, money(totalKobo)] as const,
      ...(changes ?? []).map((change) => [t('card.corrected'), changeText(change)] as const),
    ]),
    [t('card.sales'), money(card.cardSalesKobo)],
    [t('report.cardDifference'), [cardText(card), basisText(card)].filter(Boolean).join(' ')],
  ];
}

/**
 * NFR-16: a tenant's report is headed by the tenant, as the web printout is (PrintHeader): the business, then the
 * station and trading day, with Dip Ledger only as a small "Powered by" mark.
 */
const header = ({ businessName, stationName, logo }: ReportStation, tradingDay: string) =>
  `<div class="print-header"><div>${logo ? `<img class="logo" alt="" src="${esc(logo)}">` : ''}` +
  `<div class="business">${esc(businessName)}</div>` +
  `<div>${esc(t('report.headerLine', { station: stationName, day: tradingDay }))}</div></div>` +
  `<div class="powered-by">${GAUGE}${esc(t('report.poweredBy'))}</div></div>`;

export function reportHtml(report: ReportState, card: CardReport, station: ReportStation): string {
  const body = [
    header(station, report.tradingDay),
    `<h1>${esc(t('report.title'))}</h1>`,
    line([workerText(report), timesText(report)].filter(Boolean).join(' · ')),
    ...stateTexts(report).map(line),
    meters(report),
    report.latePriceReading ? line(t('close.late')) : '',
    section(
      t('report.money'),
      moneyRows(report),
      isUncharged(report) ? line(t('report.uncharged')) : '',
    ),
    section(t('card.title'), cardRows(card)),
    `<h2>${esc(t('report.counts'))}</h2>`,
    ...report.counts.map((_, index) => line(countText(report, index))),
  ].join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body>${body}</body></html>`;
}

/**
 * SHF-15 (P1.4 walk): the shared file's name, such as "Shift report Ikeja 2026-12-28 Halima Sani.pdf",
 * in place of the UUID the PDF is printed under. Characters Android or a computer refuses in a name
 * (\ / : * ? " < > | and control characters) become spaces, and the name stays short.
 */
export function reportFileName(
  report: Pick<ReportState, 'tradingDay' | 'attendantName'>,
  stationName: string,
): string {
  const words = [t('report.title'), stationName, report.tradingDay, report.attendantName ?? '']
    .join(' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .replace(/[\s.]+$/, '');
  return `${words}.pdf`;
}
