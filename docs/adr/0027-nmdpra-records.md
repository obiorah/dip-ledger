# 0027: The NMDPRA records and the station's logs

- Status: accepted (CTO, 1 January 2027), P1.7 (RPT-10, RPT-11).
- Date: 1 January 2027
- Builds on: wet-stock figures worked out when read (ADR 0012), the report frame (RPT-12)

## Context

NMDPRA's own form is not known yet. The records must show what the Tanks page shows, and a business must be able to
bring the columns in line with what its inspector asks for.

## Decision

1. **The figures come from the reconciliation of the Tanks page** (`wetStockDays`), added up by product. Nothing is
   stored and there is no second formula.
2. **A product's opening stock, closing dip or variance is given only when every tank of it has that dip.** Otherwise it
   is not recorded, and the Dips column says which is missing, or "No dip". The monthly variance adds up the tank days
   with both dips, as the wet-stock report does, beside the number of days without one.
3. **The layout is a setting of the business** (`tenants.stock_record_layout`): per column shown or not, its name and its
   place, and the day a reporting month starts on. It is laid over the columns the code has, so a column added later
   appears at the end for everyone. The screen, Excel and PDF all follow it.
4. **The pump-test log keeps tests that were taken back**, marked so. Calibration dates are recorded from CMP-03 on; the
   column is there and empty until then. `TODO(PRD-GAP)`.
5. **The price log is worked out from the prices**: each moment at which a station's charged amount changed, with the
   amount before. A company price set while the station has its own is no change there. Fuel only. `TODO(PRD-GAP)`.

## Consequences

Litres only, so a storekeeper opens the records and the pump tests, not the price log. The business's logo on the files
is the report frame's to draw and is not done here.
