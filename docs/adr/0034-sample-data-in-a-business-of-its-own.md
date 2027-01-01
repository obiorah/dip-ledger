# ADR 0034: sample data lives in a business of its own, which can be erased

Date: 1 Jan 2027. Status: **accepted** on 1 Jan 2027 by the CTO, with the one exception in `refuse_change()` and its three conditions.
Serves ONB-05 and ONB-S3.

## The problem

ONB-05 asks for a week of shifts, dips and shop sales that an owner can look around in, and that "remove sample data"
deletes completely. Our ledgers refuse every deletion, also by the owner of the database, and that must stay so for
every real business.

## Decision

"Load sample data" makes a **second business**, "Sample: Sunrise Filling Station", and the owner switches to it with the
business switcher they already have (PLT-08). Nothing of it is ever written in the real business, so its figures cannot
mix with real ones in any report. Removing it erases that whole business.

### Why it can never be a real one, or the other way round

A new table `sample_tenants (tenant_id, owner_user_id, created_at)` says which businesses are samples. It is the only
thing that says so; there is no flag on `tenants` that an update could change.

- A row can be added only in the transaction that makes the business itself: a trigger compares the business's
  `created_at` with the time of the transaction. A business that exists already can never become a sample.
- No row can be changed, by anybody. It goes only together with its business, in the erasure below. So a sample can
  never become a real business either: there is no "keep this data" button.
- One sample per owner at a time (a unique index on `owner_user_id`).

### How it is erased, with the triggers in place

Every append-only table refuses through one function, `app_private.refuse_change()`. It gets **one** exception, for which
all of these must hold at the same moment:

1. the statement is a `DELETE` (an `UPDATE` and a `TRUNCATE` stay refused for samples too);
2. the database role is `app_sample_eraser`, a new role that only the erasing job uses;
3. the row's `tenant_id` is in `sample_tenants`.

For a row of a real business the third is never true, so the function answers exactly as today, whoever asks. Two more
locks stand in front of it and do not depend on it: `app_sample_eraser` has no `BYPASSRLS`, and its row-level policy on
each table shows it rows of sample businesses only, so it cannot even see a real one. `app_user` gets no new right to
delete.

The job deletes in the order of the foreign keys, children first, in one transaction, and ends by counting: if any table
still holds a row of the sample, everything is rolled back and the platform admins are told. The list of tables is read
from the database, not typed. (Today 114 tables hold business data and their foreign keys form no circle.) The files go
last, by the sample's own folder in the store (`<tenant_id>/`), and again the next day if the store was away.

The audit entries of the sample go with it. What stays is one entry in the **real** business's audit log: who loaded or
removed the sample, and when.

### It counts for nothing

| What                           | How                                                                                                                                                                              |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Limits of the plan             | They are counted per business, so the sample's station and staff never touch the real one's. The sample has its own fixed limits: 1 station, no new staff, no devices.           |
| Bill and trial                 | It gets no subscription and no row in `billing_schedule`, so the billing worker never meets it. What it may use is fixed: everything in Growth. Billing pages do not open in it. |
| "Trials before" in the console | Counted from subscriptions, so it does not count.                                                                                                                                |
| Metrics and the console's list | `app_console` reads through views without `sample_tenants`; the console shows "has a sample" on the real business and no more.                                                   |
| Notices, emails, push, digests | The delivery service stops at a sample, before anything is sent. In the app its alerts do show, as they are part of what there is to learn.                                      |
| Contacts and consent           | Written only at a real sign-up. The sample's staff are names without an address or a number.                                                                                     |
| Invoices, receipts             | No email button works. Each PDF and export carries "SAMPLE" across it.                                                                                                           |
| Support access, AI             | None.                                                                                                                                                                            |

### What the owner sees

- The button is on the set-up page and in Settings, for the owner only. While the sample is open, every page carries a bar
  that cannot be put away: "Sample data. Nothing here is real." with "Back to <business>" and "Remove sample data".
- Everything works in it as in a real business, as trying things out is its purpose, except what the table above stops.
- The week always ends yesterday: it is made from the demo seed, through the same domain services as real records, so that
  its totals agree with each other.
- It stays until the owner removes it (question 2). They can load a new one at once.

### How the phones see it

They do not. A phone belongs to one business through its registration, a sample takes no registrations, and PowerSync
gives rows only to a token of the phone's own business. So no sale can be rung up in the sample by mistake on a real
forecourt. Learning the phone is ONB-07.

The sample's rows do pass through PowerSync's storage, as it copies whole tables, and leave it again when they are erased.
For 1 week of 1 station that is little; it is to be measured before this is built.

## What was weighed and not chosen

- **Inside the real business, with a mark on each row.** Every report, total and stock figure would have to leave marked
  rows out, for ever; one that forgets shows the owner false money. Erasing would need deletion rights on real ledgers.
- **Switching the triggers off while erasing** (`session_replication_role`, or `DISABLE TRIGGER`). For that moment nothing
  protects any business, and the job would need to be a superuser or the tables' owner.
- **A database or schema of its own for samples.** Erasing would be one `DROP` and the function would stay untouched, which is
  the strongest of all. But people, sign-in and the switcher are in the main database, every migration would run
  twice, and `withTenant` would have to choose between two databases on each request. A mistake there is worse than the
  exception above. It stays the way out if the exception is not acceptable.
- **Hiding instead of deleting.** ONB-05 says "deletes it completely".

## How it will be proven, before it may be merged

- As `app_sample_eraser`: deleting a row of a real business fails on **every** table, one test per table, from the database's
  own list, so that a new table is covered by itself. The same as `app_user` and as the tables' owner.
- With the row-level policies taken away in the test, the triggers alone still refuse; with the trigger's exception open,
  the policies alone still hide. Each lock holds without the other.
- Marking an existing business as a sample fails, as every role. Changing or removing a mark fails.
- After erasing, no table holds the sample's id, and a checksum of every other business is the same as before.
- The bill, the metrics, the limits, the console's list and the sent messages are the same with and without a sample.

## Answers of the CTO (1 Jan 2027)

1. The one exception is accepted, with all three conditions and the whole test plan. The tests per table are a condition for merging.
2. A sample does not erase itself; only the button does.
3. The sample opens everything in Growth, also for a Starter owner, with the plan's name beside what theirs lacks.
4. ONB-05 now says "a sample business with one station".

## As built: the database (first PR)

- `app_private.let_samples_be_erased` puts the restrictive policy `samples_only` on a table and gives the eraser its rights. It is
  called by `enable_tenant_rls`, which every tenant table already needs, so a new table is covered by itself. `check-rls` fails CI on
  a table without it, and on any right of the eraser beyond this. Without that policy `tenant_isolation` alone would have shown
  the eraser a real business, as it holds for every role.
- The `created_at` and the id of a business can no longer be changed by anybody, or a real one could be made to look new.
- The mark cannot be taken away by itself. It goes with the business, and with it the made-up staff, known by their address at
  `<the sample's id>.sample.invalid`, and the "active business" of sessions that had it open.
- "No table still holds a row" is counted just before the business's own row goes, as afterwards the eraser would see nothing,
  whatever was left. The business is locked from the first deletion on, so nothing can be added meanwhile.
- The lock against a real row is double on the append-only tables (policy and trigger). On a table that may be changed there is no
  trigger; there it is the policy, and the eraser has no right to insert or update anywhere.

## As built: loading, the bar and removing (second PR)

- `apps/api/src/onboarding/sample/`. The week is a list of the records a phone would have sent, applied by the same handlers that
  take real uploads; lodgements and the bank statement go through the services of the bank pages. So the figures and the stock
  positions made from those records are there too, by themselves. Loading takes about two seconds.
- In the week: 14 fuel shifts (one short and accepted, one that waits for the owner), a delivery, a tank that loses 260 litres
  on one day, 63 shop sales, a day whose cash was lodged ₦10,000 short, and two days still to lodge.
- The made-up staff cannot sign in and the phone of the sample is removed from the start, so nothing can come in through them.
- `SampleGuard` refuses what would reach outside: the plan and its bills, invitations, phones, a second station, licences,
  support access, a person's own numbers and push. The list is `NOT_IN_SAMPLE`.
- Notices stay in the app. Emails and push are stopped where they are chosen and once more where they are sent. An emailed receipt
  or order is marked as not sent, with the reason.
- A sample opens on its last day of work, as its "today" is empty. Platform announcements are not shown in it.
- Loading first writes the order to remove the sample, due in ten minutes, and withdraws it when the week is whole. So a server that
  stops half way leaves nothing behind, and nobody sees a half-made sample.
- PDFs carry SAMPLE across each page, and Excel files say it in the first line.
- The console has a restrictive policy on every table it reads that leaves samples out. `console_may_read` makes it and `check-rls`
  asks for it. A business's own page there says since when its owner has sample data.
- A station used to put its business in the schedule of the bills; for a sample it does not.
- Removing: the business is gone for its owner at once. The worker erases the rows within seconds and then the files. If the file
  store or the database is away, it tries again after 1, 4, 16, 64 minutes and so on, then daily, and each failure is an
  error in GlitchTip.

### What it does to PowerSync's storage (measured 1 Jan 2027, PowerSync 1.31.1)

|                             | Entries | Storage                  |
| --------------------------- | ------- | ------------------------ |
| No sample                   | 230     | 0.4 MB                   |
| 1 sample                    | 979     | 2.0 MB                   |
| 10 samples                  | 7,720   | 15.3 MB                  |
| The 10 erased               | 13,470  | 18.2 MB                  |
| After PowerSync's `compact` | 1,270   | nothing of a sample left |

So one sample is about 1.5 MB in storage, and none of it is ever sent, as no phone can ask for it. Erasing adds entries and frees
nothing until `compact` runs, which nothing did so far. The server kit now runs it each day (`powersync-compact`).

Erasing a closed business after 12 months (NFR-08) is another matter and is not opened by this: it concerns real records
and needs its own decision.
