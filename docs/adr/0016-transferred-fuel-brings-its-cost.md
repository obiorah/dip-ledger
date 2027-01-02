# 0016: Transferred fuel brings its cost

- Status: accepted (CTO, 2 January 2027), P1.7 (WET-13, WET-11, BR-WET-06)
- Date: 2 January 2027
- Builds on: [0012](0012-wet-stock-costs-and-derived-figures.md), [0021](0021-mart-stock-timing-and-cost.md),
  [0024](0024-margin-at-the-cost-of-the-day.md)

## Context

Fuel that arrived from another station was worth the average of the station it arrived at. Moving fuel so changed what the
two stations' stock was worth together, and the margin of both.

## Decision

1. Fuel that arrives by transfer enters at the sending station's average of the moment it left, and the receiving
   station's average is worked out again. It is the shop's rule and the shop's function (`stockSteps`, through
   `fuelSteps`).
2. To know that average, the replay holds the station and every station whose fuel reached it, straight or through another.
3. Without a cost at the sender the arrival has none: it keeps the receiver's last known average, as a delivery without a
   cost does (WET-11), is never ₦0, and both margin reports say so. A cost typed later flows on.
4. A transfer that is taken back is a reversal of its entries and changes neither average. The app has no button for it.

## Consequences

- Costs are worked out when read (ADR 0012), so transfers recorded before this count by the new rule at once. Nothing was
  migrated, and no posted entry changed. Past margins of stations that received fuel can change.
- What is lost on the way stays the sender's loss, at the cost it left with.
- The slowest margin report of 31 days and 20 stations on the year of ADR 0028 takes 2.9 s as before, and 6.5 s when all 20
  stations have sent to each other in one chain. The target is 15 s.
