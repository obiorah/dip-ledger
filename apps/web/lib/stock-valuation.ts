// INV-13: the stock valuation as a spreadsheet file; INV-01: the words for each kind of movement. The
// figures come from the API: nothing is worked out here but formatting.
import { csvCell, formatNaira, formatQuantity } from '@dip-ledger/domain';
import type { StockValuation } from '@dip-ledger/contracts';

/** Millikobo as naira to the kobo, half-up, for showing: the average itself stays exact. */
export function perUnitNaira(millikobo: string): string {
  return formatNaira((BigInt(millikobo) + 500n) / 1000n);
}

/**
 * INV-13: the valuation as CSV: one line per item, then the total. "Cost missing" is written out, never
 * left blank or ₦0. Amounts are plain naira with kobo, so a spreadsheet reads them as numbers.
 */
export function valuationCsv(valuation: StockValuation): string {
  const plain = (kobo: string) => formatNaira(BigInt(kobo)).replaceAll(',', '');
  const lines = [
    ['Station', 'Day', 'Item', 'Unit', 'On hand', 'Average cost (₦)', 'Value (₦)'],
    ...valuation.rows.map((row) => [
      valuation.stationName,
      valuation.day,
      row.productName,
      row.unit,
      formatQuantity(BigInt(row.onHandMilli)),
      row.averageMillikobo === null
        ? 'Cost missing'
        : perUnitNaira(row.averageMillikobo).replaceAll(',', ''),
      row.valueKobo === null ? 'Cost missing' : plain(row.valueKobo),
    ]),
    [valuation.stationName, valuation.day, 'Total', '', '', '', plain(valuation.totalValueKobo)],
    // INV-10 (CTO, 1 Jan): goods on the way from here are in nobody's valuation: below, outside the total.
    ...valuation.onTheWay.rows.map((row) => [
      valuation.stationName,
      valuation.day,
      `On the way from here: ${row.productName}`,
      row.unit,
      formatQuantity(BigInt(row.quantityMilli)),
      '',
      row.valueKobo === null ? 'Cost missing' : plain(row.valueKobo),
    ]),
    ...(valuation.onTheWay.rows.length > 0
      ? [
          [
            valuation.stationName,
            valuation.day,
            'On the way from here, not in the total',
            '',
            '',
            '',
            plain(valuation.onTheWay.totalValueKobo),
          ],
        ]
      : []),
  ];
  return `${lines.map((line) => line.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function valuationFileName(valuation: StockValuation): string {
  const station = valuation.stationName.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `stock-value-${station || 'station'}-${valuation.day}.csv`;
}
