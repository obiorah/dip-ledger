# Phase 1 walk, 1 Jan 2027

The built web app, API and worker of `main` (after #210) on a local stack with a fresh database: migrated, seeded with
`pnpm db:seed`, `--today` and `--walk`, then shop sales, a till, an expense, a bank account and lodgements added through the
API for 22 December and 1 January. Every page and tab as four roles, and every report, in a browser at 1440 and 390 px.

| Role                       | Width     | Pages opened | Wider than the screen | Page errors | Buttons or fields with no name |
| -------------------------- | --------- | ------------ | --------------------- | ----------- | ------------------------------ |
| Owner                      | 1440, 390 | 78 each      | 0                     | 0           | 0                              |
| Accountant                 | 1440, 390 | 78 each      | 0                     | 0           | 0                              |
| Manager of Ikeja           | 1440, 390 | 78 each      | 0                     | 0           | 0                              |
| Storekeeper of Ikeja       | 1440, 390 | 78 each      | 0                     | 0           | 0                              |
| Owner without a station    | 1440, 390 | 61 each      | 0                     | 0           | 0                              |
| Owner, main pages (NFR-18) | 360       | 15           | 0                     | 0           | 0                              |

A manager is refused the two margin reports, and a storekeeper Home's figures, the sales and margin reports, the tills and
the shift reports, also by their direct address.

## Excel and PDF of each report

| Role                 | Reports it may open | Files made | Opened again and read |
| -------------------- | ------------------- | ---------- | --------------------- |
| Owner                | 19                  | 38         | 38                    |
| Accountant           | 19                  | 38         | 38                    |
| Manager of Ikeja     | 17                  | 34         | 34                    |
| Storekeeper of Ikeja | 9                   | 18         | 18                    |

## One day, the same figures everywhere

Ikeja. The summary email only tells of the day it is sent on, so 22 December has none.

| Figure            | Day    | Home           | Daily sales report | Payment mix    | Cash to lodge report | Bank page   | Summary email  |
| ----------------- | ------ | -------------- | ------------------ | -------------- | -------------------- | ----------- | -------------- |
| Fuel sales        | 22 Dec | ₦323,000.00    | ₦323,000.00        |                |                      |             |                |
| Shop sales        | 22 Dec | ₦14,738.00     | ₦14,738.00         |                |                      |             |                |
| Fuel and shop     | 22 Dec | ₦337,738.00    | ₦337,738.00        | ₦337,738.00    |                      |             |                |
| Approved expenses | 22 Dec | ₦1,500.00      | ₦1,500.00          |                | ₦1,500.00            |             |                |
| Cash to lodge     | 22 Dec | ₦187,274.50    | ₦187,274.50        |                | ₦187,274.50          | ₦187,274.50 |                |
| Fuel sales        | 1 Jan  | ₦14,941,255.00 | ₦14,941,255.00     |                |                      |             | ₦14,941,255.00 |
| Shop sales        | 1 Jan  | ₦14,738.00     | ₦14,738.00         |                |                      |             | ₦14,738.00     |
| Fuel and shop     | 1 Jan  | ₦14,955,993.00 | ₦14,955,993.00     | ₦14,955,993.00 |                      |             | ₦14,955,993.00 |
| Cash difference   | 1 Jan  | −₦18,500.00    | −₦18,500.00        |                |                      |             | −₦18,500.00    |
| Card difference   | 1 Jan  | −₦71,375.00    | −₦71,375.00        |                |                      |             | −₦71,375.00    |
| Approved expenses | 1 Jan  | ₦1,500.00      | ₦1,500.00          |                | ₦1,500.00            |             | ₦1,500.00      |
| Cash to lodge     | 1 Jan  | ₦794,749.50    | ₦794,749.50        |                | ₦794,749.50          | ₦794,749.50 |                |

Home and the email show fuel and shop apart; their sum is given here.

## Found and put right in this PR

- Home, Sales by day: a day with no shift said ₦0.00. It says "Not recorded".
- Bank, Cash to lodge: a day with no lodgement said ₦0.00 lodged. It says "Nothing lodged".
- Any report, for an owner without a station: it said that their role does not include the report. It says "Add a station
  first".

## Found and not changed

- The audit log shows the details of an entry as the computer stores them, `null` included.
- A storekeeper who types the address of the Mart page reads "The tills could not be loaded", and on two tabs "Missing
  permission station.setup", where other pages say it in plain words. The page is not in their menu.

## Not real

- There is no phone in the cloud: shifts, sales and dips were sent to `POST /sync/upload`, as the station app sends them.
- Emails went to a local mailbox.
