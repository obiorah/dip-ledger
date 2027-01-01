# Handover: session 2 (the mart: till, stock ledger, catalogue, orders, counts, suppliers)

Written on 1 Jan 2027, about 15:40Z, when the work moved to a cloud session. The working folder was the `dip-ledger-mart`
worktree on Obiorah's PC.

## 1. Merged since the last full report (P1.6 mart stock, 1 Jan 2027)

- **#169** `[P1.6] INV-03 INV-04 INV-10 INV-13 small fixes`, merged on 1 Jan at 08:07Z. This was PR 1 of the three asked for in the
  CTO's answer of 1 Jan 2027:
  - "Received lately" reads live when online, and from the device offline;
  - the second expiry card's "left to receive";
  - one helper for plural units;
  - the transfer difference notice goes only to holders of both `stock.transfer` and `stock.adjustment.approve`;
  - an arrival far from what was sent is asked about once;
  - "On the way from here" in the valuation and its CSV;
  - the goods-receipts test expects 404, not 403, for another station (the codebase convention).

  Its valuation and transfer pictures moved to PR 2 (#191), which changes the same page.

Nothing else of mine is merged since that report.

## 2. Half done: PR 2, draft #191, branch `feat/inv-10-take-back`

This is INV-10: take back a transfer sent by mistake, web only.

**What works.** The code, the tests and the pictures are done:
- `POST /mart/transfers/:id/take-back` requires `stock.transfer` at the sending station, the `mart.pos` entitlement and a reason.
- It posts `transfer_back` entries (positive) at the cost the goods left with, through the same posting path, and writes the audit
  in the same transaction. The status becomes `taken_back`.
- The transfer row is locked with `FOR UPDATE`, so a take back and an arrival at the same moment cannot both win. A race test covers
  this.
- A phone arrival that uploads after a take back is rejected with `TRANSFER_TAKEN_BACK` and kept in Needs attention.
- Batches are given back on a take back.
- The web panel shows the take-back form, and, once taken back, who took it back, when and why.
- The new table `stock_transfer_take_backs` has RLS forced, append-only triggers, and entries in the cross-tenant fixtures and routes.
- The route is `allowed` in `apps/api/src/billing/read-only-access.ts`.
- The 8 pictures are in `docs/screenshots/p1.6-transfer-take-back/`.

**What is not verified.**
- The last merge from main (89a395b, which brought P1.8) had no typecheck, lint or tests locally. The run stopped when the session
  ended.
- Before that merge, everything was green locally: typecheck and lint 10/10, the API tests (5 files, 309 passed) and the web tests
  (52 passed).
- After it, only `pnpm db:migrate` and `pnpm db:check-rls` ran, and both passed.
- **No test is known to fail.**

**Next three steps**
1. Update the branch from `main`. It was 34 commits behind, at #188, with no new migration then. If main now has a migration
   numbered 0058 or higher, renumber mine as described in section 4.
2. Push, and wait for CI to go green. If `test/billing/read-only.test.ts` fails, a route or upload table is missing from
   `read-only-access.ts`.
3. Mark the PR ready. Remove `[UNFINISHED] ` from the title, and the "Unfinished" note from the top of the body. Then merge with
   `--match-head-commit`.

## 3. Points of the prompts still to do

From the CTO's answer of 1 Jan 2027 on P1.6 (accepted subject to three PRs):

- **PR 2**: section 2. Only CI and the merge are left.
- **PR 3: speed, with a running position (ADR 0023).** Not started. ADR number 0023 is still free; session 2's range is 0021–0029.
  The CTO asked for the following:
  - The ledger stays the only truth. The position (on hand, average cost, and as of which entry) is derived, and one command rebuilds
    it from the ledger.
  - The position is updated in the same transaction as the posting. Two postings of the same item at the same time must not lose one.
  - A late entry, a late cost or a reversal recalculates that item from that entry's time. It also recalculates any station that
    later received a transfer of that item.
  - Past days: keep a position per item at the end of each trading day, or an equal idea. A late entry corrects the days after it.
  - The maths lives in `packages/domain`.
  - New tables need `tenant_id`, forced RLS, cross-tenant tests and the RLS check, plus a line in `read-only-access.ts` if they are
    uploaded or written by a new endpoint. The migration's `when` must be later than main's last.
  - **Proof:** a long random-mix test, with a fixed and printed seed. It mixes sales, receipts, counts, write-offs, transfers, take
    backs and late entries, over several items and two stations. It is compared with a full replay, to the unit and to the millikobo.
  - **Speed targets:**
    - a sale upload with 5 lines: under 150 ms;
    - under 500 ms with 3,000 items and 100,000 rows: the stock page, the valuation (now and a past day), count start, 500 entries,
      and the item detail;
    - say how long a full count submit takes.
  - **Measure "before" first.** If a target can't be reached, give the query plan and the figure, and do not go round the rules.
  - Split the PR if it grows past about a day: on hand and average first, past days second.
  - The current replay is in `apps/api/src/mart/stock-levels.service.ts` (`ledgerEvents`) and in `packages/domain/src/mart-stock.ts`.
    A `transfer_in` or `transfer_back` with a transferId is costed at `transferCosts`. A reversal counts at its original's time.
- **Close Kemi's open till in the demo data.** Not done. It must go through the normal screens or API, never by editing the database:
  - It is a device `till_closings` sync upload (permission `till.close`, `apps/api/src/mart/till-close.service.ts`), with a device
    credential and the staff PIN of Kemi Adebayo (staff 0007, in `packages/db/scripts/seed-demo.ts`).
  - The demo database is session 1's (`dip_ledger`, API on port 4000).
  - It can only be done on the PC. If it can't be done safely, report it as a question.
- **One task report after the three PRs**, with the speed table before and after. Then stop and wait for P1.7. **Do not start P1.7.**
  The report must:
  - correct an earlier claim that batches are not carried: `stock-alerts.service.ts` carries the sender's batches one step, and now
    also back on a take back;
  - report the three Needs attention lines in session 1's `apps/web/components/attention.tsx` (the title "Arrived after it was taken
    back" for `TRANSFER_TAKEN_BACK`);
  - say that PR 1's pictures moved to PR 2;
  - say that the goods-receipts test expects 404, not 403, for another station;
  - list the new `.env` keys (below).
  - Timings so far:
    - PR 1 merged at 08:07Z;
    - PR 2 started about 08:08Z; migration made about 08:10Z; waited for `heavy` until 08:39Z; checks 08:39 to about 09:00Z; API
      tests about 6 min; pictures about 09:20 to 11:21Z;
    - waited for `heavy` again from about 11:10 to 11:56Z;
    - the session ended during the checks, about 13:00Z.
- The CTO's note on P1.8 (1 Jan) says to copy `DATABASE_CONSOLE_URL`, `DATABASE_KEYS_URL`, `PROVIDER_KEYS_ENCRYPTION_KEY` and
  `APP_ENVIRONMENT=local` from `.env.example` to `.env`. **They are not in session 2's `.env`.** The standing rule is that Claude never
  edits `.env`, so Obiorah adds them, with the database `dip_ledger_mart`. The API tests set their own, so they are not needed to run
  the tests.

## 4. Decisions and traps not in the code or an ADR

- **Migration numbers move under you.** PR 2's migration was made as 0047, while I held the migration lock. It had to be renumbered
  twice (to 0052, then 0058), because other work merged migrations meanwhile. The way to renumber:
  1. take main's `meta/_journal.json` and snapshots;
  2. move the hand-written SQL aside;
  3. run `pnpm exec drizzle-kit generate --name x` in `packages/db`;
  4. check that the generated SQL is the first part of mine;
  5. delete the generated SQL, put mine in with the new number, and fix the journal's `tag`.
- **The web inlines `API_URL` at build time.** For pictures against another API port, build with
  `cd apps/web && API_URL=http://localhost:4100 pnpm exec next build`, not through turbo: the turbo cache holds a build for port 4000.
- **The bug the pictures found.** A user who may act at both stations (the owner) saw only the arrival form. The take-back form is
  now outside the `mayReceive` branch, and a web test covers it.
- **Taking back a transfer is allowed while read-only:** it closes what is open and records where the goods are, like an arrival.
  This is my reading of BR-SUB-03; the CTO has not said so.
- **Error conventions:**
  - a station outside the caller's scope gives 404;
  - a missing permission gives 403;
  - a refusal gives 409 with a code;
  - a zod error gives 400;
  - `TransferRefusal` from a device is a rejected upload kept in Needs attention.
- **The sync rules send only transfers with `status = 'sent'`,** so a taken-back transfer leaves the phones by itself. The sync rules
  belong to session 1.
- **Gap defaults the CTO accepted on 1 Jan 2027:**
  - the manager cannot record an arrival at Lekki;
  - approving happens in the back office only;
  - the dev client crash happens in dev only.
- **PRD gaps open in PR 2:** `TODO(PRD-GAP)`: the PRD names no way to cancel a transfer; the take back follows the CTO's answer.
- **No answer awaited** beyond the P1.6 acceptance after the three PRs.

## 5. What only the PC or the phone can check

- Kemi's till closing on session 1's demo stack.
- The speed measurements "before" and "after" for PR 3. The CTO's targets are for this PC; a cloud machine gives other figures, so say
  where they were measured.
- Pictures from the built app against a running stack (the scratch database `dip_ledger_mart_pics`).
  - Trap: that database holds the old 0047 take-back migration, so it cannot take main's migrations any more. Make it afresh if
    needed.
- No phone check is open for session 2; session 1 keeps the phone.

## 6. Left on the PC

- The branch `feat/exp1-01-web-record` (commit fcdd51b, EXP1-01) is not pushed. It is session 1's area (Expenses), so it is not
  touched here.
- The git-ignored `.demo/*.mjs` picture scripts live in the worktree only (`transfer-pictures.mjs` and others). They are helpers,
  not product code.
- The databases `dip_ledger_mart` and `dip_ledger_mart_pics`, and `.env`, are kept as they are.
