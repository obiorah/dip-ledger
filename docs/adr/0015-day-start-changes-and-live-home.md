# 0015: A new day start keeps the old days, and an open Home follows the records

- Status: accepted, P1.7 (PLT-14, PLT-07, PERF-5, BR-NUM-04), CTO prompt of 2 January 2027
- Date: 2 January 2027

## 1. The day start

### Context

`tenants.trading_day_start` held one time. Records keep their own trading day, but stock levels, margins, statements and
the NMDPRA records work out when a past day began and ended. With one time, changing it moved the past.

### Decision

- `tenants.trading_day_starts` holds every start with the trading day it counts from, oldest first; it is empty until the
  first change. `packages/domain` takes either form (`DayStart`), so one function still says which day an instant is in.
- A new start counts from the next trading day. The day that runs now keeps its start and lasts until the next one begins:
  from 06:00 to 08:00 makes one day of 26 hours, from 06:00 to 04:00 one of 22.
- A change that has not begun can be replaced, or taken back by choosing today's start again.
- The server reads `tradingDays` of `packages/db` and never `trading_day_start`.
- `trading_day_start` is what the station phones are given. The worker writes the new time at the earlier of the two
  starts on the first day of the change; from that moment a phone names the same day as the server. The job runs after
  every sync too, so a lost one is made up for.

### Consequences

- A phone that is offline when the change begins names the days by the old start until it syncs. Only records between the
  two times of day are concerned.
- No migration of data: a business that never changed its start has an empty list.

## 2. An open Home

### Context

Home loaded again every five minutes. PERF-5 asks for a new record within 60 seconds, and ADR 0028 measured that 20
people who open Home in the same two seconds wait longer than they should.

### Decision

- After any request of a business that is not a GET (the phone's uploads and the back office alike) the API tells the open
  pages of that business, over the WebSocket of NOT-01, that something changed: one word, no content, at most once in two
  seconds.
- Home loads its figures at most once every 30 seconds, after a wait of its own of up to 10 seconds, so that dashboards
  told together do not ask together. A record shows within about 45 seconds.
- A hidden tab loads nothing; it loads when the person comes back. Without the connection Home asks by itself every 45
  seconds.

### Consequences

- What a background job alone writes does not tell the pages. Home still loads every five minutes.

### Measured

`node apps/api/test-speed/year/load.mjs open 75`, on the year and the kind of machine of ADR 0028: the same 20 people at
work, and beside them 20 open dashboards while something is recorded every two seconds.

| 95th percentile                  | 20 people | with 20 open dashboards | Limit    |
| -------------------------------- | --------- | ----------------------- | -------- |
| Home                             | 661 ms    | 516 ms                  | 3,000 ms |
| Bank                             | 456 ms    | 490 ms                  | 500 ms   |
| Bank: transfers                  | 396 ms    | 376 ms                  | 500 ms   |
| Every other page                 | 297 ms    | 260 ms                  | 500 ms   |
| An open dashboard, loaded again  |           | 310 ms                  | 3,000 ms |
| The oldest record waited to show |           | 39 s                    | 60 s     |

The two runs differ by chance as much as by the dashboards. Bank is near its limit in both.
