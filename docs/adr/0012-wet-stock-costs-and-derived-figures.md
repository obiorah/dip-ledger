# 0012: Wet stock: unit costs in millikobo, and figures worked out on read

- Status: proposed (26 December 2026), P1.4 PR 1 (WET-01 to WET-13, BR-WET-01 to BR-WET-07).
- Date: 26 December 2026
- Builds on: BR-NUM in [ARCHITECTURE.md](../ARCHITECTURE.md), hard rule 4 (append-only ledgers)

## Context

BR-WET-06 divides a delivery's landed cost by its received litres. That is rarely a whole kobo per litre:
₦26,600,000 over 32,900 L is ₦808.5106… a litre. Rounding it to kobo before averaging would move a station's
fuel cost by up to half a kobo a litre on every delivery, and the error would build up.

The PRD also asks for figures that change when something earlier changes: a reopened shift recalculates the
day (WET-07), and a cost entered later on the web recalculates the averages (WET-06, WET-11) without changing a
litre. Stored daily or average rows would have to be updated, which the ledgers do not allow.

## Decision

1. **A cost per litre or kg is kept in thousandths of a kobo, suffix `_millikobo`**, worked out with one
   half-up division (`deliveredUnitCostMillikobo` in `packages/domain/src/wet-stock.ts`). It is never stored:
   stored costs stay in kobo (`product_cost_per_unit_kobo`, `freight_kobo`, `other_costs_kobo`). A value of
   stock goes back to kobo once, half-up (`stockValueKobo`).
2. **The daily reconciliation and the weighted average cost are worked out when read**, from the append-only
   rows (`dips`, `tank_ledger`, `deliveries`, `delivery_costs`, `wetstock_tolerances`), by `reconcileDay` and
   `fuelSteps` (`averageCosts` until ADR 0024). There is no `wetstock_daily` or average-cost table. A reopened shift reverses and reposts
   its `tank_ledger` entries; a later cost is a new `delivery_costs` row; the next read shows the new figures.
3. **The tank ledger posts sales by shift closing.** One `sale` entry per tank per closing, from
   `shift_closing_segments.sold_milli` (already net of pump tests) grouped by `shift_nozzles.tank_id`. A
   reopening adds a `reversal` naming each entry it takes back, in the same transaction as the new closing's
   entries.

## Consequences

- Reading 30 days of a tank (WET-12) sums its ledger and dips for those days. If it becomes slow, a cache
  that can be rebuilt from the ledger may be added (ARCHITECTURE: cached balances must be rebuildable), with
  its own ADR.
- Reports that show a cost per litre round the millikobo figure to kobo for display only.
