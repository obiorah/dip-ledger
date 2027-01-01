# 0028: A year of a real customer

- Status: proposed, P1.7 (NFR-02, NFR-03, PRD 7.1)
- Date: 1 January 2027
- Builds on: figures worked out when read (ADR 0012, 0024), stock positions (migration 0060)

## Context

The pilots have four or more stations with five or more pumps. Nothing had been measured on a year of such a business.
`pnpm db:seed-year` makes one: 20 stations, each with 3 tanks, 5 pumps, 3 shifts of 200 sales in all and 2 tills of 40
sales a day, dips, deliveries, expenses, 3,000 shop items and a year of bank lines; beside it 199 small businesses. It
is never part of the normal seed and runs on a local server only.

## Results

Measured through the API with `apps/api/test-speed/year`: API, database and the 20 people on one cloud machine of 4
cores and 16 GB. A page is every call the office makes for it. "20 people" open pages for a minute, 1 to 3 seconds
apart: 4 owners, 3 accountants, 13 managers.

| What, 95th percentile with 20 people | Before         | After        | Target   |
| ------------------------------------ | -------------- | ------------ | -------- |
| Home                                 | 12,022 ms      | 774 ms       | 3,000 ms |
| Shop: tills                          | 7,954 ms       | 182 ms       | 500 ms   |
| Stock: near expiry                   | 3,016 ms       | 103 ms       | 500 ms   |
| Bank                                 | 2,876 ms       | 440 ms       | 500 ms   |
| Bank: transfers                      | 2,749 ms       | 374 ms       | 500 ms   |
| Shifts                               | 2,733 ms       | 210 ms       | 500 ms   |
| Needs attention                      | 2,411 ms       | 84 ms        | 500 ms   |
| Tanks                                | 2,394 ms       | 88 ms        | 500 ms   |
| Every other page                     | up to 2,190 ms | up to 208 ms | 500 ms   |

Most pages were slow only because Home held every database connection. Three calls of Home itself (`/overview`,
`/overview/trend`, `/wet-stock/today`) are above 500 ms when all 20 people open it in the same two seconds.

| What                                                                      | Before       | After                       | Target                      |
| ------------------------------------------------------------------------- | ------------ | --------------------------- | --------------------------- |
| Slowest report of 31 days, 20 stations (gross margin, station profit)     | 5.0 s        | 3.3 s                       | 15 s                        |
| Slow movers, 8,620 rows: on the page, Excel, PDF                          | not measured | 1.0 s, 1.2 s, 2.0 s         | 15 s                        |
| Shop stock, 60,000 rows (its file is made by the worker)                  | not measured | 0.5 s                       | 15 s                        |
| 20 phones back together, 72 hours each, 11,400 records, nobody on the web | 87 s         | 28 s                        | none set                    |
| The slowest batch of 100 in that                                          | 18.1 s       | 5.8 s                       | 20 s, when the app gives up |
| The same with 20 people on the web: the last phone done                   | not measured | 40 s                        | none set                    |
| The slowest page meanwhile, 95th percentile                               | not measured | Home 583 ms, Bank 474 ms    | 3,000 and 500 ms            |
| The daily summary of 200 businesses at the same minute                    | not changed  | 3.6 s raised, 3.9 s emailed | 60 s                        |

The first run of the summaries, on a database where every dip warning of the year was still to be raised, took 39.5 s.
"Emailed" is handed to the mail sender; the mail server itself was not measured.

**The database after the year: 5.7 GB.** Uploads' journal 2,437 MB, fuel sales 683, shop sale lines 533, stock positions
455, stock ledger 403, shop sales 383, their payments 165, goods receipt lines 122, audit log 72, calibration rows 70,
bank matches 51, bank lines 44, tank ledger 38; every other table below 35 MB. One such business adds about 15 MB a day.

**Migrations on it:** 0060 991 ms, 0061 29, 0062 13, 0063 31, 0064 12, 0065 11, 0066 (the indexes below) 660 ms. After
0060 run `pnpm stock:rebuild` (44 s here): otherwise the first person to open the gross margin waits for it, 41 s.

## Decision

1. **Five indexes**, each for a question asked of a year and answered by reading the whole table:

   | Index                                                                  | For                                                                                    | Plan before                | Plan after               |
   | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------- | ------------------------ |
   | `audit_log (tenant_id, action, server_at)`                             | the till limits at the time of a sale: every shop sale uploaded                        | parallel seq scan, 16.7 ms | index scan, 0.08 ms      |
   | `audit_log (tenant_id, device_id, user_id)`                            | whether a person has used the device: every record uploaded for somebody not signed in | parallel seq scan, 11.5 ms | index scan, 0.02 ms      |
   | `sync_uploads (tenant_id, received_at)` where held, refused or flagged | Needs attention, and its number in the menu                                            | parallel seq scan, 198 ms  | index only scan, 0.02 ms |
   | `shift_closing_segments (tenant_id, shift_id)`                         | the litres of a day's shifts                                                           | seq scan, 10.6 ms          | index scan, 0.3 ms       |
   | `shift_nozzles (tenant_id, shift_id)`                                  | the nozzles of a day's shifts                                                          | seq scan, 8.5 ms           | index scan, 0.3 ms       |

   The unique keys of the last two name the station before the shift, so they do not help a query by shift alone.

2. **Ids first, then the rows by them.** Across a join Postgres guesses that a few days of shifts are many and reads every
   sale; `anyId` passes the ids as one array.
3. **One question for all stations.** Home asked for the tanks of each station, twice: 40 calls. `GET /wet-stock/today`
   gives them all; `reconcileStations` reads any number of stations in the same few queries. The running totals of the
   Bank page are likewise one query.
4. **Only what is shown is sent.** The transfers were 25 MB for two weeks: each list now has its first 500, each line 20
   choices, and the page says how many there are. Goods received lists 50, and 300 on "Show older". The shop's sales by
   category are worked out for the daily sales report only.
5. **Three uploaded changes at a time in each API process** (`Turns`). The others wait without a database connection, so
   the web keeps seven of its ten. Without it the pages took up to 1,029 ms during the upload; it makes the upload itself
   about a tenth longer, a fifth with people on the web.

## Consequences

- The journal of uploads is 43% of the database and keeps the content of every record a second time. TODO(PRD-GAP): how
  long is it kept? Meanwhile: all of it.
- About 40 phones returning at the same second would wait longer than the 20 s the app allows a batch. The app then
  halves its batch and sends again, and the server repeats nothing. Measure again when there are that many.
- A test for speed is not part of CI, as its machines differ too much: repeat this before a pilot, on the server itself.
