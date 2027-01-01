# 0021: Mart stock: figures placed by when things happened, worked out on read

- Status: accepted by the CTO (29 December 2026); proposed 28 December 2026, P1.6 PR 1 (INV-01, INV-05, INV-06, INV-08, INV-09, INV-10, INV-13,
  BR-MRT-01, BR-MRT-02, BR-MRT-05).
- Date: 28 December 2026
- Amended by: [0023](0023-running-stock-position.md) (1 January 2027): the figures of points 3, 4, 5 and 8 are now kept
  beside the ledger instead of being replayed on every read. What they are does not change.
- Builds on: [0012](0012-wet-stock-costs-and-derived-figures.md) (unit costs in millikobo, figures worked out
  on read); hard rule 4 (append-only ledgers); hard rule 5 (offline first).

## Context

The till already posts `sale`, `sale_void` and `return` entries to `stock_ledger`, dated when the phone made
them. P1.6 adds receipts, counts, write-offs and transfers, also from phones that may be offline for hours.
A sale made at 09:30 can reach the server after a count counted at 10:00 has been posted. If figures were
placed by arrival, the same history would give different costs and count results depending on which phone
synced first, and a correction could move the average cost (P1.4 had that bug for fuel).

## Decision

1. **Every figure is placed by when it happened** (`occurred_at`), never by arrival. Ties are broken by a
   sending before its receipt, an original before its reversal, then by entry id, so the order never depends
   on arrival (`inStockOrder` in `packages/domain/src/mart-stock.ts`).
2. **New entry types beside `sale`, `sale_void`, `return`:** `receipt`, `opening`, `count`,
   `count_correction`, `write_off`, `transfer_out`, `transfer_in`, `reversal` (`STOCK_ENTRY_TYPES`). Stock on
   hand is the sum of entries. A sale is never blocked by stock or by a batch.
3. **A reversal counts at the time of the entry it reverses**, whole. A reversed entry and its reversal are
   left out of the replay, as if neither happened, so a correction never moves the average cost. A wrong
   receipt is reversed by an approver with a reason and entered again, never edited.
4. **The weighted average cost is per station and item, per base unit, in millikobo (0012)**, worked out on
   read by `replayStock` from the ledger and its source rows (receipt and opening lines carry the cost in
   kobo per pack; `packUnitCostMillikobo` divides by the factor once, half-up). With stock at zero or below,
   the average becomes the incoming cost. An item never received at a price has no average: "Cost missing",
   never ₦0. No average-cost table is stored.
5. **Transfers:** stock leaves the sender on sending and enters the receiver on receipt, at the sender's
   average when it left. A receipt dated before its sending (a wrong phone clock) counts at the sending.
6. **Counts (BR-MRT-05):** each count line stores when it was counted. Its difference is the counted quantity
   less stock at that moment, posted as a `count` entry dated at that moment. From then on stock at that
   moment must equal what was counted: when an entry arrives later that happened at or before a posted
   line's time, a `count_correction` of the opposite quantity is posted in the same transaction, dated at
   the earliest such line (`lateCountCorrection`). Later lines need nothing: from there on stock is again
   what the counts say.
7. **Batches (INV-09) are worked out on read**, first-expiry-first-out, from receipt lines that carry a batch
   and expiry (`replayBatches`), only for items that track expiry. The cashier is never asked for a batch.
8. **Valuation at a past date (INV-13)** is the same replay cut at that date.
9. **Schema arrives with its feature.** Each P1.6 PR adds the tables and `stock_ledger` columns it needs
   (`reverses_id` with receipts, the corrected line with counts), so each migration stays small.

## Consequences

- A full replay of an item is linear in its entries. With 3,000 items and 100,000 rows that is about 33
  rows an item; the timings are measured in the P1.6 report. If a page becomes slow, a cache that can be
  rebuilt from the ledger may be added with its own ADR (ARCHITECTURE: cached balances must be rebuildable).
- Negative stock is valued at its average (TODO(PRD-GAP) in `positionValueKobo`).
