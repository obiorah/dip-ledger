# 0038: A card terminal's total is corrected in the open, and the shop's tills have totals too

- Status: accepted (asked for by the CTO, 2 January 2027: PRD-GAPS Nos. 10 and 112).
- Date: 2 January 2027
- Serves: SHF-13, BR-SHF-09, DEV-09, RPT-09, POS-11, POS-12.
- Settles: the open point on terminal totals of [0008](0008-p1.3-owner-questions.md). Amends
  [0007](0007-p1.3-prd-gap-decisions.md), items 9 and 10.

## Corrections (No. 10)

1. **Every entry is kept and the last one counts**, as before. An entry that changes the total of a terminal needs a
   reason. The same total entered again changes nothing and needs none.
2. **The report shows each change**: the total before, the total after, who, when and why. On the web, on the phone, on
   paper and in the PDF. Going back to the first total does not hide the changes in between.
3. **After the trading day has ended only an owner replaces a total.** A first total of a terminal may still be entered by a
   manager. This also holds for a reopened shift, where 0007 item 10 let a manager correct terminal totals.
4. **From a phone, nothing is lost.** A change made before the day ended, by the phone's clock, and uploaded after is accepted,
   marked as late on the report, and listed in "Needs attention". So is a change without a reason: two phones that were offline
   do not know of each other's totals, and an older app does not ask. A change made after the day ended by somebody who
   is not an owner is refused into "Needs attention".
5. The rules files for sync stay as they are. The reason and the name come to the phone with the sync token.

## The shop's tills (No. 112)

6. **At the close of a shop till the cashier enters the end-of-day total of each card terminal the till used**, or says there
   is no slip. The totals have a table of their own, `till_terminal_totals`, append-only as `terminal_totals` is. A forecourt
   till has none: its sales are in its shift's check.
7. **Not entered is not zero.** A till without totals has no difference and no alert, and the report says "not entered". An
   app older than 0.3.0 sends none and still closes. A manager can enter them later on the till's page, by the
   rules for corrections above. Nothing about a terminal ever keeps a till from closing.
8. **A terminal is checked once.** One that only the till used is checked against that till's card sales. One that the
   forecourt used too, known by its name, is checked for the whole day: the card sales of that till and of those shifts
   together, against the last total entered of each terminal. Neither the till nor the shift then shows a difference of its
   own. So on a shared terminal each person types what the slip says, and not a share of it.
9. The phone gets the station's counted tills with the sync token (`shopTills`), and works out the same check offline with the
   same function, `dayCards` in `packages/domain`.
10. Open: two shop tills that share a terminal with each other. See PRD-GAPS No. 112.
