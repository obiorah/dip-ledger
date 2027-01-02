# ADR 0029: all records of a business as one file

Date: 2 Jan 2027. Status: accepted (CTO, 2 January 2027, "PR 3: NFR-08"). Serves NFR-08, PLT-11, BR-SUB-03 and RPT-12.

## What it is

An owner presses "Make the file" under Settings. The worker makes one ZIP: a CSV for each kind of record, every photo, licence
and the logo, and a README that says what is what. It can be fetched for 7 days; then it is deleted.

## Decisions

- **Two lists name every table**, in `apps/api/src/business-export/export-tables.ts`: in the file, or left out with the reason.
  A test compares them with the database, so whoever adds a table has to choose.
- **What is secret stays out by its name.** A column with a word such as hash, secret, token, key or PIN in its name is not
  exported unless the list says so. A new secret is out without anybody thinking of it. Tests fill every table of two
  businesses and look for each secret, and each id of the other business, in the file.
- **Row-level security does the separating.** The worker reads as `app_user` inside `withTenant`, like everything else. Files are
  those stored under the business's own id.
- **One moment.** All records are read in one read-only transaction, so that the items of a sale are never there without the
  sale. `withTenant` has the option `snapshot` for it. Photos follow after it; they never change.
- **It is never whole in memory or on disk.** Rows are read 2,000 at a time and the ZIP goes to the file store in parts while it is
  made. If anything breaks, the store drops the parts, and it is tried again, five times at most. `yazl` writes the ZIP (MIT, and
  it can go over 4 GB); `@aws-sdk/lib-storage`, of the maker of our S3 client, sends the parts.
- **Readable, and still joined up.** Amounts are in naira, volumes in litres and times in Lagos time, all exact text and no floating
  point. The id stays, and the name stands beside it. Text that a spreadsheet would run as a formula gets an apostrophe.
- **Owners only, on the web.** Not managers, not support, not a station's phone. It works when the account is read-only. Asking and
  each download are in the audit log. The email holds only the address of the Settings page; the address of the file itself
  works for 5 minutes.
- **One at a time for each business**, on a queue of its own, so that it holds up no other job.

## Measured

The business of ADR 0028, with a year of work and 900,000 lines sold in the shop: 76 seconds and a file of 250 MB, without photos, on
a shared machine with four processors. The worker's memory stayed near 500 MB.

## What it is not

It is not a backup, and it cannot be read back in. Records that a phone could not upload are in it only if the server has them.
