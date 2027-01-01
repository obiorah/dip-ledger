// RPT-09 (P1.7, ADR 0026): reading a bank's statement from CSV text. Every cell is text and stays text: nothing in the
// file is ever run or calculated, and amounts go from digits to kobo without floating point. A problem names the row,
// the column and the reason, never what the cell says: statement lines are customers' names and amounts.
import { csvHasOpenQuote, parseCsv } from './csv.js';
import { parseNaira } from './money.js';
import type { RowProblem } from './setup-rules.js';

/** The largest file, as UTF-8 bytes, and the most lines in it: months of a busy account. */
export const STATEMENT_MAX_BYTES = 1_500_000;
export const STATEMENT_MAX_LINES = 10_000;
/** How much of a narration or a reference is kept. */
export const STATEMENT_TEXT_MAX = 500;
/** More problems than this are counted, not listed. */
const PROBLEMS_SHOWN = 50;
/** How far down the headings are looked for: statements open with the account's name, number and period. */
const HEADINGS_WITHIN = 40;

/** Which column holds what, counted from 0. Either one signed amount, or money in and money out apart. */
export interface StatementColumns {
  /** The row with the headings, counted from 1 as the person sees it. The lines start under it. */
  headingRow: number;
  date: number;
  amount: number | null;
  credit: number | null;
  debit: number | null;
  narration: number;
  reference: number | null;
}

export interface StatementLine {
  /** Its row in the file, from 1. */
  row: number;
  /** YYYY-MM-DD. */
  day: string;
  /** Money in is above zero, money out below. */
  amountKobo: bigint;
  narration: string;
  reference: string | null;
}

const filled = (row: readonly string[]) => row.some((cell) => cell.trim() !== '');
/** The row's length without the empty cells at its end. */
function width(row: readonly string[]): number {
  let length = row.length;
  while (length > 0 && row[length - 1]!.trim() === '') length--;
  return length;
}

const WORDS: Record<'date' | 'amount' | 'credit' | 'debit' | 'narration' | 'reference', RegExp[]> =
  {
    date: [/^(transaction|trans|tran|txn|posted|posting|entry)[ ./-]*date$/, /^date$/, /date/],
    credit: [/^(credit|credits|deposit|deposits|lodgement|lodgements|money in|paid in)\b/],
    debit: [/^(debit|debits|withdrawal|withdrawals|money out|paid out)\b/],
    amount: [/^(transaction |txn )?amount\b/],
    narration: [/narration/, /description/, /details/, /particulars/, /remark/],
    reference: [/reference/, /^ref\b/, /instrument|cheque|session/],
  };

const heading = (cell: string) =>
  cell.trim().slice(0, LONGEST_HEADING).toLowerCase().replace(/\s+/g, ' ');

/** The columns as the headings read, or null when they do not say enough. The person can change each of them. */
export function guessColumns(rows: readonly (readonly string[])[]): StatementColumns | null {
  for (const [index, row] of rows.slice(0, HEADINGS_WITHIN).entries()) {
    const cells = row.map(heading);
    const find = (of: keyof typeof WORDS): number | null => {
      for (const words of WORDS[of]) {
        const at = cells.findIndex((cell) => words.test(cell));
        if (at >= 0) return at;
      }
      return null;
    };
    const date = find('date');
    const narration = find('narration');
    const credit = find('credit');
    const debit = find('debit');
    const amount = credit !== null && debit !== null ? null : find('amount');
    if (date === null || narration === null) continue;
    if (amount === null && (credit === null || debit === null)) continue;
    return {
      headingRow: index + 1,
      date,
      amount,
      credit: amount === null ? credit : null,
      debit: amount === null ? debit : null,
      narration,
      reference: find('reference'),
    };
  }
  return null;
}

/** The headings of a row, to know the same layout again. */
export const headingsOf = (row: readonly string[] | undefined): string[] =>
  (row ?? []).slice(0, width(row ?? [])).map(heading);

/** Last time's columns, if the file has the same headings; they may be on another row. */
export function rememberedColumns(
  rows: readonly (readonly string[])[],
  last: { columns: StatementColumns; headings: readonly string[] } | null,
): StatementColumns | null {
  if (!last || last.headings.length === 0) return null;
  const at = rows
    .slice(0, HEADINGS_WITHIN)
    .findIndex((row) => headingsOf(row).join('\n') === last.headings.join('\n'));
  return at < 0 ? null : { ...last.columns, headingRow: at + 1 };
}

/** More than any date or amount is written with. A longer cell is neither, and is not looked at further (NFR-03). */
const LONGEST_VALUE = 64;
/** More than any heading is written with. */
const LONGEST_HEADING = 200;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * A statement's date, day first as Nigerian banks write it: 05/01/2027, 5-1-27, 05-Jan-2027, or 2027-01-05. A time
 * after it is left out. Null when it is none of these, or no day of the calendar.
 */
export function statementDay(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.length > LONGEST_VALUE) return null;
  const cell = trimmed.replace(/[ T]+\d{1,2}:\d{2}(:\d{2})?(\.\d+)?( ?[ap]m)?$/i, '');
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(cell);
  const dayFirst = /^(\d{1,2})[ /.-]+(\d{1,2}|[a-z]{3,9})[ /.,-]+(\d{4}|\d{2})$/i.exec(cell);
  const [year, month, day] = iso
    ? [iso[1]!, iso[2]!, iso[3]!]
    : dayFirst
      ? [dayFirst[3]!, dayFirst[2]!, dayFirst[1]!]
      : [];
  if (!year || !month || !day) return null;
  const monthNumber = /^\d/.test(month)
    ? Number(month)
    : MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1;
  const fullYear = year.length === 2 ? `20${year}` : year;
  const found = `${fullYear}-${String(monthNumber).padStart(2, '0')}-${day.padStart(2, '0')}`;
  const at = new Date(`${found}T00:00:00Z`);
  // 31 February rolls over to March in a Date: then it is not the day that was typed.
  return Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== found ? null : found;
}

/**
 * An amount as a statement writes it, in kobo: "₦1,250.50", "(1,250.50)" and "-1,250.50" and "1,250.50 DR" below zero.
 * Null when it is not an amount in naira and kobo.
 */
export function statementAmount(text: string): bigint | null {
  let cell = text.trim();
  if (cell.length > LONGEST_VALUE) return null;
  cell = cell.replace(/\u2212/g, '-');
  let below = false;
  const bracket = /^\((.*)\)$/.exec(cell);
  if (bracket) {
    below = true;
    cell = bracket[1]!.trim();
  }
  const side = /\s*(cr|dr)\.?$/i.exec(cell);
  if (side) {
    if (side[1]!.toLowerCase() === 'dr') {
      if (below) return null;
      below = true;
    }
    cell = cell.slice(0, side.index);
  }
  const sign = (at: RegExp) => {
    const found = at.exec(cell);
    if (!found) return true;
    cell = cell.replace(at, '').trim();
    if (found[0].includes('+')) return true;
    if (below) return false;
    below = true;
    return true;
  };
  if (!sign(/^[+-]/)) return null;
  cell = cell.replace(/^(₦|NGN|N)\s*/i, '');
  if (!sign(/^[+-]|-$/)) return null;
  const kobo = parseNaira(cell);
  if (kobo === null || kobo >= 10n ** 17n) return null;
  return below ? -kobo : kobo;
}

/** A cell that swallowed rows, because a quote in it was never closed. */
function swallowedRows(cell: string, columns: number): boolean {
  return cell
    .split(/\r\n|\r|\n/)
    .slice(1)
    .some((line) => columns > 2 && line.split(/[,;\t]/).length >= columns);
}

export interface ReadStatement {
  lines: StatementLine[];
  problems: RowProblem[];
  /** Problems past those listed. */
  moreProblems: number;
  /** Rows without a date and an amount, such as an opening balance: not lines, and no problem. */
  passedOver: number;
}

/**
 * The lines under the headings. When there is any problem nothing may be imported: the person mends the file or leaves
 * that row out (`leaveOut`) themselves.
 */
export function readStatement(
  text: string,
  columns: StatementColumns,
  today: string,
  leaveOut: readonly number[] = [],
): ReadStatement {
  const rows = parseCsv(text);
  const lines: StatementLine[] = [];
  const problems: RowProblem[] = [];
  let count = 0;
  let passedOver = 0;
  const problem = (row: number, column: string, message: string) => {
    count++;
    if (problems.length < PROBLEMS_SHOWN) problems.push({ row, column, message });
  };
  const columnCount = Math.max(
    width(rows[columns.headingRow - 1] ?? []),
    1 +
      Math.max(
        columns.date,
        columns.amount ?? 0,
        columns.credit ?? 0,
        columns.debit ?? 0,
        columns.narration,
        columns.reference ?? 0,
      ),
  );
  if (csvHasOpenQuote(text))
    problem(rows.length, 'File', 'A quote is opened and never closed, so lines may be missing');

  for (const [index, cells] of rows.entries()) {
    const row = index + 1;
    if (row <= columns.headingRow || !filled(cells) || leaveOut.includes(row)) continue;
    const cell = (at: number | null) => (at === null ? '' : (cells[at] ?? '').trim());
    const dateText = cell(columns.date);
    const amounts = [columns.amount, columns.credit, columns.debit].map(cell);
    if (dateText === '' && amounts.every((each) => each === '')) {
      passedOver++;
      continue;
    }
    if (cells.some((each) => swallowedRows(each, columnCount))) {
      problem(row, 'Row', 'A quote is not closed, so this row runs on into the next ones');
      continue;
    }
    if (width(cells) > columnCount) {
      problem(row, 'Row', 'It has more cells than the headings: a comma is not in quotes');
      continue;
    }
    const day = statementDay(dateText);
    if (day === null)
      problem(row, 'Date', dateText === '' ? 'The date is missing' : 'Not a date, day first');
    else if (day > today) problem(row, 'Date', 'The date is after today');
    const amountKobo = lineAmount(cell, columns, (column, message) =>
      problem(row, column, message),
    );
    const narration = cell(columns.narration).replace(/\s+/g, ' ').slice(0, STATEMENT_TEXT_MAX);
    const reference = cell(columns.reference).replace(/\s+/g, ' ').slice(0, STATEMENT_TEXT_MAX);
    if (day === null || day > today || amountKobo === null) continue;
    lines.push({ row, day, amountKobo, narration, reference: reference || null });
  }
  if (lines.length > STATEMENT_MAX_LINES)
    problem(
      columns.headingRow + STATEMENT_MAX_LINES + 1,
      'File',
      'More than 10,000 lines. Import a shorter period',
    );
  if (lines.length === 0 && count === 0)
    problem(columns.headingRow, 'File', 'There are no lines under the headings');
  return { lines, problems, moreProblems: count - problems.length, passedOver };
}

function lineAmount(
  cell: (at: number | null) => string,
  columns: StatementColumns,
  problem: (column: string, message: string) => void,
): bigint | null {
  const NOT_AN_AMOUNT = 'Not an amount in naira and kobo';
  const read = (at: number | null, column: string): bigint | null | undefined => {
    const text = cell(at);
    // Banks write a dash for "none".
    if (text === '' || /^[-–—]$/.test(text)) return 0n;
    const kobo = statementAmount(text);
    if (kobo === null) problem(column, NOT_AN_AMOUNT);
    return kobo ?? undefined;
  };
  if (columns.amount !== null) {
    const kobo = read(columns.amount, 'Amount');
    if (kobo === undefined) return null;
    if (kobo === 0n) problem('Amount', 'The amount is missing or zero');
    return kobo || null;
  }
  const credit = read(columns.credit, 'Credit');
  const debit = read(columns.debit, 'Debit');
  if (credit === undefined || debit === undefined || credit === null || debit === null) return null;
  if (credit !== 0n && debit !== 0n) {
    problem('Amount', 'Both a credit and a debit');
    return null;
  }
  if (credit === 0n && debit === 0n) {
    problem('Amount', 'Neither a credit nor a debit');
    return null;
  }
  // Some banks write money out with a minus in its own column, some without.
  return credit !== 0n ? credit : debit > 0n ? -debit : debit;
}

/** What makes two lines the same, as far as a statement can say: day, amount, narration and reference. */
export function statementLineKey(line: Omit<StatementLine, 'row'>): string {
  return [
    line.day,
    line.amountKobo.toString(),
    line.narration.toLowerCase(),
    (line.reference ?? '').toLowerCase(),
  ].join('\n');
}

/** Lines that are the same, with how many the file has and how many are imported already. */
export interface SameLines {
  /** The first one's row in the file: the group's name while the file is being imported. */
  row: number;
  line: StatementLine;
  inFile: number;
  known: number;
  /** What to add when the statements alone can say it. */
  add: number;
  /** Whether only the person can say how many are new. */
  unsure: boolean;
}

/**
 * RPT-09: which lines of a file are new, when an overlapping statement of the account was imported before. Two real
 * transfers that look the same both stay; the same one read twice does not.
 *
 * A statement is taken to hold every line of the days strictly between its first and last. So on a day that is inside
 * this file, the file's count is the true one, and on a day inside an earlier statement that one's is. A day at the
 * edge of both may have been cut short in each, at different hours: then nobody but the person can tell.
 */
export function newLines(
  lines: readonly StatementLine[],
  known: ReadonlyMap<string, number>,
  earlier: readonly { from: string; to: string }[],
): SameLines[] {
  const groups = new Map<string, { line: StatementLine; inFile: number }>();
  let from = '9999-12-31';
  let to = '';
  for (const line of lines) {
    if (line.day < from) from = line.day;
    if (line.day > to) to = line.day;
    const key = statementLineKey(line);
    const group = groups.get(key);
    if (group) group.inFile++;
    else groups.set(key, { line, inFile: 1 });
  }
  const inside = (day: string, of: { from: string; to: string }) => of.from < day && day < of.to;
  return [...groups].map(([key, { line, inFile }]) => {
    const before = known.get(key) ?? 0;
    const sure =
      before === 0 ||
      inside(line.day, { from, to }) ||
      earlier.some((each) => inside(line.day, each));
    return {
      row: line.row,
      line,
      inFile,
      known: before,
      add: inFile > before ? inFile - before : 0,
      unsure: !sure,
    };
  });
}

/** The fewest and the most lines of an unsure group that can be new. */
export const addableLines = ({ inFile, known }: Pick<SameLines, 'inFile' | 'known'>) => ({
  least: inFile > known ? inFile - known : 0,
  most: inFile,
});
