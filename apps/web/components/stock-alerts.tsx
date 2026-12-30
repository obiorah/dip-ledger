'use client';

// INV-08: the Shop stock page's reorder list: items at or below their reorder level, with whole packs to
// reach the target. INV-09: batches near expiry, first to expire first, and the tenant's window. No cost is
// shown: the list is for whoever orders.
import { useState, type FormEvent } from 'react';
import { formatQuantity } from '@dip-ledger/domain';
import type { NearExpiryList, NearExpiryRow, ReorderList, ReorderRow } from '@dip-ledger/contracts';
import { Card, Chip, DataTable, ErrorNote, type Column } from './ui';
import { errorText } from './useData';
import { nearExpiryDaysOf, reorderText } from '../lib/stock-alerts';
import { formatDay } from '../lib/time';

const quantity = (milli: string, unit: string) => `${formatQuantity(BigInt(milli))} ${unit}`;

/** INV-08: what to reorder at the station. */
export function ReorderTable({ list }: { list: ReorderList }) {
  const columns: Column<ReorderRow>[] = [
    { label: 'Item', title: true, cell: (row) => row.productName },
    { label: 'On hand', figure: true, cell: (row) => quantity(row.onHandMilli, row.unit) },
    {
      label: 'Reorder level',
      figure: true,
      cell: (row) => quantity(row.reorderLevelMilli, row.unit),
    },
    { label: 'Target', figure: true, cell: (row) => quantity(row.targetLevelMilli, row.unit) },
    { label: 'Order', title: true, cell: (row) => reorderText(row) },
    // INV-10: goods sent here by another station are shown, not taken off the suggestion.
    ...(list.rows.some((row) => row.incomingMilli !== '0')
      ? [
          {
            label: 'On the way here',
            cell: (row: ReorderRow) =>
              row.incomingMilli === '0' ? '—' : quantity(row.incomingMilli, row.unit),
          },
        ]
      : []),
    { label: 'Last supplier', cell: (row) => row.lastSupplierName ?? '—' },
  ];
  return (
    <>
      <DataTable
        columns={columns}
        rows={list.rows}
        rowKey={(row) => row.productId}
        empty="No item is at or below its reorder level. Reorder levels are set in the catalogue."
      />
      {list.beingCounted > 0 ? (
        <p className="muted">
          {list.beingCounted === 1
            ? '1 item is being counted and is left out until the count is done.'
            : `${list.beingCounted} items are being counted and are left out until the count is done.`}
        </p>
      ) : null}
    </>
  );
}

/** INV-09: batches still in stock that expire within the window, or have expired. */
export function NearExpiryTable({ list }: { list: NearExpiryList }) {
  const columns: Column<NearExpiryRow>[] = [
    { label: 'Item', title: true, cell: (row) => row.productName },
    { label: 'Batch', cell: (row) => row.batchNo ?? '—' },
    {
      label: 'Expires',
      cell: (row) => (
        <>
          {formatDay(row.expiresOn)} {row.expired ? <Chip tone="back">Expired</Chip> : null}
        </>
      ),
    },
    { label: 'In stock', figure: true, cell: (row) => quantity(row.remainingMilli, row.unit) },
  ];
  return (
    <DataTable
      columns={columns}
      rows={list.rows}
      rowKey={(row) => `${row.productId}:${row.batchNo ?? ''}:${row.expiresOn}`}
      empty={`No batch in stock expires within ${list.days} days.`}
    />
  );
}

/** INV-09: the tenant's near-expiry window, changed with company settings. */
export function NearExpiryWindow({
  days,
  mayChange,
  onChange,
}: {
  days: number;
  mayChange: boolean;
  onChange: (days: number) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      if (await onChange(nearExpiryDaysOf(text))) setText('');
    } catch (error) {
      setProblem(errorText(error));
    }
  };
  return (
    <Card
      title="Near-expiry window"
      sub="Batches expiring within this many days are listed, and told about on Mondays."
    >
      <p>{days === 1 ? '1 day.' : `${days} days.`}</p>
      {mayChange ? (
        <form className="limits" onSubmit={(event) => void submit(event)}>
          <label>
            New window, days
            <input
              className="field"
              inputMode="numeric"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          {problem ? (
            <ErrorNote>
              <p>{problem}</p>
            </ErrorNote>
          ) : null}
          <div className="actions">
            <button type="submit" className="btn">
              Change the window
            </button>
          </div>
        </form>
      ) : null}
    </Card>
  );
}
