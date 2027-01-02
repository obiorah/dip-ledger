# ADR 0050: deleting a business 12 months after it closes

Date: 2 Jan 2027. Status: **proposed, not built**. It waits for the product owner and a lawyer. Serves NFR-08 and BR-SUB-03.
No account can reach the day before 2028.

## The problem

NFR-08 asks for deletion 12 months after an account is closed. Our ledgers refuse every deletion (ADR 0034), and two
kinds of law may ask that records are kept for longer than that.

## What the law says: not checked

None of the sources could be opened from where this was written, so no section and no number of years is given here. A
lawyer answers these before anything is built:

1. **Tax** (Nigeria Tax Administration Act 2025, "Books of account"): for how many years does a station business keep its
   records, and does that duty fall on Dip Ledger too, or only on the business?
2. **Petroleum** (the Midstream and Downstream Petroleum Operations Regulations now in force): which records does a retail
   outlet keep, and for how long?
3. **Data protection** (Nigeria Data Protection Act 2023): may we delete after 12 months when the business has had its
   export and a warning, and what may we keep for our own books?

Our reading, to be confirmed: the duty to keep a station's books is the station's. It meets it with the export (ADR 0029).
Dip Ledger has to keep only its own books: what it billed and was paid.

## Proposal

### What goes, and what stays

| What                                                                                      | Proposal                                                                                                |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Shifts, dips, sales, stock, cash, bank lines, reports, the business's audit log and files | Deleted                                                                                                 |
| Staff, their contact numbers and PINs; customers of the business                          | Deleted                                                                                                 |
| A person's login                                                                          | Deleted when they belong to no other business                                                           |
| Dip Ledger's invoices, payments and VAT                                                   | Kept as long as the tax rules ask of Dip Ledger, with the name and address of the business and no staff |
| The console's log                                                                         | Kept; it names the business and the admin. Other personal data in it is to be listed first              |
| Which texts were accepted (NFR-08)                                                        | Kept as long as the invoices, as proof of the contract                                                  |
| Backups                                                                                   | Nothing is cut out of one. The data is gone when the last backup with it ends                           |

### When

- The 12 months count from the day the account closes, by its owner or for non-payment. A business that comes back before
  then stops the clock.
- The owners are told by email 60, 30 and 7 days before, each time with the way to the export. If no export was ever made,
  the worker makes one 30 days before, and the mail says so.
- A business can be **held** in the console, with a reason, for a dispute or a request of an authority. A held business is
  never deleted.

### As safe as ADR 0034

The eraser of sample data is not widened: its promise, that it can never touch a real business, stays true.

1. **A table of its own**, `tenant_closures (tenant_id, closed_at, erase_after, held_at, …)`. The database works out
   `erase_after` itself, at least 12 months after `closed_at`, and refuses a closing date in the past.
2. **A role of its own**, `app_tenant_eraser`, used only by this job, without BYPASSRLS. Its policy on each table shows it
   only businesses whose day has come, that are not held and have no running subscription.
3. **One more exception in `app_private.refuse_change()`**, for that role, only for `DELETE`, and only for such a business.
   For every other row and role the function answers as today.
4. **Two people.** One platform admin asks for it and another confirms it, each with their second factor. Nothing is
   deleted by the clock alone.
5. **All or nothing**, as with samples: children first, in one transaction, the tables read from the database, a count at the
   end, and everything rolled back when a row is left. The files go after it.
6. **Proof.** The console's log keeps the id of the business, who asked, who confirmed, and the number of rows by table.

### Before it is built

- The three answers above, and the product owner's yes to the table of what stays.
- A change of the PRD for "closing an account", which has no requirement of its own today.
- A rehearsal on a copy of the year of ADR 0028, with its time. That business has about 900,000 lines sold; if one
  transaction is too long, the work is split by table with the business locked.
