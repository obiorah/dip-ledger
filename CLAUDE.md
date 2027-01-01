# Dip Ledger: CLAUDE.md

Dip Ledger is a multi-tenant SaaS for Nigerian petrol station businesses: an offline-first Android
station app, a Next.js web back office, and a NestJS API on self-hosted Postgres.

## Sources of truth (read before every task)

| File | Use it for |
| --- | --- |
| `docs/PRD.md` | What to build. Every requirement has an ID (`SHF-09`, `BR-SHF-06`, `SHF-S3`). It wins over anything else. |
| `docs/SPRINT-PLAN.md` | When to build it. Sprint IDs P1.1 to P3.12, with the ACs in scope for each sprint. |
| `docs/ARCHITECTURE.md` | How to build it: money, tenancy, data model, offline sync, entitlements, AI rules, coding conventions. Read the section for the area you touch. |
| This file | Locked decisions, hard rules, environments and the working loop. |

- Search the PRD by ID (`grep -n "SHF-09" docs/PRD.md`) rather than reading all of it each time.
- **Do not invent business rules.** If the PRD is silent or ambiguous, do the safe minimum, mark the spot
  `// TODO(PRD-GAP): <question>`, and list the question in your task report.
- Requirement text changes only by a PR that edits `docs/PRD.md`, agreed by the product owner.

## Who does what

- **Obiorah** (product owner): pastes prompts into Claude Code, accepts features at the Friday demo. Gave standing
  consent on 19 Dec 2026 for Claude Code to merge its own PRs under the rules in "How you work on a task".
- **Claude (CTO, in the claude.ai project):** writes the prompts and specs, reviews PRs and your task reports.
- **Claude Code (you):** writes code and tests, opens and merges PRs, and ends every task with a task report (below).

## Locked decisions (do not substitute)

| Layer | Choice |
| --- | --- |
| Monorepo | pnpm workspaces + Turborepo, TypeScript `strict: true` everywhere |
| Station app | React Native + Expo, Android only (min Android 8.0) |
| Offline sync | PowerSync Open Edition (self-hosted), SQLite on device |
| Web | Next.js App Router: `apps/web` (back office + customer portal), `apps/admin` (platform console) |
| API | NestJS modular monolith, one module per PRD module code; `apps/worker` runs BullMQ jobs from the same code |
| Database | PostgreSQL 16+, `tenant_id` on every tenant row, row-level security |
| ORM / migrations | **Drizzle ORM + drizzle-kit (locked 14 Dec 2026).** SQL migrations checked in; RLS policies written in SQL migrations |
| Auth | Better Auth with the organization plugin (organization = tenant); custom staff-PIN flow for shared devices |
| Jobs / cache | BullMQ on Redis |
| Files | SeaweedFS (S3 API; ADR 0035) |
| Email | ZeptoMail (Mailpit locally) |
| Push | Expo push (FCM) for the app, Web Push (VAPID) for web, WebSocket while open |
| Payments | Paystack. Platform account for Dip Ledger subscriptions only; the tenant's own keys (encrypted) for its customer payments |
| Hosting | Dokploy on a VPS, Docker for every service, staging + production |
| Backups | pgBackRest to Backblaze B2 |
| Monitoring | GlitchTip (Sentry SDKs), Uptime Kuma, PostHog Cloud free tier |
| AI (Phase 2+) | Claude API via `@anthropic-ai/sdk`, server-side only |
| CI | GitHub Actions on `obiorah/dip-ledger` |

Never add: SMS or WhatsApp providers, POS terminal SDKs, Firebase beyond FCM token delivery, or any paid
service without the product owner's approval.

## Repository layout

```
apps/      station (Expo) · web (Next.js) · admin (Next.js) · api (NestJS) · worker (BullMQ)
packages/  domain (pure business rules, no I/O) · contracts (Zod schemas) · db (Drizzle schema,
           migrations, RLS, seeds) · error-reports (GlitchTip) · ui (optional) · config (eslint/tsconfig/prettier)
infra/     docker-compose.yml (local), Dokploy compose files, PowerSync config + sync rules, pgBackRest
docs/      PRD.md · SPRINT-PLAN.md · ARCHITECTURE.md · adr/ (one file per changed decision)
```

The landing page at dipledger.com is not in any sprint yet. Don't build it unless a prompt asks for it.

## Environments and domains

The only domain is **dipledger.com**.

| Host | Serves |
| --- | --- |
| `dipledger.com` | Landing page |
| `app.dipledger.com` | `apps/web`: tenant back office and customer portal |
| `api.dipledger.com` | `apps/api`: REST, `POST /sync/upload`, Paystack webhooks, WebSocket gateway |
| `sync.dipledger.com` | PowerSync service |
| `admin.dipledger.com` | `apps/admin`: platform console (ADM-01) |
| `files.dipledger.com` | SeaweedFS (presigned URLs only) |
| `status.dipledger.com` | Uptime Kuma public status page |

Staging uses the same names with a `staging-` prefix (`staging-app.dipledger.com`, `staging-api.dipledger.com`, …).
Never hard-code a host: every URL comes from environment variables (`APP_URL`, `API_URL`, `SYNC_URL`, …).

**Current state (14 Dec 2026): the VPS is not set up.** Until it is:

- Everything runs locally from `infra/docker-compose.yml`: Postgres, Redis, SeaweedFS, PowerSync, Mailpit.
  Apps run with `pnpm dev` against it. A fresh clone must come up with
  `pnpm install && pnpm infra:up && pnpm db:migrate && pnpm db:seed && pnpm dev`, documented in `README.md`.
- "Deployed to staging" in the sprint plan means "runs on the local stack and CI is green". Friday demos run locally.
- Write the Dokploy compose files and env templates (`.env.example`, no secrets) so staging can be stood up
  in one step once the VPS exists. Do not try to deploy anywhere.
- The Android app is tested on an emulator, or on a USB phone pointed at the machine's LAN IP.

## Hard rules (detail in docs/ARCHITECTURE.md)

1. **Money and quantities (BR-NUM):** money is `bigint` kobo (`_kobo`), volume is `bigint` ml (`_ml`), other
   units `bigint` thousandths (`_milli`). No floating point in any stored value or business calculation.
   Time is `timestamptz` UTC (`_at`), shown in Africa/Lagos; every record has a `trading_day`.
2. **Tenancy:** every tenant table has `tenant_id`, `ENABLE` + `FORCE ROW LEVEL SECURITY` and a tenant policy.
   The API connects as `app_user` (no BYPASSRLS) and queries only inside `withTenant(tx => …)` from `packages/db`.
   Every new table and endpoint is added to the cross-tenant test suite.
3. **Permissions and entitlements are checked on the server** for every endpoint and every sync upload
   (`@RequirePermission`, `@RequireEntitlement`). Hiding UI is never the only control.
4. **Ledgers are append-only.** Financial, stock and audit records are never updated or hard-deleted after
   posting; corrections are reversing entries. Audit entries are written in the same transaction.
5. **Offline first:** station-app writes go to local SQLite and return immediately. Uploads go through
   `POST /sync/upload` and the same domain services as the web. Never drop a rejected upload silently.
6. **One formula, one place:** business maths lives in `packages/domain` and is imported by app, web and API.
7. **Customer money never touches the platform Paystack account.** No subaccounts, no split payments.
8. **AI is advisory, server-side and online only.** It writes `ai_suggestions`, never business records.
9. **Secrets** live in environment settings only, except the Paystack and ZeptoMail settings that a platform admin sets in
   the console, stored encrypted and read through one service (ADR 0032). Never commit `.env` files, keys or real customer data.

## Testing

- Every AC gets at least one automated test whose name starts with its ID:
  `it('SHF-09 rejects a closing meter below opening without a meter reset')`.
- `packages/domain`: unit tests with worked examples. API: integration tests against real Postgres with RLS on
  (Testcontainers or the CI service container). Station app: component tests; offline E2E before releases.
- CI on every PR: typecheck, lint, unit, integration, cross-tenant suite, RLS check (`packages/db/scripts/check-rls.ts`).
- Never skip, disable or weaken a test to make CI pass. If a test is wrong, say so in the report.

## How you work on a task

1. Read the prompt, then the PRD sections for every ID it names, then the sprint entry. Build only the ACs in
   the prompt or the current sprint; anything else goes in the report as a suggestion.
2. Branch from an up-to-date `main`: `feat/<module>-<ids>-<slug>`, e.g. `feat/shf-09-13-shift-close`
   (`fix/…`, `chore/…`, `docs/…` likewise). Never commit to `main` directly.
3. Small commits that cite IDs: `SHF-09: reject closing meter below opening`.
4. Before pushing, run `pnpm format:check`, typecheck and lint, and only the tests the change affects (if
   `packages/domain`, `contracts` or `db` changes, also the API and web tests that use it). The full suite runs in CI.
5. Open a PR to `obiorah/dip-ledger` with `gh pr create`. Title: `[P1.3] SHF-09..13 shift close`. Body: ACs
   covered, how to test locally, migrations (reversible or marked one-way), screenshots for UI: only of the pages
   the PR changes, at 1440 and 390 px. A full walk (every role, every width) happens once, at the end of a group of PRs.
   - Take pictures from the built app, never from the development server, and give every picture step a time
     limit (2 minutes a page). If it is stuck, stop it and start it again.
   - Split a long walk by role, and save the result after each one, so that a session that ends loses one role
     and not the whole walk.
   - Commit small proof only: the pictures of the pages a PR changes, and for a full walk only its result file.
     Proof stays in the history for good; leave the pictures already there, and do not rewrite history.
6. Merge your own PR once CI is green on its final commit (Obiorah's standing consent, 19 Dec 2026). Update it
   from `main` first, and wait for CI again after every push. Never merge a red PR, never force-push `main`, never
   skip checks. List every merged PR in the task report.
   Exception: a PR that edits `docs/PRD.md` is merged only after Obiorah or the CTO says so for that PR.
7. If a locked decision or an architecture rule changes, add `docs/adr/NNNN-<slug>.md` in the same PR.
8. Work through an approved group of PRs without stopping; keep questions for the end, each with its safe default
   and `TODO(PRD-GAP)`. Stop early only if a checklist item cannot stay; the work needs a change to the PRD, a
   permission, a business rule or a locked decision; a step cannot be undone or real data could be lost; or the
   same check still fails after three real attempts.
9. One heavy job at a time on the product owner's PC: never run tests, a demo build and screenshots at once.
10. Finish with the task report below, in exactly this shape, as your final message.

### Task report (Obiorah pastes this back to the CTO)

```
## Task report: <short title>
Sprint: <P1.x>   Branch: <name>   PR: <url, or "not opened: reason">

### Done
- <one line per change, with the req IDs it serves>

### Requirement IDs
- Covered and tested: <IDs>
- Partly done: <ID: what is missing>
- Deferred: <IDs and why>

### Tests
- Commands run: <e.g. pnpm turbo test --filter api>
- Result: <passed / failed counts>; failures: <test name: reason>
- CI: <green / red / not run: reason>

### Time
- <per PR: coding, local tests, screenshots, waiting for CI, waiting for an answer; real clock times, or "not measured">

### PRD gaps
- <ID or area>: <question>. Meanwhile: <safe default, or TODO(PRD-GAP) location>

### Questions and blockers
- <question for the product owner or CTO, or "none">

### Next
- <what the next task should be>
```

## Things never to do

- Bypass or disable RLS, or query outside `withTenant`.
- Use floating point for money or volume.
- Hard-delete financial, stock or audit records.
- Add a paid service, SMS, WhatsApp or a POS terminal SDK.
- Collect a tenant's customer payments with platform Paystack keys, or use subaccounts or splits.
- Let AI create, change, post or approve a record, or call Claude from a device or browser.
- Change a locked decision or a business rule without a PRD or ADR change agreed by the product owner.
- Skip, disable or weaken a test; push to `main` directly; force-push `main`; merge a PR that
  is not green on its final commit; deploy anywhere while there is no VPS.
