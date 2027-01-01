# 0023: A running position for shop stock, kept beside the ledger

- Status: accepted (direction given by the CTO, 1 January 2027).
- Date: 1 January 2027
- Serves: INV-01, INV-05, INV-06, INV-08, INV-10, INV-13, BR-MRT-01, BR-MRT-05; RPT-05 and the dashboard later.
- Amends: [0021](0021-mart-stock-timing-and-cost.md), points 3, 4, 5 and 8: the figures are the same, but they are kept and no
  longer replayed on every read.

## Context

Every stock page replayed the station's whole ledger. That time grows with every sale, and gross margin (P1.7) needs the
cost at the moment of each sale, for a month at a time.

## Decision

1. **`stock_ledger` stays the only truth.** Two derived tables stand beside it:
   - `stock_positions`: an item at a station now (on hand, average cost, as of which entry);
   - `stock_entry_positions`: one row per ledger entry, with when it counts, the cost it moved at, its value, and the
     position after it.
2. **A position per entry, not per day.** The position at any moment is the last row up to it. That gives the end of any
   trading day, and also the moment a count line was counted, which a daily row cannot. It does not depend on the hour a
   trading day starts, which a business can change.
3. **One formula.** `stockSteps` in `packages/domain` replays entries from a start. An empty start is the full replay; the
   positions just before a moment are the start for everything else.
4. **Same transaction.** `postStock` is the only way in. It locks the items' rows of `stock_positions`, adds the entries
   and any count corrections, and brings the positions up to date. The rows are locked at every station of the business and
   always in the same order, so two postings of an item wait for each other and never deadlock.
5. **Late entries.** An entry later than all that is known of its item is added on. A late entry, a late cost or a reversal
   replays that item at that station from that moment. If the item left in a transfer since, it is replayed at every
   station, because the goods may have arrived there at another cost.
6. **Never silently wrong.** A trigger on `stock_ledger` marks an item stale on every new entry, and the code above clears
   the mark before it commits. An entry that got in another way (an older API during a deploy, a hand-made row) leaves the
   mark, and the next read works the item out again first. The migration marks everything in the same way.
7. **`pnpm stock:rebuild`** makes the positions again from the ledger, for all businesses or one, at any time.
   `--check` changes nothing and says how many figures differ.
8. **The value identity.** Each row holds `value_kobo` (what moved, at its cost) and `revalued_kobo` (the rest of the change in
   stock value: stock below zero that gets a price, a first price, and rounding). Over any period, opening value + values +
   revaluations = closing value, exactly.

Batches near expiry are still worked out on read, for the items that track expiry only.

## A small correction

A take back dated before its sending (a wrong clock) now counts when the goods left, as an arrival already did.

## Proof

`apps/api/test/mart/stock-positions.test.ts` posts 400 steps for each of three fixed seeds, one to four at a time, a third of
them up to a week late: sales, returns, receipts, reversals, counts, write-offs, transfers, arrivals and take backs, for four items at
two stations. Then every stored row, and the position at 25 random moments, is compared with a full replay, to the unit and
to the millikobo. Leaving out the other stations, the lock or the late entries makes it fail.

## Speed

`pnpm --filter api test:speed`: 3,000 items, 99,900 ledger rows, over HTTP. Measured on the cloud machine (4 cores), the
middle of five runs. The PC gives other figures.

| What                                     | Before | After  | Target |
| ---------------------------------------- | ------ | ------ | ------ |
| Stock page                               | 366 ms | 27 ms  | 500 ms |
| Valuation, now                           | 371 ms | 37 ms  | 500 ms |
| Valuation, 35 days ago                   | 366 ms | 54 ms  | 500 ms |
| Item detail (movements)                  | 12 ms  | 10 ms  | 500 ms |
| Start of a full count                    | 725 ms | 193 ms | 500 ms |
| 500 count entries                        | 486 ms | 101 ms | 500 ms |
| Count detail                             | 470 ms | 81 ms  | 500 ms |
| Submit a full count (waits for approval) | 922 ms | 184 ms | none   |
| Approve and post a full count            | 799 ms | 697 ms | none   |
| Sale upload, 5 lines                     | 18 ms  | 22 ms  | 150 ms |
| Sale upload, 5 lines, 40 minutes late    | 16 ms  | 20 ms  | 150 ms |

The first read after the migration works out the whole station once: 2.6 s here. `pnpm stock:rebuild` after the migration
spares people that wait.

Query plans:

- Now: an index scan on `stock_positions_station_idx`.
- A past moment: for each item, `Limit → Index Scan Backward using stock_entry_positions_item_idx`, one row read,
  0.004 ms an item, 15 ms for 3,000.

## Consequences

- A sale writes two more rows a line, and the derived table is about as large as the ledger.
- Sales of the same item at two stations of a business wait for each other for the length of one posting.
- Whoever adds another way to move stock goes through `postStock`.
