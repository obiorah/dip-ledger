'use client';

// RPT-09 (P1.7, ADR 0026): importing a bank's statement. The person chooses the columns, sees the first lines and what
// is new, and only then imports.
import { useCallback, useState } from 'react';
import type {
  BankAccount,
  BankStatement,
  StatementColumnsInput,
  StatementPreview,
} from '@dip-ledger/contracts';
import { ApiError } from '../lib/api';
import {
  columnsComplete,
  signedNaira,
  statementText,
  withColumn,
  type ColumnKey,
} from '../lib/banking';
import { naira } from '../lib/expenses';
import { formatDay, formatLagos } from '../lib/time';
import { api } from './api-client';
import { accountName } from './bank-lodgements';
import { useConfirm } from './Confirm';
import { errorText, Outcome, useData } from './useData';
import { Card, Chip, DataTable, ErrorNote, Loading, LoadError } from './ui';
import { Writes } from './plan-access';

const COLUMNS: { key: ColumnKey; label: string; optional?: boolean }[] = [
  { key: 'date', label: 'Date' },
  { key: 'narration', label: 'Narration' },
  { key: 'credit', label: 'Credit (money in)', optional: true },
  { key: 'debit', label: 'Debit (money out)', optional: true },
  { key: 'amount', label: 'Or one amount, minus for money out', optional: true },
  { key: 'reference', label: 'Reference (optional)', optional: true },
];

export function Statements() {
  const load = useCallback(async () => {
    const [statements, accounts] = await Promise.all([api.bank.statements(), api.bank.accounts()]);
    return { statements, accounts };
  }, []);
  const { data, act, message, loadFailed, reload } = useData(load);
  const [, dialog, askText] = useConfirm();
  if (!data)
    return (
      <Card>
        {loadFailed ? (
          <LoadError onRetry={reload}>The statements could not be loaded.</LoadError>
        ) : (
          <Loading lines={6} label="Loading the statements" />
        )}
      </Card>
    );
  return (
    <>
      <Outcome message={message} />
      {dialog}
      <Writes>
        <ImportStatement
          accounts={data.accounts.filter((account) => !account.archived)}
          onImport={(run) => act(run, 'Statement imported. Its transfers are under Transfers.')}
        />
      </Writes>
      <StatementTable
        statements={data.statements}
        onReverse={async (statement) => {
          const reason = await askText({
            text: `Take back ${statement.fileName}?`,
            yes: 'Take back',
            no: 'Not now',
            detail: 'Its lines count nowhere from then on. Say why.',
            field: { label: 'Why it is taken back', value: '', maxLength: 300 },
          });
          if (reason)
            await act(
              () => api.bank.reverseStatement(statement.id, reason),
              `${statement.fileName} taken back.`,
            );
        }}
      />
    </>
  );
}

interface Chosen {
  /** The import's id: the same file pressed twice is one import. */
  id: string;
  name: string;
  text: string;
  columns: StatementColumnsInput | null;
  leaveOut: number[];
  preview: StatementPreview;
}

function ImportStatement({
  accounts,
  onImport,
}: {
  accounts: readonly BankAccount[];
  onImport: (run: () => Promise<BankStatement>) => Promise<boolean>;
}) {
  const [accountId, setAccountId] = useState(accounts.length === 1 ? accounts[0]!.id : '');
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [answers, setAnswers] = useState<ReadonlyMap<number, number>>(new Map());
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** Reads the file again on the server, which keeps nothing. */
  const look = async (next: Omit<Chosen, 'preview'>, bankAccountId = accountId) => {
    setProblem(null);
    setBusy(true);
    try {
      const preview = await api.bank.previewStatement({
        bankAccountId,
        text: next.text,
        columns: next.columns,
        leaveOut: next.leaveOut,
      });
      setChosen({ ...next, columns: preview.columns, preview });
      setAnswers(new Map());
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setBusy(false);
    }
  };
  const open = async (file: File) => {
    setChosen(null);
    setProblem(null);
    try {
      const text = await statementText(file);
      await look({
        id: crypto.randomUUID(),
        name: file.name,
        text,
        columns: null,
        leaveOut: [],
      });
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  const importIt = async (file: Chosen) => {
    setProblem(null);
    setBusy(true);
    let refused: unknown;
    const done = await onImport(async () => {
      try {
        return await api.bank.importStatement({
          id: file.id,
          bankAccountId: accountId,
          fileName: file.name,
          text: file.text,
          columns: file.columns!,
          leaveOut: file.leaveOut,
          decisions: [...answers].map(([row, add]) => ({ row, add })),
        });
      } catch (error) {
        refused = error;
        throw error;
      }
    });
    setBusy(false);
    if (done) {
      setChosen(null);
      setAnswers(new Map());
    } else if (refused instanceof ApiError && refused.code === 'LINES_UNSURE') {
      // Someone imported an overlapping statement meanwhile.
      await look(file);
    }
  };

  if (accounts.length === 0)
    return (
      <Card title="Import a bank statement">
        <p>Add a bank account first, under Accounts.</p>
      </Card>
    );
  return (
    <Card
      title="Import a bank statement"
      sub="A CSV file from your bank. You see its first lines before anything is kept. Only owners and accountants see them."
    >
      {problem ? (
        <ErrorNote>
          <p>{problem}</p>
        </ErrorNote>
      ) : null}
      <div className="limits">
        <label>
          Bank account
          <select
            className="field"
            value={accountId}
            disabled={busy}
            onChange={(event) => {
              setAccountId(event.target.value);
              if (chosen && event.target.value)
                void look({ ...chosen, columns: null }, event.target.value);
            }}
          >
            <option value="">Choose the account</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {accountName(account)}
              </option>
            ))}
          </select>
        </label>
        {accountId ? (
          <div>
            <label className="btn alt">
              {chosen ? 'Choose another file' : 'Choose the CSV file'}
              <input
                type="file"
                accept=".csv,.txt,text/csv"
                className="sr-only"
                disabled={busy}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  // Emptied, or a browser says nothing when a mended file of the same name is chosen again.
                  event.target.value = '';
                  if (file) void open(file);
                }}
              />
            </label>{' '}
            {chosen ? <strong>{chosen.name}</strong> : null}
          </div>
        ) : null}
      </div>
      {busy && !chosen ? <Loading lines={3} label="Reading the file" /> : null}
      {chosen && accountId ? (
        <StatementCheck
          preview={chosen.preview}
          columns={chosen.columns}
          leaveOut={chosen.leaveOut}
          answers={answers}
          busy={busy}
          onColumns={(columns) => {
            if (columnsComplete(columns)) void look({ ...chosen, columns, leaveOut: [] });
            else setChosen({ ...chosen, columns });
          }}
          onLeaveOut={(leaveOut) => void look({ ...chosen, leaveOut })}
          onAnswer={(row, add) => setAnswers((was) => new Map(was).set(row, add))}
          onImport={() => void importIt(chosen)}
        />
      ) : null}
    </Card>
  );
}

/** RPT-09: the file's first rows, its columns, what is wrong, what is new and what only the person can say. */
export function StatementCheck({
  preview,
  columns,
  leaveOut,
  answers,
  busy,
  onColumns,
  onLeaveOut,
  onAnswer,
  onImport,
}: {
  preview: StatementPreview;
  columns: StatementColumnsInput | null;
  leaveOut: readonly number[];
  answers: ReadonlyMap<number, number>;
  busy: boolean;
  onColumns: (columns: StatementColumnsInput) => void;
  onLeaveOut: (rows: number[]) => void;
  onAnswer: (row: number, add: number) => void;
  onImport: () => void;
}) {
  const chosen: StatementColumnsInput = columns ?? {
    headingRow: 1,
    date: 0,
    narration: 1,
    amount: null,
    credit: null,
    debit: null,
    reference: null,
  };
  const headings = preview.rows[chosen.headingRow - 1] ?? [];
  const ready = columns !== null && columnsComplete(columns);
  const badRows = [
    ...new Set(
      preview.problems
        .filter(({ row, column }) => column !== 'File' && row > chosen.headingRow)
        .map(({ row }) => row),
    ),
  ];
  const { summary } = preview;
  const waiting = preview.unsure.filter((each) => !answers.has(each.row)).length;
  const added =
    (summary?.added ?? 0) +
    preview.unsure.reduce((sum, { row }) => sum + (answers.get(row) ?? 0), 0);
  return (
    <div className="statement-check">
      <h3>1. Which column is which</h3>
      <p className="muted">
        {preview.remembered
          ? 'The columns are those chosen last time for this account.'
          : ready
            ? 'Read from the headings. Change any that are wrong.'
            : 'The headings could not be read. Choose the row they are on and the columns.'}
      </p>
      <div className="limits">
        <label>
          Row with the headings
          <select
            className="field"
            value={chosen.headingRow}
            disabled={busy}
            onChange={(event) => onColumns({ ...chosen, headingRow: Number(event.target.value) })}
          >
            {preview.rows.map((row, index) => (
              <option key={index} value={index + 1}>
                {index + 1}: {row.filter(Boolean).join(', ').slice(0, 60) || '(empty)'}
              </option>
            ))}
          </select>
        </label>
        {COLUMNS.map(({ key, label, optional }) => (
          <label key={key}>
            {label}
            <select
              className="field"
              value={chosen[key] ?? ''}
              disabled={busy}
              onChange={(event) =>
                onColumns(
                  withColumn(
                    chosen,
                    key,
                    event.target.value === '' ? null : Number(event.target.value),
                  ),
                )
              }
            >
              {optional ? <option value="">None</option> : null}
              {headings.map((heading, index) => (
                <option key={index} value={index}>
                  {heading.trim() || `Column ${index + 1}`}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {!ready ? <p>Choose one amount column, or a credit and a debit column.</p> : null}
      {ready && preview.problems.length > 0 ? (
        <>
          <h3>2. Lines that cannot be read</h3>
          <ErrorNote>
            <p>
              Nothing can be imported yet. Mend the file and choose it again, or leave these rows
              out.
            </p>
            <ul>
              {preview.problems.map((each, index) => (
                <li key={index}>
                  Row {each.row}, {each.column}: {each.message}
                </li>
              ))}
            </ul>
            {preview.moreProblems > 0 ? <p>And {preview.moreProblems} more.</p> : null}
          </ErrorNote>
          {badRows.length > 0 &&
          preview.moreProblems === 0 &&
          badRows.length + leaveOut.length <= 50 ? (
            <button
              type="button"
              className="btn alt"
              disabled={busy}
              onClick={() => onLeaveOut([...leaveOut, ...badRows])}
            >
              Leave out{' '}
              {badRows.length === 1 ? `row ${badRows[0]}` : `these ${badRows.length} rows`}
            </button>
          ) : null}
        </>
      ) : null}
      {ready && preview.problems.length === 0 && summary ? (
        <>
          <h3>2. What was read</h3>
          <p>
            <strong>{summary.lines} lines</strong> from {formatDay(summary.from)} to{' '}
            {formatDay(summary.to)}: {naira(summary.inKobo)} in, {naira(summary.outKobo)} out.
            {summary.known > 0
              ? ` ${summary.known} were imported before and are not added again.`
              : ''}
            {summary.passedOver > 0
              ? ` ${summary.passedOver} rows without a date and an amount are passed over.`
              : ''}
            {leaveOut.length > 0 ? ` Left out by you: rows ${leaveOut.join(', ')}.` : ''}
          </p>
          <DataTable
            columns={[
              { label: 'Date', title: true, cell: (row) => formatDay(row.day) },
              { label: 'Narration', cell: (row) => row.narration },
              { label: 'Reference', cell: (row) => row.reference ?? '' },
              { label: 'Amount', figure: true, cell: (row) => signedNaira(row.amountKobo) },
            ]}
            rows={preview.lines}
            rowKey={(row) => String(row.row)}
            empty=""
          />
          {summary.lines > preview.lines.length ? (
            <p className="muted">The first {preview.lines.length} lines.</p>
          ) : null}
          {preview.unsure.length > 0 ? (
            <>
              <h3>3. Seen before, or new?</h3>
              <p>
                These look the same as lines already imported, on a day where one of the two
                statements may have stopped or started. Say how many are new.
              </p>
              <button
                type="button"
                className="btn alt"
                onClick={() => preview.unsure.forEach((each) => onAnswer(each.row, each.least))}
              >
                All seen before
              </button>
              <DataTable
                columns={[
                  {
                    label: 'Line',
                    title: true,
                    cell: (row) => (
                      <>
                        <strong>{signedNaira(row.amountKobo)}</strong> on {formatDay(row.day)}
                        <span className="muted sm block">{row.narration}</span>
                      </>
                    ),
                  },
                  { label: 'In this file', figure: true, cell: (row) => row.inFile },
                  { label: 'Imported before', figure: true, cell: (row) => row.known },
                  {
                    label: 'How many are new',
                    cell: (row) => (
                      <select
                        className="field"
                        aria-label={`New lines of ${signedNaira(row.amountKobo)} on ${formatDay(row.day)}`}
                        value={answers.get(row.row) ?? ''}
                        onChange={(event) => onAnswer(row.row, Number(event.target.value))}
                      >
                        <option value="" disabled>
                          Choose
                        </option>
                        {Array.from({ length: row.most - row.least + 1 }, (_, index) => (
                          <option key={index} value={row.least + index}>
                            {row.least + index}
                          </option>
                        ))}
                      </select>
                    ),
                  },
                ]}
                rows={preview.unsure}
                rowKey={(row) => String(row.row)}
                empty=""
              />
            </>
          ) : null}
          <button type="button" className="btn" disabled={busy || waiting > 0} onClick={onImport}>
            {added === 1 ? 'Import 1 new line' : `Import ${added} new lines`}
          </button>
          {waiting > 0 ? (
            <p className="muted">
              Answer the {waiting === 1 ? 'line' : `${waiting} lines`} above first.
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function StatementTable({
  statements,
  onReverse,
}: {
  statements: readonly BankStatement[];
  onReverse: (statement: BankStatement) => void;
}) {
  return (
    <Card title="Imported statements">
      <DataTable
        columns={[
          {
            label: 'Statement',
            title: true,
            cell: (row) => (
              <>
                <strong>{row.fileName}</strong>{' '}
                {row.reversal ? <Chip tone="stale">Taken back</Chip> : null}
                {row.reversal ? (
                  <span className="muted sm block">
                    {row.reversal.reason} ({row.reversal.by ?? 'someone'},{' '}
                    {formatLagos(row.reversal.at)})
                  </span>
                ) : null}
              </>
            ),
          },
          { label: 'Account', cell: (row) => row.accountText },
          {
            label: 'Days',
            cell: (row) => `${formatDay(row.from)} to ${formatDay(row.to)}`,
          },
          {
            label: 'Lines added',
            figure: true,
            cell: (row) => `${row.linesAdded} of ${row.linesInFile}`,
          },
          { label: 'Matched', figure: true, cell: (row) => row.matched },
          {
            label: 'Imported by',
            cell: (row) => (
              <>
                {row.importedBy ?? 'Someone who left'}
                <span className="muted sm block">{formatLagos(row.importedAt)}</span>
              </>
            ),
          },
          {
            label: 'Actions',
            action: true,
            cell: (row) =>
              row.reversal ? null : row.matched > 0 ? (
                <span className="muted sm">Undo its matches to take it back</span>
              ) : (
                <Writes>
                  <button type="button" className="btn alt" onClick={() => onReverse(row)}>
                    Take back
                  </button>
                </Writes>
              ),
          },
        ]}
        rows={statements}
        rowKey={(row) => row.id}
        empty="The statements you import appear here."
      />
    </Card>
  );
}
