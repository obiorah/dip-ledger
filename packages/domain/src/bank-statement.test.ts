import { describe, expect, it } from 'vitest';
import {
  addableLines,
  guessColumns,
  headingsOf,
  newLines,
  readStatement,
  rememberedColumns,
  statementAmount,
  statementDay,
  statementLineKey,
  type StatementLine,
} from './bank-statement.js';
import { parseCsv } from './csv.js';
import { matchCandidates, type Matchable } from './transfer-matches.js';

const TODAY = '2027-01-10';
const read = (text: string, leaveOut: number[] = []) =>
  readStatement(text, guessColumns(parseCsv(text))!, TODAY, leaveOut);

describe('RPT-09 a date in a statement', () => {
  it.each([
    ['05/01/2027', '2027-01-05'],
    ['5/1/27', '2027-01-05'],
    ['05-01-2027', '2027-01-05'],
    ['05.01.2027', '2027-01-05'],
    ['05-Jan-2027', '2027-01-05'],
    ['5 January 2027', '2027-01-05'],
    ['05-JAN-27', '2027-01-05'],
    ['05/01/2027 14:33:10', '2027-01-05'],
    ['05/01/2027 2:33 PM', '2027-01-05'],
    ['2027-01-05', '2027-01-05'],
    ['2027-01-05T10:00:00', '2027-01-05'],
    ['29/02/2028', '2028-02-29'],
  ])('RPT-09 reads %s day first', (text, day) => expect(statementDay(text)).toBe(day));

  it.each([
    '01/13/2027',
    '31/02/2027',
    '29/02/2027',
    '0/1/2027',
    'yesterday',
    '',
    '45000',
    '5 Foo 2027',
  ])('RPT-09 refuses "%s"', (text) => expect(statementDay(text)).toBeNull());
});

describe('RPT-09 an amount in a statement', () => {
  it.each([
    ['1250.5', 125050n],
    ['₦1,250.50', 125050n],
    ['NGN 1,250.50', 125050n],
    ['N1,250', 125000n],
    ['(1,250.50)', -125050n],
    ['(₦1,250.50)', -125050n],
    ['-1,250.50', -125050n],
    ['-₦1,250.50', -125050n],
    ['₦-1,250.50', -125050n],
    ['1,250.50-', -125050n],
    ['\u22121,250.50', -125050n],
    ['1,250.50 DR', -125050n],
    ['1,250.50CR', 125050n],
    ['+5', 500n],
    ['0.1', 10n],
    // Floating point would make these something else.
    ['90,071,992,547,409.93', 9007199254740993n],
    ['0.29', 29n],
  ])('RPT-09 reads %s exactly', (text, kobo) => expect(statementAmount(text)).toBe(kobo));

  it.each([
    '',
    '1,25',
    '1.234',
    '1,2500.00',
    '--5',
    '(-5)',
    '(5) DR',
    '=1+1',
    '1e5',
    '₦',
    '5 5',
    '0x10',
    '99999999999999999',
  ])('RPT-09 refuses "%s"', (text) => expect(statementAmount(text)).toBeNull());
});

const STATEMENT = `Zenith Bank Plc,,,,
Account Name:,SUNRISE FUELS LTD,,,
,,,,
Trans Date,Narration,Reference,Debit,Credit,Balance
,Opening balance,,,,"1,000,000.00"
05/01/2027,"TRF FROM ADE, OLA",000123,,"₦25,000.00","1,025,000.00"
05/01/2027,"SAID ""THANKS""",000124,,7500.50,"1,032,500.50"
06/01/2027,=HYPERLINK(0),000125,"(1,000.00)",,"1,031,500.50"
06/01/2027,CHARGES,,52.50,-,"1,031,448.00"

`;

describe('RPT-09 reading a statement', () => {
  it('RPT-09 finds the headings under the account’s details and reads credit and debit apart', () => {
    expect(guessColumns(parseCsv(STATEMENT))).toEqual({
      headingRow: 4,
      date: 0,
      amount: null,
      credit: 4,
      debit: 3,
      narration: 1,
      reference: 2,
    });
    const { lines, problems, passedOver } = read(STATEMENT);
    expect(problems).toEqual([]);
    expect(passedOver).toBe(1);
    expect(lines).toEqual([
      {
        row: 6,
        day: '2027-01-05',
        amountKobo: 2500000n,
        narration: 'TRF FROM ADE, OLA',
        reference: '000123',
      },
      {
        row: 7,
        day: '2027-01-05',
        amountKobo: 750050n,
        narration: 'SAID "THANKS"',
        reference: '000124',
      },
      // A formula is a piece of text like any other.
      {
        row: 8,
        day: '2027-01-06',
        amountKobo: -100000n,
        narration: '=HYPERLINK(0)',
        reference: '000125',
      },
      { row: 9, day: '2027-01-06', amountKobo: -5250n, narration: 'CHARGES', reference: null },
    ]);
  });

  it('RPT-09 reads one signed amount column, with semicolons and Windows line ends', () => {
    const { lines, problems } = read(
      'Date;Details;Amount\r\n05/01/2027;A;100\r\n06/01/2027;B;-5,5\r\n',
    );
    expect(lines).toHaveLength(1);
    expect(problems).toEqual([
      { row: 3, column: 'Amount', message: 'Not an amount in naira and kobo' },
    ]);
  });

  it('RPT-09 names each bad line with its number and reason, and never what it says', () => {
    const text = `Date,Narration,Debit,Credit
13/25/2027,SECRET NAME,,100
05/01/2027,SECRET NAME,,SECRET
05/01/2027,SECRET NAME,5,5
05/01/2027,SECRET NAME,,
11/01/2027,SECRET NAME,,5
,SECRET NAME,,5
05/01/2027,SECRET NAME,,5,000.00
05/01/2027,FINE,,5`;
    const { lines, problems } = read(text);
    expect(problems.map(({ row, column }) => [row, column])).toEqual([
      [2, 'Date'],
      [3, 'Credit'],
      [4, 'Amount'],
      [5, 'Amount'],
      [6, 'Date'],
      [7, 'Date'],
      // "5,000.00" without quotes would have read as ₦5.
      [8, 'Row'],
    ]);
    expect(JSON.stringify(problems)).not.toContain('SECRET');
    expect(lines.map((line) => line.row)).toEqual([9]);
    // The person may leave them out by hand.
    expect(read(text, [2, 3, 4, 5, 6, 7, 8]).problems).toEqual([]);
  });

  it('RPT-09 says so when a quote swallows the lines after it', () => {
    const open = 'Date,Narration,Amount\n05/01/2027,"ADE,100\n06/01/2027,OLA,200\n';
    expect(read(open).problems.length).toBeGreaterThan(0);
    const closedLater =
      'Date,Narration,Amount\n05/01/2027,"ADE,100\n06/01/2027,OLA,200\n07/01/2027,X",300\n';
    expect(read(closedLater).problems).toMatchObject([{ row: 2, column: 'Row' }]);
    const twoLines = 'Date,Narration,Amount\n05/01/2027,"ADE\nOLA, LAGOS",100\n';
    expect(read(twoLines)).toMatchObject({
      problems: [],
      lines: [{ narration: 'ADE OLA, LAGOS' }],
    });
  });

  it('RPT-09 refuses an empty file and one without lines', () => {
    expect(guessColumns(parseCsv(''))).toBeNull();
    expect(read('Date,Narration,Amount\n').problems).toMatchObject([{ column: 'File' }]);
  });

  it('RPT-09 knows the same headings again, on another row too', () => {
    const rows = parseCsv(STATEMENT);
    const columns = { ...guessColumns(rows)!, reference: null };
    const last = { columns, headings: headingsOf(rows[3]) };
    expect(rememberedColumns(rows.slice(2), last)).toEqual({ ...columns, headingRow: 2 });
    expect(rememberedColumns(parseCsv('Date,Narration,Amount'), last)).toBeNull();
  });
});

const line = (day: number, amountKobo = 500000n, narration = 'TRF'): StatementLine => ({
  row: 0,
  day: `2027-01-${String(day).padStart(2, '0')}`,
  amountKobo,
  narration,
  reference: null,
});
const numbered = (lines: StatementLine[]) => lines.map((each, i) => ({ ...each, row: i + 2 }));
/** What an account knows after these statements, as the service reads it. */
function store(...statements: StatementLine[][]) {
  const known = new Map<string, number>();
  const earlier = statements.map((lines) => {
    for (const each of lines)
      known.set(statementLineKey(each), (known.get(statementLineKey(each)) ?? 0) + 1);
    const days = lines.map((each) => each.day).sort();
    return { from: days[0]!, to: days.at(-1)! };
  });
  return { known, earlier };
}
const sorted = (lines: StatementLine[], { known, earlier }: ReturnType<typeof store>) =>
  newLines(numbered(lines), known, earlier).map(({ line: each, add, unsure }) => [
    each.day.slice(-2),
    add,
    unsure,
  ]);

describe('RPT-09 the same or an overlapping statement', () => {
  it('RPT-09 a first statement is all new, two identical transfers on a day both stay', () => {
    expect(sorted([line(1), line(1), line(3)], store())).toEqual([
      ['01', 2, false],
      ['03', 1, false],
    ]);
  });

  it('RPT-09 the days both statements hold whole are not doubled', () => {
    const january = [line(1), line(2), line(3), line(3), line(4), line(5)];
    expect(sorted(january, store(january))).toEqual([
      ['01', 0, true],
      ['02', 0, false],
      ['03', 0, false],
      ['04', 0, false],
      ['05', 0, true],
    ]);
  });

  it('RPT-09 a day cut short in the first statement is completed by the second', () => {
    // The first was made on the 3rd at noon; the second runs on, and has the 3rd whole.
    const first = store([line(1), line(3)]);
    expect(sorted([line(2), line(3), line(3), line(5)], first)).toEqual([
      ['02', 1, false],
      ['03', 1, false],
      ['05', 1, false],
    ]);
  });

  it('RPT-09 on a day at the edge of both, only the person can say', () => {
    // One ended at noon on the 3rd, the other starts at noon: one transfer seen twice, or two?
    const [group] = newLines(
      numbered([line(3), line(7)]),
      ...(() => {
        const { known, earlier } = store([line(1), line(3)]);
        return [known, earlier] as const;
      })(),
    );
    expect(group).toMatchObject({ inFile: 1, known: 1, add: 0, unsure: true });
    expect(addableLines(group!)).toEqual({ least: 0, most: 1 });
    expect(addableLines({ inFile: 3, known: 1 })).toEqual({ least: 2, most: 3 });
  });
});

describe('RPT-09 BR-SHF-10 which transfers fit which lines', () => {
  const at = (id: string, day: number, amountKobo = 100n): Matchable => ({
    id,
    day: `2027-01-${String(day).padStart(2, '0')}`,
    amountKobo,
  });

  it('RPT-09 suggests one transfer and one line of the same amount within a day', () => {
    const { suggested, linesFor, recordsFor } = matchCandidates(
      [at('same day', 5), at('day before', 7, 200n), at('two days', 5, 300n), at('other', 5, 999n)],
      [at('a', 5), at('b', 8, 200n), at('c', 7, 300n), at('d', 5, 998n)],
    );
    expect(suggested).toEqual([
      { recordId: 'same day', lineId: 'a' },
      { recordId: 'day before', lineId: 'b' },
    ]);
    expect([linesFor.size, recordsFor.size]).toEqual([0, 0]);
  });

  it('RPT-09 suggests nothing when several fit on either side', () => {
    const two = matchCandidates([at('r1', 5), at('r2', 5)], [at('a', 5)]);
    expect(two.suggested).toEqual([]);
    expect(two.recordsFor.get('a')).toEqual(['r1', 'r2']);
    // r1 fits only a, but a also fits r2, which also fits b: nobody can be sure.
    const chain = matchCandidates([at('r1', 4), at('r2', 6)], [at('a', 5), at('b', 7)]);
    expect(chain.suggested).toEqual([]);
    expect(chain.linesFor.get('r2')).toEqual(['a', 'b']);
  });
});

it('NFR-03 RPT-09 a cell of any length is read in no time', () => {
  const long = 2_000_000;
  const started = performance.now();
  for (const filler of [' ', '1', '(', '-', ' 1:00'])
    for (const cell of [`1${filler.repeat(long)}x`, filler.repeat(long)]) {
      statementDay(cell);
      expect(statementAmount(cell)).toBeNull();
      guessColumns([[cell, cell]]);
    }
  expect(performance.now() - started).toBeLessThan(3000);
});
