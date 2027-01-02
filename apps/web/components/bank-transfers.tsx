'use client';

// RPT-09, BR-SHF-10 (P1.7, ADR 0026): transfers the stations recorded against the lines of the bank.
import { useCallback, useState } from 'react';
import {
  TRANSFERS_LISTED,
  type BankLine,
  type TransferMatching,
  type TransferRecord,
} from '@dip-ledger/contracts';
import { recordKey } from '../lib/banking';
import { naira } from '../lib/expenses';
import { formatDay, formatLagos } from '../lib/time';
import { api } from './api-client';
import { useConfirm } from './Confirm';
import { Outcome, useData } from './useData';
import { Card, Chip, DataTable, Loading, LoadError, type Column } from './ui';
import { Writes, useViewOnly } from './plan-access';

export interface Pair {
  line: BankLine;
  record: TransferRecord;
}
const KIND = {
  fuel_sale: 'Fuel sale',
  shop_payment: 'Shop sale',
  shift_total: 'Shift’s transfers together',
};

export function Transfers({ from, to }: { from: string; to: string }) {
  const load = useCallback(() => api.bank.matches({ from, to }), [from, to]);
  const { data, act, message, loadFailed, reload } = useData(load);
  const [ask, dialog] = useConfirm();
  if (!data)
    return (
      <Card>
        {loadFailed ? (
          <LoadError onRetry={reload}>The transfers could not be loaded.</LoadError>
        ) : (
          <Loading lines={6} label="Loading the transfers" />
        )}
      </Card>
    );
  const match = (pairs: readonly Pair[]) =>
    act(
      () =>
        api.bank.match(
          pairs.map(({ line, record }) => ({
            lineId: line.id,
            kind: record.kind,
            recordId: record.id,
          })),
        ),
      pairs.length === 1 ? 'Matched.' : `${pairs.length} matched.`,
    );
  return (
    <>
      <Outcome message={message} />
      {dialog}
      <TransferLists
        data={data}
        onMatch={(pairs) => void match(pairs)}
        onUndo={async (each) => {
          if (
            await ask({
              text: `Undo the match of ${naira(each.line.amountKobo)}?`,
              yes: 'Undo match',
              no: 'Keep it',
              detail:
                'Both go back to the lists above. The audit log keeps the match and its undoing.',
            })
          )
            await act(() => api.bank.undoMatch(each.id), 'Match undone.');
        }}
      />
    </>
  );
}

const lineText = (line: BankLine) => (
  <>
    {formatDay(line.day)}
    <span className="muted sm block">{line.narration || 'No narration'}</span>
    {line.reference ? <span className="muted sm block">Ref. {line.reference}</span> : null}
  </>
);
const recordText = (record: TransferRecord) => (
  <>
    {KIND[record.kind]} at {record.stationName}
    <span className="muted sm block">
      {record.at ? formatLagos(record.at) : formatDay(record.day)}
      {record.by ? `, ${record.by}` : ''}
      {record.reference ? `, ref. ${record.reference}` : ''}
    </span>
  </>
);

/** As many pairs as the API takes at once. */
const AT_ONCE = 500;
/** A month has hundreds of transfers: the first ones, and the rest when asked for. */
const SHOWN_FIRST = 30;

export function TransferLists({
  data,
  onMatch,
  onUndo,
}: {
  data: TransferMatching;
  onMatch: (pairs: readonly Pair[]) => void;
  onUndo: (match: TransferMatching['matched'][number]) => void;
}) {
  const viewOnly = useViewOnly();
  const [everyRecord, setEveryRecord] = useState(false);
  const records = new Map(data.choices.map((each) => [recordKey(each), each]));
  const suggestedColumns: Column<Pair>[] = [
    {
      label: 'Amount',
      title: true,
      cell: ({ line }) => <strong>{naira(line.amountKobo)}</strong>,
    },
    { label: 'Recorded', cell: ({ record }) => recordText(record) },
    { label: 'In the bank', cell: ({ line }) => lineText(line) },
    {
      label: 'Actions',
      action: true,
      cell: (pair) => (
        <Writes>
          <button type="button" className="btn alt" onClick={() => onMatch([pair])}>
            Confirm
          </button>
        </Writes>
      ),
    },
  ];
  return (
    <>
      {data.known.length === 0 ? (
        <p className="banner">
          No bank statement is imported yet. Import one under Statements to compare the transfers.
        </p>
      ) : (
        <p className="muted">
          The bank is known up to:{' '}
          {data.known.map((each) => `${each.accountText} ${formatDay(each.to)}`).join('; ')}.
        </p>
      )}
      <Card
        title="Suggested matches"
        sub="The same amount within one day, with no other that fits. A match changes no shift’s or till’s difference."
        actions={
          data.suggested.length > 1 && !viewOnly ? (
            <button
              type="button"
              className="btn"
              onClick={() => onMatch(data.suggested.slice(0, AT_ONCE))}
            >
              Confirm {data.counts.suggested > AT_ONCE ? `the first ${AT_ONCE}` : 'all'} (
              {Math.min(data.suggested.length, AT_ONCE)})
            </button>
          ) : null
        }
      >
        <DataTable
          columns={suggestedColumns}
          rows={data.suggested}
          rowKey={({ line }) => line.id}
          empty="Nothing to confirm."
        />
        <LeftOut shown={data.suggested.length} of={data.counts.suggested} />
      </Card>
      <Card
        title="Recorded, not in the bank"
        sub="Transfers a station recorded that no bank line is matched to."
      >
        <DataTable
          columns={[
            {
              label: 'Amount',
              title: true,
              cell: (row) => (
                <>
                  <strong>{naira(row.openKobo)}</strong>{' '}
                  {row.openKobo === row.amountKobo ? null : (
                    <span className="muted sm">left of {naira(row.amountKobo)}</span>
                  )}{' '}
                  {row.covered ? null : <Chip tone="plain">No statement for this day yet</Chip>}
                </>
              ),
            },
            { label: 'Recorded', cell: recordText },
          ]}
          rows={everyRecord ? data.recordedOnly : data.recordedOnly.slice(0, SHOWN_FIRST)}
          rowKey={recordKey}
          empty="Every transfer recorded in this period is matched or suggested."
        />
        {!everyRecord && data.recordedOnly.length > SHOWN_FIRST ? (
          <button type="button" className="btn alt" onClick={() => setEveryRecord(true)}>
            Show {data.recordedOnly.length < data.counts.recordedOnly ? 'the first' : 'all'}{' '}
            {data.recordedOnly.length}
          </button>
        ) : null}
        <LeftOut
          shown={everyRecord ? data.recordedOnly.length : SHOWN_FIRST}
          of={data.counts.recordedOnly}
        />
      </Card>
      <Card
        title="In the bank, not recorded"
        sub="Money that came in and that no recorded transfer is matched to. Other income may be here too, such as lodged cash."
      >
        <DataTable
          columns={[
            {
              label: 'Amount',
              title: true,
              cell: (row) => <strong>{naira(row.amountKobo)}</strong>,
            },
            { label: 'In the bank', cell: lineText },
            { label: 'Account', cell: (row) => row.accountText },
            {
              label: 'Which transfer is it?',
              cell: (row) => <PickRecord line={row} records={records} onMatch={onMatch} />,
            },
          ]}
          rows={data.bankOnly}
          rowKey={(row) => row.id}
          empty="Every line of money in is matched or suggested."
        />
        <LeftOut shown={data.bankOnly.length} of={data.counts.bankOnly} />
      </Card>
      <Card title="Matched">
        <DataTable
          columns={[
            {
              label: 'Amount',
              title: true,
              cell: (row) => <strong>{naira(row.line.amountKobo)}</strong>,
            },
            {
              label: 'Recorded',
              cell: (row) =>
                row.record ? (
                  recordText(row.record)
                ) : (
                  <Chip tone="wait">Voided or changed since: undo it</Chip>
                ),
            },
            { label: 'In the bank', cell: (row) => lineText(row.line) },
            {
              label: 'Matched by',
              cell: (row) => (
                <>
                  {row.by ?? 'Someone who left'}
                  <span className="muted sm block">{formatLagos(row.at)}</span>
                </>
              ),
            },
            {
              label: 'Actions',
              action: true,
              cell: (row) => (
                <Writes>
                  <button type="button" className="btn alt" onClick={() => onUndo(row)}>
                    Undo
                  </button>
                </Writes>
              ),
            },
          ]}
          rows={data.matched}
          rowKey={(row) => row.id}
          empty="The matches you confirm appear here."
        />
        <LeftOut shown={data.matched.length} of={data.counts.matched} />
      </Card>
    </>
  );
}

/** A busy business has thousands in two weeks: the API sends the first ones of each list. */
function LeftOut({ shown, of }: { shown: number; of: number }) {
  return of > shown && of > TRANSFERS_LISTED ? (
    <p className="muted sm">
      The first {shown} of {of}. Choose fewer days to see the others.
    </p>
  ) : null;
}

/** The transfers this line can be: the same amount on any day of the period, and shifts with as much still open. */
function PickRecord({
  line,
  records,
  onMatch,
}: {
  line: TransferMatching['bankOnly'][number];
  records: ReadonlyMap<string, TransferRecord>;
  onMatch: (pairs: readonly Pair[]) => void;
}) {
  const [picked, setPicked] = useState('');
  const { mayBe: near, others } = line;
  if (near.length + others.length === 0) return <span className="muted">None of this amount</span>;
  const option = (key: string) => {
    const record = records.get(key)!;
    return (
      <option key={key} value={key}>
        {record.at ? formatLagos(record.at) : formatDay(record.day)}, {KIND[record.kind]} at{' '}
        {record.stationName}
        {record.reference ? `, ${record.reference}` : ''}
      </option>
    );
  };
  const record = records.get(picked);
  return (
    <span className="pick-record">
      <select
        className="field"
        aria-label={`Transfer for ${naira(line.amountKobo)} on ${formatDay(line.day)}`}
        value={record ? picked : ''}
        onChange={(event) => setPicked(event.target.value)}
      >
        <option value="">Choose</option>
        {near.length > 0 ? <optgroup label="Within a day">{near.map(option)}</optgroup> : null}
        {others.length > 0 ? <optgroup label="Other">{others.map(option)}</optgroup> : null}
      </select>
      <button
        type="button"
        className="btn alt"
        disabled={!record}
        onClick={() => record && onMatch([{ line, record }])}
      >
        Match
      </button>
    </span>
  );
}
