import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { BankLine, StatementPreview, TransferRecord } from '@dip-ledger/contracts';
import { StatementCheck } from '../components/bank-statements';
import { TransferLists } from '../components/bank-transfers';
import { columnsComplete, signedNaira, statementText, withColumn } from '../lib/banking';

const columns = {
  headingRow: 1,
  date: 0,
  narration: 1,
  amount: null,
  credit: 2,
  debit: 3,
  reference: null,
};
const preview = (more: Partial<StatementPreview> = {}): StatementPreview => ({
  rows: [
    ['Date', 'Details', 'In', 'Out'],
    ['05/01/2027', 'ADE', '500', ''],
  ],
  columns,
  remembered: false,
  lines: [{ row: 2, day: '2027-01-05', amountKobo: '50000', narration: 'ADE', reference: null }],
  problems: [],
  moreProblems: 0,
  summary: {
    from: '2027-01-05',
    to: '2027-01-05',
    lines: 1,
    inKobo: '50000',
    outKobo: '0',
    added: 1,
    known: 0,
    passedOver: 0,
  },
  unsure: [],
  ...more,
});
const check = (shown: StatementPreview, answers = new Map<number, number>()) => {
  const nothing = () => undefined;
  return renderToStaticMarkup(
    <StatementCheck
      preview={shown}
      columns={shown.columns}
      leaveOut={[]}
      answers={answers}
      busy={false}
      onColumns={nothing}
      onLeaveOut={nothing}
      onAnswer={nothing}
      onImport={nothing}
    />,
  );
};

describe('RPT-09 checking a statement before it is imported', () => {
  it('RPT-09 writes money out with the minus first', () =>
    expect([signedNaira('-5250'), signedNaira('5250')]).toEqual(['-₦52.50', '₦52.50']));

  it('RPT-09 shows the first lines and how many are new', () => {
    const html = check(preview());
    expect(html).toContain('ADE');
    expect(html).toContain('₦500.00');
    expect(html).toContain('Import 1 new line');
  });

  it('RPT-09 with a bad line names it and offers no import', () => {
    const html = check(
      preview({
        problems: [{ row: 2, column: 'Date', message: 'Not a date, day first' }],
        summary: null,
      }),
    );
    expect(html).toContain('Row 2, Date: Not a date, day first');
    expect(html).toContain('Leave out row 2');
    expect(html).not.toContain('new line');
  });

  it('RPT-09 waits for the person where lines may be known already', () => {
    const unsure = preview({
      summary: { ...preview().summary!, added: 0 },
      unsure: [
        {
          row: 2,
          day: '2027-01-05',
          amountKobo: '50000',
          narration: 'ADE',
          reference: null,
          inFile: 1,
          known: 1,
          least: 0,
          most: 1,
        },
      ],
    });
    expect(check(unsure)).toMatch(/disabled=""[^>]*>Import 0 new lines/);
    expect(check(unsure, new Map([[2, 1]]))).toMatch(/class="btn">Import 1 new line/);
  });

  it('RPT-09 takes one amount column or credit and debit, never both', () => {
    const one = withColumn(columns, 'amount', 2);
    expect([one.amount, one.credit, one.debit]).toEqual([2, null, null]);
    expect(columnsComplete(one)).toBe(true);
    const half = withColumn(one, 'credit', 2);
    expect([half.amount, columnsComplete(half)]).toEqual([null, false]);
  });

  it('RPT-09 refuses an Excel file and one that is too large, before it is sent', async () => {
    await expect(statementText(new File(['x'], 'jan.xlsx'))).rejects.toThrow('save it as CSV');
    await expect(statementText(new File(['"'.repeat(1_000_000)], 'jan.csv'))).rejects.toThrow(
      '1.5 MB',
    );
    expect(await statementText(new File(['a,b'], 'jan.csv'))).toBe('a,b');
  });
});

const line = (id: string, more: Partial<BankLine> = {}): BankLine => ({
  id,
  accountText: 'Zenith, Main',
  day: '2027-01-05',
  amountKobo: '50000',
  narration: `Narration ${id}`,
  reference: null,
  ...more,
});
const record = (id: string, more: Partial<TransferRecord> = {}): TransferRecord => ({
  kind: 'fuel_sale',
  id,
  stationName: 'Ikeja',
  day: '2027-01-05',
  at: '2027-01-05T10:00:00Z',
  amountKobo: '50000',
  openKobo: '50000',
  reference: null,
  by: 'Ada',
  covered: true,
  ...more,
});

describe('RPT-09 the Transfers tab', () => {
  it('RPT-09 has the suggested ones, both lists of the rest, and the matches', () => {
    const nothing = () => undefined;
    const html = renderToStaticMarkup(
      <TransferLists
        data={{
          suggested: [
            { record: record('a'), line: line('a') },
            { record: record('b'), line: line('b') },
          ],
          recordedOnly: [
            { ...record('c'), mayBe: ['d', 'e'] },
            { ...record('f', { amountKobo: '777', openKobo: '777', covered: false }), mayBe: [] },
          ],
          bankOnly: [
            { ...line('d'), mayBe: ['fuel_sale:c'], others: [] },
            { ...line('g', { amountKobo: '999999' }), mayBe: [], others: [] },
          ],
          choices: [record('c')],
          counts: { suggested: 2, recordedOnly: 2, bankOnly: 900, matched: 1 },
          matched: [
            { id: 'm', line: line('h'), record: null, by: 'Ada', at: '2027-01-06T10:00:00Z' },
          ],
          known: [{ accountText: 'Zenith, Main', to: '2027-01-06' }],
        }}
        onMatch={nothing}
        onUndo={nothing}
      />,
    );
    expect(html).toContain('Confirm all (2)');
    expect(html).toContain('Recorded, not in the bank');
    expect(html).toContain('In the bank, not recorded');
    expect(html).toContain('No statement for this day yet');
    expect(html).toContain('The first 2 of 900. Choose fewer days');
    expect(html).toContain('Within a day');
    expect(html).toContain('None of this amount');
    expect(html).toContain('Voided or changed since');
  });
});
