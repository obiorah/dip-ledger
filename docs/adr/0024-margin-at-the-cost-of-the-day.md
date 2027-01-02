# 0024: Gross margin and the station's profit and loss

- Status: accepted (CTO, 1 January 2027), P1.7 (RPT-05, EXP1-05, BR-WET-06, BR-MRT-01, WET-11).
- Date: 1 January 2027
- Builds on: [0012](0012-wet-stock-costs-and-derived-figures.md), [0021](0021-mart-stock-timing-and-cost.md),
  [0023](0023-running-stock-position.md)

## Context

A margin needs the cost of each sale. Today's average would change last month's margin with every new delivery. The
ledgers already hold what each movement cost when it happened, so the margin is read from them and stored nowhere.

## Decision

1. **A sale costs the weighted average at its own moment.** Shop sales take `stock_entry_positions.value_kobo` of
   their ledger entry (0023). Fuel is replayed from the tank ledger and the deliveries by `fuelSteps`
   (`packages/domain/src/margin.ts`), which is the shop's `stockSteps` with fuel's rules; the deliveries page now
   reads the same function in place of `averageCosts`. A shift's fuel costs the average when the shift closed.
   Fuel that came by transfer brings the sender's cost (0016).
2. **A return takes its own sale's cost back**, whatever the average is by then. It enters stock at the average, so
   the difference is a cost correction. Damaged goods brought back are a loss at their sale's cost, also while their
   write-off waits for approval: they are gone either way.
3. **A sale with no cost is in no margin.** It is shown in its own column and as a share of sales. Its cost is empty,
   never ₦0. Fuel from a delivery without a cost takes the last known average and is flagged (WET-11).
4. **Sales are without the VAT owed on them; costs are as typed.** `TODO(PRD-GAP)`, in `marginOf`.
5. **A sale counts on its shift's or till's trading day**, as in the daily figures (RPT-13). Everything else counts
   on the day it happened.
6. **The profit and loss lists what the margin does not hold:** approved expenses by category, write-offs, count
   differences, the tanks' loss or gain by the dips at the average at the day's end, what was sent and did not arrive
   (the sender's loss), and shop cost corrections.
7. **Cost corrections** are the stock value that changed without goods moving: stock sold below zero before a dearer
   receipt, and returns at another average. Left out, they would hide a loss. Stock that gets its first price is
   not one: it would read as a gain. Fuel's are not shown: its book stock starts without what was in the tank on the
   first day, so below zero there means little.

So, for every shop item and period, to the kobo: opening value + received + transferred in − transferred out −
closing value = cost of sales + write-offs − count differences − cost corrections − first prices. A test holds this
over a month with late entries, returns and voids.

## Consequences

- A late receipt or a cost typed later changes a past margin. The page says when it was read.
- A till open over the start of a day has its sales in the day it opened, and the stock valuation has them in the day
  they happened, so a single day's check can differ by those sales.
- A station's whole tank ledger is replayed for a fuel margin. If that becomes slow, fuel gets a running position like
  the shop's (0023).
- Costs are seen with `supplier.manage` and `reports.company.view` together: owners and accountants.
