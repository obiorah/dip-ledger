'use client';

import { useState } from 'react';
import type { ShiftSaleItem, ShiftSales, VoidReason } from '@dip-ledger/contracts';
import { formatVolume } from '@dip-ledger/domain';
import { naira, unitLabel } from '../lib/setup';
import { formatClock } from '../lib/time';
import { api } from './api-client';
import { errorText } from './useData';
import { Chip, DataTable, ErrorNote, Loading, type Column } from './ui';

// SHF-15: a shift's sales, opened from the shift panel and from each shift in Shift reports.

const METHOD: Record<ShiftSaleItem['method'], string> = {
  cash: 'Cash',
  card: 'Card',
  transfer: 'Transfer',
};

const VOID_REASON: Record<VoidReason, string> = {
  wrong_amount: 'Wrong amount',
  wrong_nozzle: 'Wrong nozzle',
  wrong_method: 'Wrong payment method',
  not_dispensed: 'Fuel was not dispensed',
  other: 'Other',
};

export function voidText(voided: NonNullable<ShiftSaleItem['voided']>): string {
  const reason = VOID_REASON[voided.reason] ?? voided.reason;
  return voided.note ? `Voided: ${reason}, ${voided.note}` : `Voided: ${reason}`;
}

const COLUMNS: readonly Column<ShiftSaleItem>[] = [
  { label: 'Time', title: true, cell: (sale) => formatClock(new Date(sale.soldAt)) },
  { label: 'Nozzle', cell: (sale) => sale.nozzle },
  {
    label: 'Quantity',
    figure: true,
    cell: (sale) => `${formatVolume(BigInt(sale.quantityMilli))} ${unitLabel(sale.unit)}`,
  },
  {
    label: 'Amount',
    figure: true,
    cell: (sale) => (sale.voided ? <s>{naira(sale.amountKobo)}</s> : naira(sale.amountKobo)),
  },
  { label: 'Paid by', cell: (sale) => METHOD[sale.method] ?? sale.method },
  {
    label: 'Reference',
    cell: (sale) =>
      sale.voided ? (
        <>
          {sale.reference ? `${sale.reference} ` : null}
          <Chip tone="back">{voidText(sale.voided)}</Chip>
        </>
      ) : (
        (sale.reference ?? '')
      ),
  },
];

function Line({ label, kobo, sum }: { label: string; kobo: string; sum?: boolean }) {
  return (
    <div className={sum ? 'line sum' : 'line'}>
      <span>{label}</span>
      <span className="r num">{naira(kobo)}</span>
    </div>
  );
}

/** SHF-15: the figures above the list. The sales rung up are for information; the meters decide. */
export function SalesFigures({ sales }: { sales: ShiftSales }) {
  const { rungUp, declared, metersKobo } = sales;
  return (
    <div className="lines money-lines">
      {rungUp ? <Line label="Sales rung up" kobo={rungUp.rungUpKobo} /> : null}
      {metersKobo !== null ? <Line label="Sales by the meters" kobo={metersKobo} /> : null}
      {rungUp ? (
        <>
          <Line label="Cash" kobo={rungUp.cashKobo} />
          <Line label="Card" kobo={rungUp.cardKobo} />
          <Line label="Transfer" kobo={rungUp.transferKobo} />
        </>
      ) : declared ? (
        <>
          <Line label="Cash counted" kobo={declared.cashKobo} />
          <Line label="Card" kobo={declared.cardKobo} />
          <Line label="Transfer" kobo={declared.transferKobo} />
        </>
      ) : null}
    </div>
  );
}

/** What the person is told above the figures. */
export function salesNote(sales: ShiftSales): string {
  if (sales.shift.mode === 'totals') {
    return sales.soFar
      ? 'This shift is recorded as totals, so single sales were not recorded. Its totals come when it closes.'
      : 'This shift is recorded as totals, so single sales were not recorded. These are its totals by payment method.';
  }
  const { count, voidedCount } = sales.rungUp!;
  const counted = `${count} ${count === 1 ? 'sale' : 'sales'}`;
  const voids =
    voidedCount === 0 ? '' : `, and ${voidedCount} voided (listed, left out of the sums)`;
  const soFar = sales.soFar
    ? ' The shift is open: this is what has synced from the station so far.'
    : '';
  return `${counted}${voids}.${soFar}`;
}

/** The list, a page at a time. */
function SalesList({ shiftId, first }: { shiftId: string; first: ShiftSales }) {
  const [pages, setPages] = useState<ShiftSales[]>([first]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = pages.at(-1)!.nextOffset;
  const rows = pages.flatMap((page) => page.sales);
  return (
    <>
      <DataTable
        columns={COLUMNS}
        rows={rows}
        rowKey={(sale) => sale.saleId}
        caption="Sales of this shift"
        empty="No sales have reached the back office yet."
      />
      {error ? (
        <ErrorNote>
          <p>{error}</p>
        </ErrorNote>
      ) : null}
      {next !== null ? (
        <button
          type="button"
          className="btn alt"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              const page = await api.shiftSales(shiftId, next);
              setPages((loaded) => [...loaded, page]);
            } catch (failure) {
              setError(errorText(failure));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Loading…' : 'Show more sales'}
        </button>
      ) : null}
    </>
  );
}

/** SHF-15: "See sales", and the shift's sales once opened. The button never prints. */
export function SeeSales({ shiftId }: { shiftId: string }) {
  const [state, setState] = useState<
    | { kind: 'closed' }
    | { kind: 'loading' }
    | { kind: 'failed'; text: string }
    | { kind: 'shown'; sales: ShiftSales }
  >({ kind: 'closed' });
  const load = async () => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'shown', sales: await api.shiftSales(shiftId) });
    } catch (failure) {
      setState({ kind: 'failed', text: errorText(failure) });
    }
  };
  if (state.kind === 'closed') {
    return (
      <button type="button" className="btn alt no-print" onClick={load}>
        See sales
      </button>
    );
  }
  return (
    <section className="shift-sales" aria-label="Sales">
      <h3>Sales</h3>
      {state.kind === 'loading' ? <Loading lines={4} label="Loading the sales" /> : null}
      {state.kind === 'failed' ? (
        <ErrorNote>
          <p>{state.text}</p>
          <button type="button" className="btn alt" onClick={load}>
            Try again
          </button>
        </ErrorNote>
      ) : null}
      {state.kind === 'shown' ? (
        <>
          <p className="muted sm">{salesNote(state.sales)}</p>
          <SalesFigures sales={state.sales} />
          {state.sales.shift.mode === 'totals' ? null : (
            <SalesList shiftId={shiftId} first={state.sales} />
          )}
        </>
      ) : null}
      <button
        type="button"
        className="btn alt no-print"
        onClick={() => setState({ kind: 'closed' })}
      >
        Hide sales
      </button>
    </section>
  );
}
