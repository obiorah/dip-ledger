# ADR 0033: a plan change is a new version and a rollout, which each business takes up by itself

Date: 1 Jan 2027. Status: accepted (within the CTO's P1.8 prompt: versions, never edits). Serves ADM-05, ADM-10, BIL-01,
BIL-09, BIL-12, BIL-13, ADM-12 and BR-SUB-05 to BR-SUB-11.

## Decision

The console never writes in a business's subscription. It adds a **version** of a plan (`plan_versions` and its features
and limits, which nobody can change) and a **rollout** (`plan_rollouts`, append-only) that says who the version is for. The
worker then carries out each rollout for each business, once, in that business's own transaction and under its RLS. What it
meant for the business is one row in `scheduled_plan_changes`.

So the console's role gets no right to write in a tenant table, a change for a thousand businesses is no single long
transaction, and a worker that stops halfway goes on where it was.

## What happens to a business

| The new version, against the one the business is on        | A business that pays                                                                          | One on trial, or not paying    |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------ |
| only adds (lower price, higher limit, new feature)         | has it within a minute, and a notice in the app (BR-SUB-07)                                   | has it within a minute         |
| takes something away, "at renewal"                         | gets an email and a notice; it applies at the first renewal 30 days later or more (BR-SUB-08) | stays, until it chooses a plan |
| takes something away, "they keep the version they have"    | stays for good                                                                                | stays, until it chooses a plan |
| a move to another plan or version (ADM-10), whatever it is | always with an email and 30 days' notice, at a renewal                                        | stays, until it chooses a plan |

- A change that both adds and takes away counts as taking away, as a whole.
- `rolloutFor` in `packages/domain` decides. The console's preview and the worker ask the same function.
- A business waits for one change at a time. A later one replaces it. Where the later one is no worse than what the owner
  was told, the first notice still counts; else the 30 days start again.
- Renewals, quotes and the charge all take their price from `PlanChangesService.versionAt`.
- An owner who chooses another plan gets its latest version, and the change that was waiting no longer comes.
- Who only changes the interval keeps their version, also an old one or that of a retired plan.

## Rules in the console

- "Publish" appears only after the page has shown who is reached, and again after each change of the form.
- Two admins cannot both build on the same version: the second is told to load the page again.
- A plan is never deleted. The last offered plan cannot be retired.
- A move away from a plan's latest version needs the plan to be retired first. Otherwise businesses could still choose it.
- Every change is in the admin log with before and after.
- The trial's length is a platform setting, for new sign-ups only.

## Add-ons and the AI cap (BIL-13, ADM-12)

- An add-on's terms are said **for each plan it goes on** (`plan_id` on its features and limits). Before, an add-on gave
  the same on every plan, which BR-SUB-11 does not allow. One price counts on all its plans.
- Add-ons are versioned like plans. There is no rollout table for them: a business compares its own version with the
  newer ones and writes one row for each in `addon_change_notices`, which never changes. The 30 days are counted from
  that row. `addonVersionAt` in `packages/domain` then says which version a renewal pays for.
- The platform-wide AI cap works the same way. Its rows are append-only, and the day a business was told is its own.
- An add-on counts once the rest of the period is paid, renews with the plan, and is stopped at a renewal (BR-SUB-05).
  An upgrade to a plan it does not go on ends it, and the quote says so.
- After a break, when everything is chosen anew, the add-ons a business had come back in their latest version. They can be
  stopped on the same page.
- The limits of an add-on are not added to the plan's: the most generous one counts (BR-SUB-11).

## When there is less than before (BR-SUB-09)

- A feature the plan lacks is closed, as BIL-08 says. If the business has records of it, **reading** is open: the
  entitlement guard lets GET through, and every other method is refused. "Has records" is asked of the tables named in
  `RECORDS_OF`, so a new feature has to name its own.
- Above a lowered limit nothing is switched off. The check at creation (BR-SUB-04) already refuses one more. The owner
  sees a line above the pages, and on _Plan and billing_ what is over and how to solve it.

## Metrics and announcements (ADM-07, ADM-08)

- Metrics are not stored. Each month is worked out from the paid bills (`monthMetrics` in `packages/domain`), so they
  need no new reading right for the console's role. MRR is what was paid for a period, without VAT and after discounts,
  divided by its months. A missed renewal counts for the 7 days of grace.
- The PRD does not define "active": here it is paying or on trial, and not suspended.
- An announcement's words never change: it is stopped and written again. `app_user` can only read the table.

## Open questions for the product owner

The PRD does not say whether the yearly, volume and coupon discounts count for add-ons. Default: they do
(`TODO(PRD-GAP)` at `perStation`).

BR-SUB-07 gives what only adds to "every subscriber of the plan", and BR-SUB-08 lets some keep an older version. Default:
each business's own version is compared with the new one. One that kept a lower price therefore keeps it, and does not get
what was added since (`TODO(PRD-GAP)` at `rolloutFor`).
