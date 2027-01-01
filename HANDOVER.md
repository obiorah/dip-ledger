# Handover: session 1 (1 Jan 2027)

Session 1 worked on P1.7 part A (expense fixes) and P1.7 part B (reports) from the CTO's prompt of 1 Jan 2027.
This file is the report. Nothing here is merged by this branch: it has no PR.

## 1. Merged since the last report (the P1.6 report of 1 Jan)

| PR   | What                                                                                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #169 | P1.6 small fixes: INV-03, INV-04, INV-10, INV-13 (the CTO's answer of 1 Jan, PR 1)                                                                                        |
| #171 | Part A items 1–4 (A1): expenses after the count, owner self-reversal, the spent day (EXP1-01..03)                                                                         |
| #181 | Part A items 6–8 (A3): the station shows "Online" only when the server answers (DEV-06); the camera asks again after "Only this time" (DEV-01); `infra.mjs` waits for DNS |
| #185 | P1.7 PR 1a, the report frame: RPT-07, RPT-12, RPT-14, ADR 0014. Merged 15:39Z, CI green (see 2.1)                                                                         |

## 2. Half done

### 2.1 PR #185: report frame (P1.7 PR 1a): merged

RPT-07, RPT-12, RPT-14, ADR 0014. No migration.

- **What works:**
  - The report registry, with `GET /reports`, `GET /reports/:key` and `GET /reports/:key/export?format=xlsx|pdf`.
  - The first report, the payment mix.
  - Excel through `write-excel-file` 4.1.24 (ADR 0014) and PDF through pdfkit.
  - The web Reports list and the report page, with filters, "Not final" and the Excel/PDF buttons. The menu entry is behind `reports.station.view`.
  - Tests: domain `reports.test.ts` 9 pass; API `test/reports/*` 10 pass plus the frame tests; tenancy routes 226/226; web reports and shell 22 pass.
- **At handover:** merged at 15:39Z, with CI green on 9406b2d. Obiorah was told "Report frame merged".
  - The one CI failure before that was `SHF-15 shows Shift reports…` in `apps/web/test/session.test.ts`. An accountant who may see station reports now also sees `/reports`, so the test's list gained that page (5022e58).
- **Next three steps:** PR 1b (2.3), PR 2 (2.4), and #192 (2.2).

### 2.2 PR #192 (draft): A2, the web "Record an expense" form, branch `feat/exp1-01-web-record`

Part A item 5, EXP1-01: an owner or accountant records a bank transfer or card expense on the web.

- **Written:**
  - contracts `WEB_EXPENSE_SOURCES` and `expenseInput`;
  - `recordFromWeb` in `expenses.service.ts`;
  - `POST /expenses` (204);
  - the web `RecordExpenseForm`;
  - the tests.
- **Not done:**
  - Nothing has run: no typecheck, no tests.
  - The branch starts before P1.8, so it is not updated from `main`.
- **Next three steps:**
  1. Update from `main`, then add `'POST /expenses': 'allowed'` to `apps/api/src/billing/read-only-access.ts`. Without it the read-only test fails. `expenses` is already `'allowed'` in the sync tables.
  2. Run typecheck and lint, the API `test/expenses/*.test.ts`, the tenancy routes test and the web `expenses.test.tsx`.
  3. Take pictures of the Expenses page at 1440 and 390 px. Take the PR out of draft and drop `[UNFINISHED]` from the title.

### 2.3 PR 1b: background export over 10,000 rows (RPT-12): not started

This needs a migration. Take the `migration` lock, and follow the migration rule in section 4.

The design I had in mind:

- A `report_exports` table, holding the tenant, who asked, the report key, the filters, the status, the file key, `created_at` and `expires_at`. It gets RLS with ENABLE and FORCE, and goes into the cross-tenant suite.
- A worker job built like `PurchaseOrderEmailQueue`, `PurchaseOrderMailer` and `PurchaseOrderRunner`.
- The file goes to MinIO through `StorageService`, behind a 7-day presigned link.
- An `/reports/exports/:id` page, and a notification when the file is ready.
- The worker has no request. It must rebuild the asker's permissions as `auth.guard` `loadTenantAccess` does, and check them again when the job runs.
- `POST /reports/:key/exports` is `'allowed'` in `read-only-access.ts` (the CTO: reports and exports are allowed, even as a POST).

### 2.4 PR 2 draft: cash to lodge (RPT-13, RPT-09): code only, not on any branch

This belongs in `packages/domain/src/cash-to-lodge.ts`, with worked-example tests and a reconciliation test over a seeded month:

```ts
// RPT-13, RPT-09 (P1.7, CTO 1 Jan 2027): the cash a station takes to the bank for a trading day.

/** One count's cash: a shift's latest count, or a mart till's close. */
export interface CountedCash {
  /** The cash counted in the drawer, after any expense paid from it. */
  declaredCashKobo: bigint;
  /** A mart till starts with a float that stays at the station. A shift has none. */
  openingFloatKobo?: bigint;
  /** A forecourt till's cash is already inside its shift's count (POS-12): it adds nothing here. */
  insideShift?: boolean;
}

export interface CashToLodge {
  /** The cash declared at the day's shifts and mart tills, without the tills' opening floats. */
  declaredKobo: bigint;
  /** Approved cash expenses of the day, already out of the drawer before it was counted: shown, not taken off. */
  cashExpensesPaidKobo: bigint;
  /** What goes to the bank: the declared cash. The expenses are not taken off a second time. */
  toLodgeKobo: bigint;
}

// TODO(PRD-GAP): RPT-09 reads "declared cash minus cash expenses". The cash is counted after the expenses were paid
// out, so taking them off again would count them twice. Meanwhile (CTO, 1 Jan 2027): three lines, the expenses shown
// and not subtracted.
export function cashToLodge(
  counts: readonly CountedCash[],
  approvedCashExpensesKobo: readonly bigint[],
): CashToLodge {
  let declaredKobo = 0n;
  for (const count of counts) {
    if (count.insideShift) continue;
    declaredKobo += count.declaredCashKobo - (count.openingFloatKobo ?? 0n);
  }
  const cashExpensesPaidKobo = approvedCashExpensesKobo.reduce((all, each) => all + each, 0n);
  return { declaredKobo, cashExpensesPaidKobo, toLodgeKobo: declaredKobo };
}
```

Why the draft is written this way:

- A shift's declared cash is already after petty cash: `expectedCash` subtracts `pettyCashKobo`.
- A till's expected cash adds the opening float: `tillExpectedCashKobo` is cash sales − refunds − petty cash + float.

Check both formulas again before building on the draft.

### Tests that fail now

None that I know of: `main` is green with #185 in it. Nothing on #192 has run.

## 3. Points of my prompts still to do

**CTO P1.7 prompt, 1 Jan 2027**

| Point                                                                                     | State                                                                                                                                                             |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Part A items 1–4                                                                          | Done (#171)                                                                                                                                                       |
| Part A item 5 (A2)                                                                        | Draft #192, see 2.2                                                                                                                                               |
| Part A items 6–8 (A3)                                                                     | Done (#181)                                                                                                                                                       |
| Part A pictures                                                                           | Deferred to the Part A walk, not taken yet                                                                                                                        |
| PR 1: report frame and export                                                             | 1a merged (#185). 1b (background export over 10k rows) is not started                                                                                             |
| PR 2: RPT-13 daily figures                                                                | Not started beyond the draft in 2.4. Cash to lodge in three lines, the formula in domain, a reconciliation test over a seeded month. Send a short report after it |
| PR 3: RPT-03 daily sales                                                                  | Not started. Shows "Not final: 1 shift open, 2 waiting", and "Not recorded" rather than 0                                                                         |
| PR 4: RPT-04 wet stock and RPT-06 attendants                                              | Not started. Reuse the #154 trend; show short and over apart as well as net; managers see their own station only                                                  |
| PR 5: RPT-01/02/14 dashboard on Home (part B)                                             | Not started. See the notes below the table                                                                                                                        |
| PR 6: NOT-04 daily owner summary                                                          | Not started. See the notes below the table                                                                                                                        |
| Finish: full walk                                                                         | Not done. Owner, accountant, manager and storekeeper, at 1440 and 390 px                                                                                          |
| #163 phone pictures                                                                       | Waiting for the phone to be free                                                                                                                                  |
| The dump `C:/Users/USER/Desktop/dip-ledger-dumps/dip_ledger-before-mart-stock-30dec.dump` | Keep it until P1.7 is accepted                                                                                                                                    |

PR 5 notes:

- Keep session 3's setup checklist card and everything Home has now.
- Chart colours: PMS ink, AGO amber, others slate.
- Mark a station that has not synced for 6 h.
- Under 3 s with 20 stations × 1 year.
- **The CTO's second note:** `/overview` answers 403 for a business with no station yet, so Home says today could not be loaded. Show the setup checklist and no error.

PR 6 notes:

- The send time is a per-business Settings value, default 22:00 Lagos, never hard-coded.
- A new time works the same day if it has not passed and today's summary is not yet sent.
- The summary covers "so far today". A time within 3 h after the trading day starts covers the day that just ended. Settings says in words which day it covers. TODO(PRD-GAP).
- Send once per owner per day, also after a restart or with two workers. An owner who turned it off gets none.
- Send an email, a push with no amount, and an inbox entry. Read only PR 2's figures.

**The CTO's second note (1 Jan)**

- Every new write endpoint and every new upload table needs a line in `apps/api/src/billing/read-only-access.ts`. #192 still needs its line.
- A download that holds customers' names or bank lines is audited like any other read (ADM-06). This does not apply yet: the payment mix has no names.
- Tests on a shared database add no plans, nor plan versions above the real ones.

## 4. Decisions and traps not in the code or an ADR

- **ADR numbers:** session 1 owns 0014–0019 (0014 used), session 2 owns 0023–0029, session 3 owns 0030–0039.
- **Migration rule:** keep the `migration` lock between sessions 1 and 2, and update from `main` just before merging. If `main` got a migration, throw mine away and generate it again on top, keeping the hand-written RLS SQL.
- **Shared files:** add lines only, no tidying.
- **Reports:** a report period is at most `REPORT_MAX_DAYS` = 92 days. NFR-25 PDFs carry no logo yet. Which roles may export is exactly the report's view permission. Nothing finer is in the PRD.
- **A1 (#171):** the band for an expense after the count is stricter than before, as merged.
- **`.env`:** the main folder's `.env` lacks the four lines P1.8 added. Obiorah was asked to add them; never edit `.env` yourself:
  ```
  DATABASE_CONSOLE_URL=postgresql://app_console:app_console_local@127.0.0.1:5433/dip_ledger
  DATABASE_KEYS_URL=postgresql://app_keys:app_keys_local@127.0.0.1:5433/dip_ledger
  PROVIDER_KEYS_ENCRYPTION_KEY=<the local value in .env.example>
  APP_ENVIRONMENT=local
  ```
  Until they are in, `db:migrate` runs with them passed in the process env. It has run, so the local DB is at main's 0057.
- **API tests** need `.env` loaded:
  ```
  node -e "process.loadEnvFile(process.argv[1]); …spawnSync('pnpm',['exec','vitest','run',…])" "<main folder>/.env"
  ```
- **Windows traps:**
  - Python writes CRLF unless you pass `newline=''`; otherwise run prettier afterwards. Run prettier from the main folder with `--config ./prettier.config.mjs`.
  - Git Bash mangles `git show origin/main:path`; use `MSYS_NO_PATHCONV=1`.
- **Station tests:**
  - RNTL `renderHook` is async and must be awaited.
  - AppState is already mocked by the RN jest setup: take the listener from `jest.mocked(AppState.addEventListener).mock.lastCall`.
- **Slow PC:**
  - The station typecheck took 17 min, and git commit, merge and worktree checkout can each take over 2 min.
  - Keep one heavy job at a time, under the `heavy` lock.
- **Excel styles:** `write-excel-file` writes built-in number formats 4 (`#,##0.00`) and 10 (`0.00%`), so tests check those IDs. Litres use the custom `#,##0.0##`.

**Answers I still wait for:** none beyond the TODO(PRD-GAP) on RPT-09 in 2.4 (its meanwhile is the CTO's).

## 5. What only this PC or the phone can check

- **Phone:**
  - The #163 pictures.
  - The A3 camera prompt after "Only this time", and "Online" versus "Offline" with the server off, on the real device.
  - Use the phone only when Obiorah says it is free, and never enter its PIN.
- **The demo stack** runs from the main folder on fbf9ec4: api PID 9184, worker 292, web 9048 and metro 1480. It was left running. Don't switch branches in the main folder.
- **Local data:**
  - The local Postgres (port 5433), migrated to main's 0057.
  - The dump in `C:/Users/USER/Desktop/dip-ledger-dumps/`.
  - `.env` in the main folder.
- **Worktrees:**
  - `dip-ledger-fix`: #185's branch, merged and all pushed.
  - `dip-ledger-handover` (this branch).
  - `dip-ledger-mart` is session 2's.
