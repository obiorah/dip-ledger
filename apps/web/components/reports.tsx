import {
  reportNotes,
  reportTables,
  type ReportDocument,
  type ReportRow,
} from '@dip-ledger/contracts';
import { cellText, isFigure } from '../lib/reports';
import { Card, DataTable } from './ui';

/** The document's tables: the same columns, words and totals as the Excel file and the PDF. */
export function ReportTable({ report }: { report: ReportDocument }) {
  const { notFinal, notes } = reportNotes(report);
  const tables = reportTables(report);
  const warning = notFinal ? (
    <p className="warn-box" role="status">
      {notFinal}
    </p>
  ) : null;
  const foot = (lines: readonly string[]) =>
    lines.length > 0 ? (
      <ul className="report-notes muted">
        {lines.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    ) : null;
  return (
    <>
      {report.sections ? warning : null}
      {tables.map((table, index) => (
        <Card key={table.title ?? report.title} title={table.title ?? undefined}>
          {report.sections ? null : warning}
          <Table table={table} caption={table.title ?? report.title} />
          {foot(table.notes ?? [])}
          {report.sections || index < tables.length - 1 ? null : foot(notes)}
        </Card>
      ))}
      {report.sections ? foot(notes) : null}
    </>
  );
}

function Table({
  table,
  caption,
}: {
  table: ReturnType<typeof reportTables>[number];
  caption: string;
}) {
  const { columns, rows, totals } = table;
  return (
    <DataTable
      columns={columns.map((column, index) => ({
        label: column.label,
        figure: isFigure(column),
        title: index === 0,
        cell: (row: ReportRow) => cellText(column, row[column.key]),
      }))}
      rows={rows}
      rowKey={(row) => columns.map((column) => row[column.key] ?? '').join('|')}
      empty={table.empty}
      caption={caption}
      footer={totals ? columns.map((column) => cellText(column, totals[column.key])) : undefined}
    />
  );
}
