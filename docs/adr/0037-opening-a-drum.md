# 0037: Opening a drum moves stock between two items at the same value

- Status: accepted (asked for by the CTO, 2 January 2027).
- Date: 2 January 2027
- Serves: BR-MRT-03, BR-MRT-01, BR-MRT-02, INV-01, INV-13; MWH-12 later.
- Extends: [0021](0021-mart-stock-timing-and-cost.md), [0023](0023-stock-positions.md).

## Context

BR-MRT-03 says that open-drum lubricant is sold in litres "from a drum item", and that a drum opened is converted to its
litres at the time it is opened. Until now every stock entry was about one item, and a cost never passed from one item to
another.

## Decision

1. **Two items.** The drum is one (base unit "drum"), and what is sold loose is another (base unit litre, sold to 0.1).
   The drum item says what it opens into and how many litres one holds: set on the web, with the rights of the catalogue.
   One step only: what comes out of a drum is not opened again.
2. **Two entries, one opening.** `stock_drum_openings` keeps each opening: whole drums, who, when, on which phone. It posts
   `drum_out` on the drum item and `drum_in` on the litre item, both at the moment the drum was opened. All are append-only.
   An opening made by mistake is put right by a count of both items.
3. **Worth the same, to the kobo.** The drum leaves at its average cost. The litres enter with that whole amount, not with a
   cost per litre rounded from it. So what the one item loses the other gains, and profit does not change.
4. **Late costs follow.** When the value of an opened drum changes later (its receipt synced late, say), the litre item is
   replayed from that moment, in the same transaction, and with it the cost of the litres sold since. A posting locks the
   items its drums were opened into together with the drum, in the same order as always.
5. **On the phone, offline.** The sync token names the drum items and their litres; the phone keeps them in a table of its
   own, so the sync rules stay as they are. The phone sends what it showed. If the setup on the server is different by then,
   the upload is refused into "Needs attention"; litres are never taken from a phone.
6. **Never refused for want of stock, and never silent.** The drum is open already. If the books then have fewer than none,
   the managers and owners get an alert.
7. **Who.** The PRD does not say. Until it does: whoever may count stock (`stock.count`). `TODO(PRD-GAP)`.

## Consequences

- An oil that is kept as one item in litres with a "drum" pack works as before: its stock is in litres from the day it is
  received, and there is nothing to open.
- An older phone does not show "Open a drum" and is not affected.
