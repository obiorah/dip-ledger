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
