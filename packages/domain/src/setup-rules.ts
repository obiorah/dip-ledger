import { parseCsv } from './csv.js';
import { parseQuantity } from './money.js';

// SET-02 to SET-09: rules of station setup and the catalogue.

export const FUEL_UNITS = ['litre', 'kg', 'scm'] as const;
export type FuelUnit = (typeof FUEL_UNITS)[number];

export const VAT_STATUSES = ['standard', 'zero_rated', 'exempt'] as const;
export type VatStatus = (typeof VAT_STATUSES)[number];
export const VAT_STATUS_NAMES: Readonly<Record<VatStatus, string>> = {
  standard: 'Standard',
  zero_rated: 'Zero-rated',
  exempt: 'Exempt',
};

/** SET-07. */
export const MAX_CUSTOM_FIELDS = 10;

export interface StarterCategory {
  key: string;
  name: string;
  /** Offered when adding an item in the category; the tenant may type others. */
  grades: readonly string[];
  sizes: readonly string[];
}

/** SET-09: categories the tenant may load during setup. */
export const STARTER_CATEGORIES: readonly StarterCategory[] = [
  {
    key: 'lubricants',
    name: 'Lubricants',
    grades: ['20W-50', '15W-40', '10W-40', '5W-30', 'SAE 40'],
    sizes: ['1L', '4L', '25L', '208L'],
  },
  { key: 'auto_consumables', name: 'Auto consumables', grades: [], sizes: [] },
  { key: 'fmcg', name: 'FMCG', grades: [], sizes: [] },
];

/** One row of a tank's calibration chart (SET-03). */
export interface CalibrationRow {
  dipMm: number;
  /** Thousandths of the product's unit: millilitres for a product in litres. */
  volumeMilli: bigint;
}

export interface RowProblem {
  /** Counted as the person sees it: from 1, the heading included when there is one. */
  row: number;
  column: string;
  message: string;
}

/** SET-03: at least 2 rows, and both columns go up on every row. */
export function calibrationProblems(rows: readonly CalibrationRow[], firstRow = 1): RowProblem[] {
  if (rows.length < 2)
    return [{ row: firstRow, column: 'Dip (mm)', message: 'A chart needs at least 2 rows.' }];
  const problems: RowProblem[] = [];
  rows.forEach((row, i) => {
    const above = rows[i - 1];
    if (!above) return;
    if (row.dipMm <= above.dipMm)
      problems.push({
        row: firstRow + i,
        column: 'Dip (mm)',
        message: 'The dip must be more than on the row above.',
      });
    if (row.volumeMilli <= above.volumeMilli)
      problems.push({
        row: firstRow + i,
        column: 'Volume',
        message: 'The volume must be more than on the row above.',
      });
  });
  return problems;
}

/** SET-03: a chart typed or read from a CSV file: dip in mm, then volume. The heading row is optional. */
export function parseCalibrationCsv(text: string): {
  rows: CalibrationRow[];
  problems: RowProblem[];
} {
  const rows: CalibrationRow[] = [];
  const problems: RowProblem[] = [];
  const lines = parseCsv(text.trim())
    .map((cells, i) => ({ cells: cells.map((cell) => cell.trim()), row: i + 1 }))
    .filter(({ cells }) => cells.some((cell) => cell !== ''));
  if (lines[0] && !/^\d/.test(lines[0].cells[0] ?? '')) lines.shift();
  for (const { cells, row } of lines) {
    const dip = /^\d{1,6}(?:\.0+)?$/.test(cells[0] ?? '') ? Number.parseInt(cells[0]!, 10) : null;
    const volume = parseQuantity(cells[1] ?? '');
    if (dip === null)
      problems.push({ row, column: 'Dip (mm)', message: 'Enter the dip in whole millimetres.' });
    if (volume === null)
      problems.push({ row, column: 'Volume', message: 'Enter the volume as a number.' });
    if (dip !== null && volume !== null) rows.push({ dipMm: dip, volumeMilli: volume });
  }
  if (problems.length > 0) return { rows, problems };
  return { rows, problems: calibrationProblems(rows, lines[0]?.row ?? 1) };
}
