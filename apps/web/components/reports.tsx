import Link from 'next/link';
import {
  reportNotes,
  reportTables,
  type ReportDocument,
  type ReportRow,
} from '@dip-ledger/contracts';
import { cellText, isFigure } from '../lib/reports';
import { Card, DataTable } from './ui';
import { TrendChart } from './wet-stock';

/** The document's tables: the same columns, words and totals as the Excel file and the PDF. */
export function ReportTable({ report }: { report: ReportDocument }) {
  const { notFinal, warnings, notes } = reportNotes(report);
  const tables = reportTables(report);
  const above = (
    <>
      {notFinal ? (
        <p className="warn-box" role="status">
          {notFinal}
        </p>
      ) : null}
      {warnings.map(({ text, links }) => (
        <div key={text} className="warn-box" role="status">
          <p>{text}</p>
          {links.length > 0 ? (
            <ul className="warn-links">
              {links.map(({ label, path }) => (
                <li key={path}>
                  <Link href={path}>{label}</Link>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ))}
    </>
  );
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
      {report.sections ? above : null}
      {report.trends?.length ? (
        <Card title="Loss and gain by day">
          {report.trends.map((tank) => (
            <TrendChart key={tank.tankId} tank={tank} />
          ))}
        </Card>
      ) : null}
      {tables.map((table, index) => (
        <Card key={table.title ?? report.title} title={table.title ?? undefined}>
          {report.sections || index > 0 ? null : above}
          <Table table={table} caption={table.title ?? report.title} />
          {foot(table.notes ?? [])}
          {report.sections || index < tables.length - 1 ? null : foot(notes)}
        </Card>
      ))}
      {report.sections ? foot(notes) : null}
    </>
  );
}

/** Above this many columns the letters are smaller, so that the table fits beside the menu. */
const WIDE = 10;

function Table({
  table,
  caption,
}: {
  table: ReturnType<typeof reportTables>[number];
  caption: string;
}) {
  const { columns, rows, totals } = table;
  return (
    <div className={columns.length > WIDE ? 'report-wide' : undefined}>
      <DataTable
        columns={columns.map((column, index) => ({
          label: column.label,
          figure: isFigure(column),
          title: index === 0,
          cell: (row: ReportRow) => {
            const text = cellText(column, row[column.key]);
            // A day never breaks over two lines.
            return column.type === 'day' ? text.replaceAll(' ', '\u00a0') : text;
          },
        }))}
        rows={rows}
        rowKey={(row) => columns.map((column) => row[column.key] ?? '').join('|')}
        empty={table.empty}
        caption={caption}
        footer={totals ? columns.map((column) => cellText(column, totals[column.key])) : undefined}
      />
    </div>
  );
}
