# 0025: Lodgements and the business's bank accounts

- Status: accepted (CTO, 1 January 2027), P1.7 (RPT-09, NFR-22).
- Date: 1 January 2027
- Builds on: the daily figures (RPT-13) and the photos of records (NFR-22)

## Context

RPT-09 sets the cash there was to lodge beside the cash that was lodged, per day and as a running total. One slip can
hold several days' cash, and one day's cash can go in several slips.

## Decision

1. **The cash to lodge is `cashToLodge` in the daily figures**, read when shown. It is stored nowhere, so a late upload
   changes the day it belongs to.
2. **A lodgement stores how much of it went to each trading day** (`lodgement_days`): the oldest ticked day first, up to
   what it still had to lodge, and the rest on the last day (`splitLodgement`). Worked out again at each reading, one
   late shift could move money between days that were settled weeks before.
3. **Lodgements are append-only.** A wrong one is reversed with a reason and recorded again. Over-lodged is shown and
   never refused: the cash is in the bank. The same account, day, amount and reference twice is refused.
4. **The running total starts at the first day any lodgement of the station is for**, or a later day the owner sets
   (`stations.lodgements_start`; CTO, 1 Jan 2027). From the station's first day it would be huge for everyone who starts
   recording lodgements later. What came before the period is its first line, "Brought forward", so a day shows the same
   total whatever dates are picked. It is added up in the database at each reading and stored nowhere, so a late upload
   or a reversal corrects it.
5. **Bank accounts are a setting of the business**, with at most the last four digits of the number. They are archived,
   never deleted.
6. **Owners and accountants record** (`reports.company.view`); a manager sees their own station. No new permission.
   `TODO(PRD-GAP)`.

## Consequences

Two lodgements for one station queue on a lock, so they cannot fill the same day twice. When a day's cash changes after
it was lodged, that day shows short or over and the running total is still right.
