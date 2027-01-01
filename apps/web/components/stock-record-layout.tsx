'use client';

// RPT-10 (P1.7, ADR 0027): the columns of the NMDPRA records: shown or not, their names and their order.
import { useState } from 'react';
import type { StockRecordLayoutSettings } from '@dip-ledger/contracts';
import { STOCK_RECORD_LABEL_MAX, stockRecordLayout } from '@dip-ledger/domain';
import { api } from './api-client';
import { Card, Loading, LoadError } from './ui';
import { Outcome, useData } from './useData';

type Table = 'daily' | 'monthly';
type Column = StockRecordLayoutSettings[Table][number];
const TITLE: Record<Table, string> = {
  daily: 'Daily stock record',
  monthly: 'Monthly product summary',
};

/** The column one place up (-1) or down (1). */
export function moved<T>(columns: readonly T[], from: number, by: -1 | 1): T[] {
  const next = [...columns];
  const [column] = next.splice(from, 1);
  next.splice(from + by, 0, column!);
  return next;
}

export function StockRecordLayoutCard() {
  const { data, act, message, loadFailed, reload } = useData(api.stockRecordLayout);
  return (
    <Card
      className="settings-card"
      id="nmdpra"
      title="NMDPRA records"
      sub="The columns of the daily stock record and the monthly summary under Reports, for the whole business."
    >
      {loadFailed ? null : <Outcome message={message} />}
      {data ? (
        <LayoutForm
          layout={data}
          onSave={(layout) =>
            void act(() => api.setStockRecordLayout(layout), 'NMDPRA records saved.')
          }
        />
      ) : loadFailed ? (
        <LoadError onRetry={reload}>The columns did not load.</LoadError>
      ) : (
        <Loading lines={6} label="Loading the columns" />
      )}
    </Card>
  );
}

export function LayoutForm({
  layout,
  onSave,
}: {
  layout: StockRecordLayoutSettings;
  onSave: (layout: StockRecordLayoutSettings) => void;
}) {
  const [form, setForm] = useState(layout);
  const set = (table: Table, columns: readonly Column[]) =>
    setForm({ ...form, [table]: columns } as StockRecordLayoutSettings);
  const empty = (['daily', 'monthly'] as const).some(
    (table) => !(form[table] as Column[]).some(({ shown }) => shown),
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!empty) onSave(form);
      }}
    >
      <label className="form-field">
        A reporting month starts on day
        <select
          className="field"
          value={form.monthStartDay}
          onChange={(event) => setForm({ ...form, monthStartDay: Number(event.target.value) })}
        >
          {Array.from({ length: 28 }, (_, index) => (
            <option key={index} value={index + 1}>
              {index + 1}
            </option>
          ))}
        </select>
      </label>
      {(['daily', 'monthly'] as const).map((table) => {
        const columns = form[table] as Column[];
        const change = (at: number, more: Partial<Column>) =>
          set(
            table,
            columns.map((column, index) => (index === at ? { ...column, ...more } : column)),
          );
        return (
          <details key={table} className="record-columns" open={table === 'daily'}>
            <summary>{TITLE[table]}</summary>
            <ol>
              {columns.map((column, index) => (
                <li key={column.key}>
                  <input
                    type="checkbox"
                    aria-label={`Show ${column.label}`}
                    checked={column.shown}
                    onChange={(event) => change(index, { shown: event.target.checked })}
                  />
                  <input
                    className="field"
                    aria-label={`Name of column ${index + 1}`}
                    required
                    pattern=".*\S.*"
                    maxLength={STOCK_RECORD_LABEL_MAX}
                    value={column.label}
                    onChange={(event) => change(index, { label: event.target.value })}
                  />
                  <button
                    type="button"
                    className="btn alt"
                    aria-label={`Move ${column.label} up`}
                    disabled={index === 0}
                    onClick={() => set(table, moved(columns, index, -1))}
                  >
                    Up
                  </button>
                  <button
                    type="button"
                    className="btn alt"
                    aria-label={`Move ${column.label} down`}
                    disabled={index === columns.length - 1}
                    onClick={() => set(table, moved(columns, index, 1))}
                  >
                    Down
                  </button>
                </li>
              ))}
            </ol>
          </details>
        );
      })}
      {empty ? <p>Show at least one column in each table.</p> : null}
      <div className="form-row">
        <button type="submit" className="btn" disabled={empty}>
          Save columns
        </button>
        <button
          type="button"
          className="btn alt"
          onClick={() => setForm(stockRecordLayout(null) as StockRecordLayoutSettings)}
        >
          Back to the standard columns
        </button>
      </div>
    </form>
  );
}
