'use client';

// INV-13: what the station's shop stock was worth at the end of any past day (supplier.manage).
// INV-01: an item's stock-ledger entries, each with the stock on hand after it.
import { useCallback, useState } from 'react';
import { formatNaira, quantityWithUnit } from '@dip-ledger/domain';
import {
  STOCK_MOVEMENT_LABEL,
  type StockMovementRow,
  type StockMovements,
  type StockValuation,
  type StockValuationRow,
} from '@dip-ledger/contracts';
import { api } from './api-client';
import { Card, Chip, DataTable, LoadError, Loading, type Column } from './ui';
import { Outcome, saveFile, useData } from './useData';
import { perUnitNaira, valuationCsv, valuationFileName } from '../lib/stock-valuation';
import { formatDay, formatLagos } from '../lib/time';

const quantity = (milli: string, unit: string) => quantityWithUnit(BigInt(milli), unit);
const VALUATION_PAGE = 100;

/** INV-13: the valuation as a table, a page at a time, with its total and what has no cost. */
export function ValuationTable({ valuation }: { valuation: StockValuation }) {
  const [offset, setOffset] = useState(0);
  const shown = valuation.rows.slice(offset, offset + VALUATION_PAGE);
  const columns: Column<StockValuationRow>[] = [
    { label: 'Item', title: true, cell: (row) => row.productName },
    { label: 'On hand', figure: true, cell: (row) => quantity(row.onHandMilli, row.unit) },
    {
      label: 'Average cost',
      figure: true,
      cell: (row) =>
        row.averageMillikobo === null
          ? '—'
          : `₦${perUnitNaira(row.averageMillikobo)} a ${row.unit}`,
    },
    {
      label: 'Value',
      figure: true,
      cell: (row) =>
        row.valueKobo === null ? (
          <Chip tone="wait">Cost missing</Chip>
        ) : (
          `₦${formatNaira(BigInt(row.valueKobo))}`
        ),
    },
  ];
  return (
    <>
      <DataTable
        columns={columns}
        rows={shown}
        rowKey={(row) => row.productId}
        caption={`Stock value at ${valuation.stationName}`}
        empty="The station had no shop stock then."
        footer={
          valuation.rows.length > 0
            ? [
                `Total, ${valuation.rows.length} ${valuation.rows.length === 1 ? 'item' : 'items'}`,
                '',
                '',
                `₦${formatNaira(BigInt(valuation.totalValueKobo))}`,
              ]
            : undefined
        }
      />
      {valuation.costMissing > 0 ? (
        <p className="sm muted">
          {valuation.costMissing === 1
            ? '1 item has stock but no cost: it is not in the total.'
            : `${valuation.costMissing} items have stock but no cost: they are not in the total.`}{' '}
          Record what they cost when they are next received.
        </p>
      ) : null}
      {valuation.onTheWay.rows.length > 0 ? (
        <section aria-label="On the way from here">
          <p>
            <strong>{`On the way from here: ₦${formatNaira(BigInt(valuation.onTheWay.totalValueKobo))}`}</strong>{' '}
            <span className="sm muted">
              Sent from this station and not yet arrived, at the cost they left with. Not in the
              total: they are in neither station&apos;s stock until they arrive.
            </span>
          </p>
          <ul>
            {valuation.onTheWay.rows.map((row) => (
              <li key={row.productId}>
                {`${row.productName}: ${quantity(row.quantityMilli, row.unit)}, `}
                {row.valueKobo === null ? (
                  <Chip tone="wait">Cost missing</Chip>
                ) : (
                  `₦${formatNaira(BigInt(row.valueKobo))}`
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {valuation.rows.length > VALUATION_PAGE ? (
        <div className="pager">
          <span className="muted">
            {`${offset + 1} to ${offset + shown.length} of ${valuation.rows.length}`}
          </span>
          <button
            type="button"
            className="btn alt"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - VALUATION_PAGE))}
          >
            Previous
          </button>
          <button
            type="button"
            className="btn alt"
            disabled={offset + shown.length >= valuation.rows.length}
            onClick={() => setOffset(offset + VALUATION_PAGE)}
          >
            Next
          </button>
        </div>
      ) : null}
    </>
  );
}

/** INV-13: the Stock value card: today by default, or the end of a chosen past day. */
export function StockValueCard({ stationId }: { stationId: string }) {
  const [day, setDay] = useState<string | null>(null);
  const load = useCallback(
    () => api.stock.valuation(stationId, day ?? undefined),
    [stationId, day],
  );
  const { data, loadFailed, reload } = useData(load);
  const valuation = data && (day === null || data.day === day) ? data : null;
  return (
    <Card
      title="Stock value"
      sub={
        valuation
          ? valuation.day === valuation.today
            ? `Now, at ${formatLagos(valuation.at)}: on hand × average cost.`
            : `At the end of ${formatDay(valuation.day)}: on hand × the average cost then.`
          : 'On hand × average cost, at the end of the day chosen.'
      }
      actions={
        <>
          <label className="filter-field">
            <span>At the end of</span>
            <input
              className="field"
              type="date"
              max={data?.today}
              value={day ?? data?.today ?? ''}
              onChange={(event) => setDay(event.target.value || null)}
            />
          </label>
          {valuation ? (
            <button
              type="button"
              className="btn alt"
              onClick={() =>
                saveFile(
                  valuationFileName(valuation),
                  new Blob([valuationCsv(valuation)], { type: 'text/csv' }),
                )
              }
            >
              Download
            </button>
          ) : null}
        </>
      }
    >
      {valuation ? (
        <ValuationTable key={`${valuation.day}`} valuation={valuation} />
      ) : loadFailed ? (
        <LoadError onRetry={reload}>The stock value could not be worked out.</LoadError>
      ) : (
        <Loading lines={6} label="Working out the stock value" />
      )}
    </Card>
  );
}

/** INV-01: the item's entries, latest first; a reversal counts at the time of the entry it takes back. */
export function MovementsTable({ movements }: { movements: StockMovements }) {
  const columns: Column<StockMovementRow>[] = [
    { label: 'When', title: true, cell: (row) => formatLagos(row.countsAt) },
    {
      label: 'What',
      cell: (row) =>
        row.occurredAt !== row.countsAt
          ? `${STOCK_MOVEMENT_LABEL[row.type]} (recorded ${formatLagos(row.occurredAt)})`
          : STOCK_MOVEMENT_LABEL[row.type],
    },
    {
      label: 'In or out',
      figure: true,
      cell: (row) =>
        `${row.quantityMilli.startsWith('-') ? '' : '+'}${quantity(row.quantityMilli, movements.unit)}`,
    },
    {
      label: 'On hand after',
      figure: true,
      cell: (row) => quantity(row.onHandAfterMilli, movements.unit),
    },
  ];
  return (
    <>
      <DataTable
        columns={columns}
        rows={movements.rows}
        rowKey={(row) => row.id}
        caption={`Movements of ${movements.productName}`}
        empty="Nothing has moved this item at the station yet."
      />
      {movements.total > movements.rows.length ? (
        <p className="sm muted">
          {`The latest ${movements.rows.length} of ${movements.total} entries. The balance counts them all.`}
        </p>
      ) : null}
    </>
  );
}

/** INV-01: the Movements card under the stock table, for the item chosen there. */
export function MovementsCard({
  stationId,
  productId,
  onClose,
}: {
  stationId: string;
  productId: string;
  onClose: () => void;
}) {
  const load = useCallback(() => api.stock.movements(productId, stationId), [productId, stationId]);
  const { data, message, loadFailed, reload } = useData(load);
  return (
    <Card
      title={data ? `Movements of ${data.productName}` : 'Movements'}
      sub={data ? `On hand now: ${quantity(data.onHandMilli, data.unit)}.` : undefined}
      focus
      actions={
        <button type="button" className="btn alt" onClick={onClose}>
          Close
        </button>
      }
    >
      <Outcome message={message} />
      {data ? (
        <MovementsTable movements={data} />
      ) : loadFailed ? (
        <LoadError onRetry={reload}>The movements could not be loaded.</LoadError>
      ) : (
        <Loading lines={6} label="Loading the movements" />
      )}
    </Card>
  );
}
