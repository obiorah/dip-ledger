# 0014: Report exports to Excel with write-excel-file, from one report description

- Status: proposed 1 January 2027, P1.7 PR 1 (RPT-12, NFR-15, NFR-25).
- Date: 1 January 2027
- Builds on: ADR 0022 (PDFs with pdfkit); BR-NUM (money and quantities are integers).

## Context

RPT-12 asks that every report exports to Excel (.xlsx) and PDF. NFR-15 asks that the screen, the file and
the PDF agree. The CTO asked (1 Jan 2027) that the library be chosen here, trying write-excel-file first, and
that it meets four checks:

1. Naira and litres are real number cells with their exact decimals, made from the bigint, never from a sum
   in floating point.
2. Days are date cells.
3. Text that starts with `=`, `+`, `-` or `@` stays text (no formula injection from a payee or a note).
4. 10,000 rows (the RPT-12 limit for an export made at once) without much memory.

No paid service or native module may be added.

## Options

- **write-excel-file** 4.1.24 (MIT, pure JavaScript, about 28 small packages with fflate and archiver-node,
  maintained: released 28 Dec 2026). Writes typed cells (`String`, `Number`, `Date`, `Boolean`) with number
  formats, bold, colour, column widths and frozen heading rows. A string is never a formula unless the cell
  says `formula`.
- **SET-08's own writer** (`apps/api/src/setup/spreadsheet.ts`): writes every cell as text, on purpose, for the
  catalogue template. Growing it into number formats, dates, styles and frozen rows would be a small Excel
  library of our own to keep.
- **exceljs** (MIT): larger, with reading, formulas and streaming we do not need, and its last release is old.
- **SheetJS**: its maintained builds are published on its own site, not on npm; the npm copy is years old.

## Decision

1. **write-excel-file** writes every report's .xlsx (`apps/api/src/reports/report-xlsx.ts`). SET-08 keeps its
   own text-only writer and reader.
2. **One description draws all three.** A report makes a `ReportDocument` (`packages/contracts`): typed
   columns (`text`, `day`, `count`, `naira` in kobo, `quantity` in thousandths, `share` in hundredths of a
   percent), rows of integer strings, a total line and notes. The screen, `report-xlsx.ts` and
   `report-pdf.ts` draw it; none of them adds anything up.
3. **Exact numbers.** `reportDecimal` in `packages/domain` turns the integer's digits into a decimal text
   ("0.3" from 30 kobo). The sheet's number is `Number(thatText)`, and `exactNumber` checks that the number
   writes back as the same text, so the file holds exactly those digits; a value past 15 significant digits
   (above ₦10 trillion) is refused rather than rounded. Formats: `#,##0.00` for naira, `#,##0.0##` for
   litres, `0.00%` for shares.
4. **A value not recorded** is the words "Not recorded" in slate, never 0.
5. **Headed by the business (NFR-25):** the business name, the report's title, the station and period, "As
   at" the time the figures were read, then the columns, frozen; "Powered by Dip Ledger" last.
6. **The limit.** Up to `EXPORT_ROW_LIMIT` (10,000) rows the file is made in the request. A test writes
   10,000 rows and checks the time and the memory it takes. Above it, RPT-12's background job takes over
   (P1.7 PR 1b).

## Gaps (TODO(PRD-GAP))

- **Who may export** (CTO, 1 Jan 2027): every station together needs `reports.company.export` (owners and
  accountants); a station manager exports any report they may open for their own station; storekeepers
  export stock reports only.
- **Longest period:** the PRD gives none. A report covers at most 92 days (`REPORT_MAX_DAYS`), a quarter.
- **The business's logo** is not drawn yet, in the PDF as in the purchase order; the name heads every copy.

## Consequences

- The API gains one dependency tree (write-excel-file, fflate, archiver-node). Its files are built in memory:
  fine at 10,000 rows, and the reason bigger exports go to the worker.
- A new report only makes its rows; the frame, Excel and PDF come with it.
