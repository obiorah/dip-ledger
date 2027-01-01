import type { ReportDocument, ReportRow } from '@dip-ledger/contracts';
import { cellText, isFigure } from '../lib/reports';
import { Card, DataTable } from './ui';

/** The document's table: the same columns, words and totals as the Excel file and the PDF. */
export function ReportTable({ report }: { report: ReportDocument }) {
  const [first, ...rest] = report.notes;
  const notFinal = first?.startsWith('Not final') ? first : null;
  const notes = notFinal ? rest : report.notes;
  const columns = report.columns.map((column, index) => ({
    label: column.label,
    figure: isFigure(column),
    title: index === 0,
    cell: (row: ReportRow) => cellText(column, row[column.key]),
  }));
  return (
    <Card>
      {notFinal ? (
        <p className="warn-box" role="status">
          {notFinal}
        </p>
      ) : null}
      <DataTable
        columns={columns}
        rows={report.rows}
        rowKey={(row) => report.columns.map((column) => row[column.key] ?? '').join('|')}
        empty="Nothing was recorded for these days."
        caption={report.title}
        footer={
          report.totals
            ? report.columns.map((column) => cellText(column, report.totals![column.key]))
            : undefined
        }
      />
      {notes.length > 0 ? (
        <ul className="report-notes muted">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
