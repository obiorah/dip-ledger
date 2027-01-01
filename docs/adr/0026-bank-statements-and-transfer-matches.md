# 0026: Bank statements and matching transfers

- Status: accepted (CTO, 1 January 2027), P1.7 (RPT-09, BR-SHF-10).
- Date: 1 January 2027
- Builds on: bank accounts (ADR 0025), the daily figures (RPT-13)

## Context

Transfers recorded at the stations are compared later with the bank's own statement, which a person downloads as CSV.
Every bank has another layout, statements overlap, and their lines are customers' names and amounts.

## Decision

1. **The server reads the file, in two steps.** A preview keeps nothing and shows the first lines, the problems and what
   is new. The import sends the same text again and is all or nothing. The file itself is not kept. At most 1.5 MB and
   10,000 lines; a request is limited to 2 MB.
2. **One reader, in `packages/domain`** (`readStatement`). Cells are text and are never run. Dates are day first.
   Amounts go from digits to `bigint` kobo. A problem names the row, the column and the reason, never the cell. A row
   with more cells than the headings is a problem: an unquoted "5,000.00" would otherwise read as ₦5.
3. **The columns are remembered per bank account** with the headings they were chosen for, and used again only when a
   file has the same headings.
4. **Doubles are found by counting, not by a key.** Equal lines (day, amount, narration, reference) are counted in the
   file and in what the account has. On a day strictly inside either statement, that statement has the day whole, so
   the larger count is the true one. On a day at the edge of both, each may have been cut short, and the person says how
   many are new. Nothing is guessed there.
5. **Matches are rows of their own** (`bank_matches`, undone by `bank_match_undos`). They touch no sale, shift, till or
   difference. One transfer and one line of the same amount within a day are suggested only when neither has another
   that fits. A person confirms each, or all at once. By hand the amounts must be equal too, on any day.
6. **A shift recorded as totals is one record**, the transfers of its latest count, and takes several lines up to that
   total: no single transfers are recorded for it. `TODO(PRD-GAP)`.
7. **Statements are append-only.** One imported into the wrong account is taken back whole, with a reason, once none of
   its lines is matched.
8. **Only owners and accountants of the whole business** see statements and matches (`reports.company.view` without a
   station). The audit log names ids, counts and days, never a narration or an amount. A database error during an import
   is replaced before it is logged, because it repeats the values.

## Consequences

Imports and matches of a business queue on one lock. When a matched sale is voided later, the match stays and is shown
as "Voided or changed since", for a person to undo. Lodged cash appears among the lines without a transfer; matching it
with lodgements is AI2-07 and INVC-10, in later phases.
