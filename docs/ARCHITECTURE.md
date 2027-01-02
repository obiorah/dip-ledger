# Dip Ledger architecture and conventions

Detail behind the hard rules in `CLAUDE.md`. Read the section for the area you are changing.
Requirement IDs refer to `docs/PRD.md`. If this file and the PRD disagree, the PRD wins: flag it in your task report.

## Money, quantities and time (BR-NUM)

- Money: `bigint` kobo. Column suffix `_kobo`. In TS use `bigint` or a branded `Kobo` type; never `number` for money.
- Volume: `bigint` millilitres, suffix `_ml`. Other units: `bigint` thousandths of base unit, suffix `_milli`.
- A tank's quantities (capacity, alert, dead stock, dip chart) and an item's packs and reorder levels are in
  thousandths of the product's own unit, suffix `_milli`: for a fuel sold by the litre that is millilitres, for
  LPG it is grams (SET-02, SET-03).
- Meter readings: stored as entered (`numeric(14,2)` litres) and converted to ml for arithmetic.
- A cost per litre or kg worked out by division (BR-WET-06) is thousandths of a kobo, `_millikobo`, never
  stored; stock values go back to kobo once, half-up (ADR 0012).
- Amount = qty × price, integer maths, rounded half-up to kobo once per line (`lineAmountKobo` in
  `packages/domain/src/money.ts`). Read typed amounts with `parseNaira`, `parseQuantity` and `meterReadingToMl`,
  which refuse extra decimal places; never use `Number()` or `parseFloat` on them.
- Time: `timestamptz` in UTC, suffix `_at`. Display in Africa/Lagos. Every record has a `trading_day` (date)
  computed from the tenant's day-start time (`tradingDayOf`, `trading-day.ts`). On the server read `tradingDays` of
  `packages/db`, which holds every start the business has had, never `trading_day_start` (ADR 0015).
- Price in force: `priceInForce` (`prices.ts`, BR-PRC-01, 02). On a device, pass the corrected time.
  Prices are append-only. Two prices for the same product, pack, scope and time are refused (a unique key, with
  a clear message). Only a station price can have an end. A price that has not started can be cancelled, by
  whom and when; a correction is a cancel plus a new price. "Return to company price" ends the station's price
  now and cancels its scheduled ones, after the person confirms the list. The end and the cancellation are the
  only things a trigger lets change on a price. Cancelled prices stay in the history and never reach a device.
- No floating point in any stored value or business calculation.

## Tenancy and security rules

1. Every tenant-owned table has `tenant_id uuid not null`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, and one policy
   `tenant_isolation` for all commands, with USING and WITH CHECK both
   `tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid`. The `nullif` and `missing_ok` form
   fails closed: with no tenant set, a query sees no rows and cannot write, instead of raising an error. Apply it
   with `select app_private.enable_tenant_rls('<table>')` in the migration that creates the table.
   Extra policies are allowed only where `packages/db/src/rls-check.ts` lists them by name with a reason (for
   example a user reading their own memberships to pick a tenant); the RLS check fails on any other.
2. The API connects as role `app_user` (NOSUPERUSER, NOBYPASSRLS, NOINHERIT, member of no role). Migrations run
   as `app_owner`. Only the platform console's reads use `app_console` (ADR 0031), and never on a tenant
   request path. The API refuses to start if its role could bypass RLS.
   **Role bootstrap in production:** Postgres is self-hosted on the VPS, so a superuser exists. Creating and
   updating `app_owner`, `app_user`, `app_console` (the platform console's, ADR 0031) and `app_keys` (ADR 0032) is a one-off migration job: a container that
   runs `pnpm db:migrate` (the `migrate` service in `infra/dokploy/docker-compose.yml`) with `DATABASE_ADMIN_URL` (superuser), `DATABASE_OWNER_URL` and `DATABASE_URL` set,
   before each release. The bootstrap is idempotent, and an advisory lock lets one run wait for another.
   Staging and production refuse to start with a value of `.env.example` (`apps/api/src/common/start-check.ts`, NFR-05). `DATABASE_ADMIN_URL` is given
   only to that job, never to the api or worker at runtime; they get `DATABASE_URL` (app_user) only.
3. Every request runs in a transaction that starts with
   `select set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`.
   Use the `withTenant(tx => …)` helper in `packages/db`; never query outside it.
4. Foreign keys between tenant tables include `tenant_id` (composite) so a row can't point at another tenant's row.
5. Permission and station scope are checked on the server for every endpoint and every sync upload (ROLE-02).
   `@RequirePermission('shift.close')` lets the request in if the caller holds the permission anywhere; the
   service then limits the work to `stationsWithPermission(auth.assignments, 'shift.close')` (`'all'` for a
   company-wide role) from `packages/domain`.
6. Every append-only table refuses through `app_private.refuse_change()`. Its one exception is a `DELETE` by `app_sample_eraser` of
   a row whose business is in `sample_tenants` (ADR 0034). A new table gets the policy that holds the eraser to samples from
   `enable_tenant_rls`. Never add a second exception. `audit_log` is append-only: `app_user` has INSERT and SELECT only. Write audit entries in the same transaction
   as the change.
7. The cross-tenant test suite (`apps/api/test/tenancy`) must cover every new table and endpoint. CI fails if a
   tenant table lacks an RLS policy (`packages/db/scripts/check-rls.ts`).
8. Secrets live only in environment settings (Dokploy once the VPS exists; local `.env` files are git-ignored). Never commit `.env` files.
   One exception (ADR 0032): the Paystack and ZeptoMail settings set in the platform console. They are encrypted, only
   `ProviderKeys` reads them (as the role `app_keys`), and the environment is the fallback. Saved cards, mandates and
   payments record test or live mode, and the two never mix.
9. Object storage: the API speaks plain S3 (`S3_*` settings) and keeps every object under the tenant's id as a key
   prefix (`<tenant_id>/<path>`), reachable only through short-lived presigned URLs. SeaweedFS is the S3 server for
   local development, CI, staging and production (ADR 0035), in one image: `infra/file-store`. Code uses the S3 API
   only, with no vendor SDK, so another one is a change of settings. Backups: `infra/postgres` (pgBackRest) and the
   `backup-files` service, both to Backblaze B2.

- **Who may call what (NFR-04, NFR-06):** `docs/SECURITY-REVIEW.md` has every endpoint, upload table, job and WebSocket message,
  made from the code. After adding one, run `pnpm --filter api security:table` and commit the table; CI fails while it differs.
  A route without a permission needs its reason in `apps/api/test/tenancy/no-permission.ts`.

## Authentication, sessions and roles (PLT-03 to PLT-10, ROLE-01 to ROLE-07; ADR 0002)

- **Better Auth with the organization plugin; organization = tenant.** The plugin's tables are mapped onto ours:
  organization → `tenants`, member → `memberships`, invitation → `invitations`, and the session's active
  organization → `sessions.active_tenant_id`. The API serves only an allow-list of Better Auth routes under
  `/auth/*` (`AUTH_ROUTES` in `apps/api/src/auth/auth.config.ts`): sign-in by password or emailed code, password
  reset, sign-out, session, and listing and switching businesses. Sign-up and creating or deleting organizations are
  not served: people join by invitation, and tenants are created by our own sign-up (below).
- **Sign-up (ONB-01, ONB-02):** `POST /sign-up` keeps the form in `signups`, a platform table, and emails a 6-digit
  code (stored as an HMAC; 10 minutes, 5 tries, one code a minute and 5 an hour per address). Only
  `POST /sign-up/verify` makes anything: tenant, owner, trial and audit entry in one `withTenant` transaction; the
  presets come from the `tenants` triggers. Before the code is right, no answer tells whether the address has an
  account. Someone who has one gets the business added to it and keeps their password (PLT-08).
- **Limits on public endpoints (ONB-01):** `RateLimiter` counts per internet address and hour in Redis, before any
  password is hashed: 20 sign-ups, 30 codes asked for, 100 wrong passwords, codes or invitations (20 in the console). A
  right one is taken off again. Codes to one email address (5 an hour) count the same with and without an account. The
  limit over all sign-ups is a platform setting (200 emails an hour), counted in Postgres; the admins get one email when
  it is used up. While Redis is away each process counts for itself. `clientAddress` reads `X-Forwarded-For` only when
  the call comes from `TRUSTED_PROXIES`, and from the right, so what a caller types never counts. Better Auth's own
  limiter stays off. A new public route that emails or checks a secret goes through `RateLimiter`. Without one, for a
  reason: the Paystack webhook (signed, and a refused event would be lost), device sign-in and sync (a 32-byte device
  secret first, then the PIN lock), and the sign-up code (5 tries for each code).
- **Phone numbers (ONB-01, ONB-03):** the number for calls and the WhatsApp number belong to the person (`users`), in the
  form `+2348031234567`, read by `readPhone` in `packages/domain` (never guessed; an unread one stays as typed and is asked
  for again). Nothing proves them and the system messages nobody, so the console says "not checked". In a business only
  an owner sees them, and only their station managers' (`GET /staff`); they never go to a device session, a push, a log or an audit
  entry. `marketing_answers` keeps each answer about offers with the words shown, append-only; the newest counts, none is a
  no, and only the person answers. A contacts file made for marketing holds only those who said yes, and is logged.
- **Setup progress (ONB-03, ONB-04):** `setupProgress` in `packages/domain` works out which steps are done from the
  records that exist (`GET /setup/progress`). Only a step the owner put away is stored (`setup_dismissals`). The
  wizard (`/setup`) uses the same forms and endpoints as the pages. Guide videos: `SETUP_GUIDE_VIDEOS`.
- **Identity is global, membership is per tenant.** `users`, `accounts`, `sessions` and `verifications` have no
  `tenant_id`. Two narrow RLS policies let a signed-in person read, with no tenant set, only their own
  memberships (`own_memberships`) and the tenants they belong to (`member_tenants`), so they can choose a business
  (PLT-08, ROLE-06). Better Auth's queries run through `contextDb`, which joins the request's `withUser` or
  `withTenant` transaction, so they are under RLS like everything else.
- **The active tenant is the RLS context.** `AuthGuard` reads the session, then loads the caller's membership and
  role assignments inside `withTenant(activeTenantId)` on every request, so permission changes and deactivation
  take effect on the next request (ROLE-05, PLT-10).
- **Roles are code, assignments are data.** Role keys and the permission matrix live in
  `packages/domain/src/permissions.ts`. An assignment is (membership, role, station or company-wide) (PLT-09);
  custom roles are not in Phase 1.
- **Lockouts:** 5 failed web sign-ins lock the account for 15 minutes and email the person (PLT-03). 5 wrong PINs
  lock the person on that device until a manager unlocks them (PLT-05).
- **Shared devices (PLT-05):** a registered device sends `x-device-credential: <tenant_id>.<device_id>.<secret>`;
  the server stores only the secret's SHA-256. Staff sign in with staff number + PIN (scrypt-hashed in
  `staff_pins`). The answer is a bearer session token bound to the tenant and the device. Staff without email
  get an address on the reserved `no-email.dipledger.invalid` domain, to which nothing is ever sent.
- **Invitations (PLT-04):** by email link (token) or 8-character code. Both are stored only as SHA-256 hashes and
  expire after 7 days. Pending invitations count towards the plan's user limit (BR-SUB-04).

## Data model conventions

- Migrations: `packages/db/src/journal.test.ts` fails CI unless every `when` in the journal is later than the one
  before and the numbers have no gap or double; Drizzle skips an earlier one without an error. If `main` gained a
  migration since yours was generated, delete yours and generate it again on top.
- Primary keys: UUIDv7, generated on the client for anything created on a device (idempotent uploads, DEV-05).
  The device uses a secure random source only (Web Crypto or `expo-crypto`); without one it refuses to create the
  record and shows an error (CTO decision, 19 Dec 2026). Never fall back to `Math.random`.
- Standard columns: `id`, `tenant_id`, `station_id` (where station-scoped), `created_at`, `created_by`,
  `device_id` (nullable), `device_created_at` (nullable), `received_at` (server), `archived_at` (nullable).
- Financial and stock records are never updated or deleted after posting. Corrections are reversing entries.
  Status changes go through explicit commands that write an audit entry.
- Mart wholesale (MWH, BR-MWH) reuses customers, credit, orders, invoices and payment collection. Order lines are
  polymorphic: `line_type` = fuel or mart. Mart lines issue stock via `stock_ledger` (entry type `wholesale_issue`).
  Available to sell = on hand − active `stock_reservations`.
- From Phase 1, every mart sale line stores `price_source` (retail, customer_group, customer, quote, manual) and a
  nullable `customer_id`, and prices are keyed by (item, unit, scope). Phase 2 trade sales must not need a migration.
- Stock and balances are derived from ledgers: `stock_ledger` (mart), `tank_ledger` (fuel), `customer_ledger`
  (wholesale). Cached balance tables are allowed but must be rebuildable from the ledger.
  Shop stock has one (ADR 0023): read a position through `apps/api/src/mart/stock-positions.ts`, post through
  `postStock`, and `pnpm stock:rebuild` makes it again.
  What goods sold cost is read at the moment of each sale, never at today's average (ADR 0024).
  A lodgement stores its share of each trading day; the cash to lodge is read from the daily figures (ADR 0025).
  A bank match is a row of its own and changes no sale, shift or till; statement lines never reach a log (ADR 0026).
  The NMDPRA records lay the business's columns over the figures of the Tanks page (ADR 0027).

Core entities (Phase 1): tenants, users, memberships, role_assignments, roles, permissions, devices, plans, plan_versions,
features (catalogue), limits (catalogue), plan_version_entitlements, plan_version_limits, addons, addon_versions,
subscription_addons, tenant_entitlement_overrides, scheduled_plan_changes, stations,
products, product_units, product_variants, barcodes, prices, tanks, tank_calibration_rows, pumps, nozzles,
meter_resets, shifts, shift_nozzles, shift_price_segments, fuel_sales, pump_tests, cash_declarations,
terminal_totals, variance_approvals, dips, deliveries, delivery_claims, tank_ledger, wetstock_daily,
till_sessions, mart_sales, mart_sale_lines, payments, returns, promotions, suppliers, purchase_orders,
goods_receipts, stock_ledger, stock_counts, write_offs, stock_transfers, expenses, expense_categories,
notifications, push_tokens, audit_log, subscriptions, invoices_platform, coupons, announcements.
Phase 2 adds approval_rules, approval_requests, approval_steps, budgets, staff_profiles, pay_elements,
attendance, commission_rules, pay_runs, pay_run_lines, statutory_tables, advances, loans, customers,
customer_vehicles, customer_drivers, price_lists, quotes, orders, loads, invoices, credit_notes,
customer_payments, virtual_accounts, account_mappings, export_runs, compliance_items,
customer_groups, mart_price_lists, mart_price_list_lines (item, unit, qty tier), customer_item_prices,
item_order_rules (min qty, multiples per customer group), order_lines (fuel or mart), stock_reservations,
pick_lists, wholesale_returns, ai_settings, ai_usage, ai_suggestions, ai_feedback, anomaly_alerts, documents
(photo/PDF metadata: doc_type, linked entity, extraction status).
Phase 3 AI adds forecasts, forecast_events (owner-entered events), price_suggestions, assistant_conversations.
Phase 3 adds trucks, truck_documents, maintenance, hauliers, rate_cards, trips, trip_compartments,
deliveries_pod, fleet_cards, vouchers, portal_users, saved_reports, api_keys, webhooks, einvoice_submissions,
gauge_readings.

## Offline and sync rules

1. Station-app writes go to local SQLite first and return immediately (DEV-03). No write waits on the network.
2. PowerSync sync rules: buckets per `tenant_id` + `station_id` for station data, plus a tenant-wide bucket for
   catalogue, prices, settings and permissions. A device only receives its own station(s). The PowerSync JWT is
   issued by the API with claims `tenant_id`, `station_ids`, `user_id`, `device_id`.
3. Uploads are not direct table writes. The PowerSync upload queue posts each change to `POST /sync/upload`,
   which validates it with `packages/contracts`, checks permission and scope, and applies it through the
   domain service (the same code path as the web). Re-uploads of the same id are no-ops.
4. Ownership: a device owns the shifts, tills, sales and counts it creates. Other devices and the web never edit
   those rows; they issue commands (approve, reopen) that create new rows.
5. Server is the authority for totals: shift results, wet stock, stock on hand and credit balances are
   recomputed on the server from synced records (BR-CRD-06). Device values are previews.
6. Rejected uploads are kept on the device in a "needs attention" list with the server's reason and reported to
   the manager (DEV-09). Never drop a record silently. The manager's notice is the web back office page
   "Needs attention" (`GET /sync/attention`), read from `sync_uploads`: held and refused uploads at the stations
   where the user holds `sync.attention.view` (owner company-wide, station manager at own stations; CTO
   decision, 18 Dec 2026). Push notifications come later. Deciding held uploads there needs
   `sync.attention.decide` (same roles; CTO decision, 19 Dec 2026):
   - `POST /sync/attention/:id/approve` applies the change through its module's handler, as its creator, with
     the same checks as an upload except that the creator may have left or lost the role since. If it cannot be
     applied the answer is `409 CANNOT_APPLY` and it stays held.
   - `POST /sync/attention/:id/refuse` needs a reason. The change is never applied and stays listed
     (`REFUSED_BY_MANAGER`).
   - Both write an audit entry (`sync.approve`, `sync.refuse`) in the same transaction. Nobody approves their own
     record except the owner, labelled "owner self-approved" (BR-APR-04).
   - The device asks `POST /sync/decisions` about its held changes at every sync token: an approved one leaves its
     list, a refused one shows the manager's reason. It also asks about every "duplicate" answer, so a refusal
     whose first answer was lost is still listed.
7. Business logic that the device and server both need (shift maths, wet stock, pricing, credit checks) lives in
   `packages/domain` and is imported by both. Do not duplicate formulas.
8. Device clock (DEV-04): `POST /sync/token` takes `{deviceTime}` and answers with `serverTime`. The server
   stores `devices.last_synced_at` (touched only by a token fetch or an upload, not by downloads or other
   requests; accepted by the CTO, 18 Dec 2026) and `devices.clock_offset_ms` (server minus device),
   shown on the web Devices page (DEV-S3). The app works out its own offset from the round-trip midpoint
   (`clockOffsetMs` in `packages/domain`), keeps it in the local-only `device_clock` table, warns on the home
   screen beyond 5 minutes (`CLOCK_WARNING_MS`), and stamps every change's `createdAt` with
   `correctedTime(deviceNow, offset)`. Price effective times and other time-based rules use `correctedTime`
   too (BR-PRC-02).
   DEV-10: the token request and every upload also carry `status` (`deviceStatus` in `packages/contracts`:
   app version, battery percent, pending uploads; on an upload, those left after the batch), stored on
   `devices` and shown on the same page. An older build that sends none leaves the last values.
   DEV-06: sync runs by itself while someone is signed in and PowerSync retries after a lost connection.
   While nobody is signed in, the phone uploads (only) with its device credential, at once and every minute
   while the app runs (ADR 0010); the server answers a change it already has with its first outcome. The
   home screen's `SyncIndicator` shows online state, pending uploads, last full sync and "Sync now", which
   reconnects so the upload queue and the download are both tried at once.
   Minimum app version (DEV-12, ADM-09): the app sends its version (`app.json`) as `x-app-version` on every call.
   `min_app_versions` is platform data with effective dates, append-only; a null version ends the minimum. Until
   the admin console has the setting, `pnpm db:min-app-version` adds the row. `POST /sync/upload` from an older
   build, or one that sends no version, gets 426 `APP_UPDATE_REQUIRED` before anything is journaled, so the queue
   stays on the device. `POST /sync/token` answers it with everything but the PowerSync token (`token` is empty) and
   says why in `updateRequired`, so it gets no new data either and goes on working offline; that is not a sync, so
   `last_synced_at` stays. A removed device's last upload is exempt: it is only held, and the device wipes itself after it.
9. Implementation (DEV-02, ADR 0003):
   - PowerSync replicates the tables in the `powersync` publication as the `powersync_replicator` role
     (REPLICATION, BYPASSRLS, SELECT on published tables only). `infra/powersync/sync-config.yaml` uses Sync
     Streams (edition 3). Every query filters on `auth.parameter('tenant_id')` and lists its columns.
     `pnpm --filter api test:sync` downloads as each seeded station from a running PowerSync and fails if it
     gets a row of another station or business (DEV-08). CI runs it.
   - `POST /sync/token` signs a 10-minute Ed25519 JWT for a device session. PowerSync verifies it with
     `GET /sync/jwks`.
   - `POST /sync/upload` journals each change in `sync_uploads`, once per device and `opId`. It applies the
     change through the handler a module registers with `SyncHandlerRegistry`, inside a savepoint. A
     `SyncRejection` marks the change rejected and keeps its reason.
   - A removed device gets `401 DEVICE_REVOKED` on any call, and the app wipes its tenant data. Its upload
     works without a session: changes made before removal are held and flagged `from_revoked_device`, and
     later ones are rejected. Neither kind is applied. Held records wait for a manager's approval (CTO decision,
     18 Dec 2026).
10. Queued records and the audit trail (DEV-03, ADR 0004): every local change carries PowerSync `_metadata`
    `{opId, createdAt, createdBy}`. The person who made a record is its audit actor (`audit_log.user_id`), even
    when someone else's session uploads it; `audit_log.uploaded_by` records the uploader and `device_id` the
    device. The upload checks the **creator's** permissions, and only accepts a creator who has signed in on that
    device before. The permissions are the roles the creator held at `createdAt` (CTO decision, 18 Dec 2026):
    not allowed then, the record is rejected; allowed then but deactivated or without the role now, it is
    held (`CREATOR_CHANGED`) for a manager to approve. ROLE-05: a right taken away before the record was made, while
    the device did not know yet, is held the same way. The device knows from the person's last sign-in on it, or from
    the last `people` of `POST /sync/token` that it says it has kept (`stored.peopleAt`, `devices.people_known_at`).
    `people` is everybody who has signed in on the device, with what they may do at its station now: the app writes it over its offline copies and the open session, without
    signing out. A person's own shift or till can still be closed after that (`open-work.ts`): that record is held for a
    manager too. A refused record goes to the device's local-only `needs_attention` table before its batch is
    marked done.
11. Station app (`apps/station/src/sync`): `LocalSync` is the screens' view of the local database. `save()`
    resolves only after the SQLite commit. The app syncs while someone is signed in (locking keeps syncing) and
    disconnects at sign-out. Signed out, `uploads.ts` sends the queue with the device credential, one uploader
    at a time, stopping before a change that names no creator; it does not restart the DEV-07 window (ADR 0010). On `DEVICE_REVOKED` it makes one last
    upload with the device credential, then `disconnectAndClear`.
12. Working offline for 72 hours (DEV-07, ADR 0006): every station call to the API, answer included, has 20 seconds
    (`API_TIMEOUT_MS`; CTO decision, 19 Dec 2026), then "Could not reach the server". Staff who have signed in on a
    device online can sign in and unlock on it offline (`offline-sign-in.ts`) for up to 72 hours after the device
    last reached the server (`OFFLINE_SIGN_IN_LIMIT_MS`; CTO decision, 19 Dec 2026), unless they
    are on the synced list of deactivated staff (`deactivated_staff`, PLT-10); the server confirms or refuses it
    when the connection returns. An upload that cannot get through halves the next batch (`upload-batch.ts`), so a
    slow network still makes progress. Screens read local tables only and must never wait for the API.

## Expo account

The Expo project (EAS builds, push credentials) is on the personal account `brunze` for now. Move it to a company
Expo organization before the first store release (CTO decision, 19 Dec 2026).

## Plans and entitlements (PRD BIL-01, BIL-08, BIL-12 to 14, ADM-05, ADM-10 to ADM-12, BR-SUB-04 to 11)

- Plans are data. Feature keys (`forecourt.shifts`, `wholesale.mart`, `ai.document_reading`, ...) and limit keys
  (`stations`, `users`, `devices`, `ai_monthly_cap_kobo`, `storage_gb`, `api_calls_per_day`) are defined in code in
  `packages/domain/entitlements.ts`; plans, add-ons and overrides only assign them. A new key ships with a migration
  that sets it off on existing plan versions.
- Plans and add-ons are versioned and immutable once published; subscriptions point at a version. Value-removing
  changes create `scheduled_plan_changes` that apply at renewal after 30 days' notice, or are grandfathered. The console
  only adds a version and a `plan_rollouts` row; the worker carries it out for each business (ADR 0033).
- Effective entitlements = plan version + active add-ons + unexpired tenant overrides (BR-SUB-11), computed by one
  `EntitlementService`, cached per tenant and invalidated on any change.
- A trial is the Growth plan source with `caps` (`TRIAL_CAPS`, 3 stations; BR-SUB-01): a cap holds one source back
  before the sources are compared, so an override can still give a trial more.
- Every endpoint and sync upload handler uses `@RequireEntitlement('feature.key')` next to `@RequirePermission`;
  creates check limits via `EntitlementService.assertWithinLimit('users')`. UI hiding is never the only control.
- AI monthly cap (ADM-12): set per plan version and per add-on version like any limit, and an add-on's
  `addon_version_limits` row may instead have `follows_platform = true` (the default for AI add-ons the admin
  creates), taking the platform-wide value from append-only `platform_ai_cap_versions`. Which version applies to a
  subscription follows BR-SUB-07/08 and is resolved by `platformAiCapFor` in `packages/domain`; with no version set
  the cap is 0.
- **Billing (ADR 0030):** `BillingService` keeps the dates, bills and tries; `src/billing/paystack.ts` is the only code
  that calls Paystack. `subscriptionState` (packages/domain) decides trial, grace and read-only from the dates. A new write
  endpoint or synced table needs an entry in `apps/api/src/billing/read-only-access.ts` (BR-SUB-03); without one it is
  refused while a business is read-only, and a test fails.
  The station app says `understands: ['read_only']` with each token request, keeps the answer in its local database
  (`sync/from-dip-ledger.ts`) and refuses a new shift or till itself. Say a new word there only when the app obeys it.
- Devices receive effective entitlements at sync. Uploads for a feature removed while the device was offline are
  accepted and flagged, never dropped (BR-SUB-09). Removed features become read-only, never deleted.
- What the device has been shown (BR-SUB-09, ADR 0004): `POST /sync/token` returns the tenant's `features`, and
  writes a row to append-only `device_entitlement_syncs` whenever they differ from that device's last row. A
  record for a feature the plan no longer includes is **applied and flagged `FEATURE_NOT_IN_PLAN`** if it was made
  before the first hand-over that showed the removal, and **rejected** with that code if it was made after.
  A shift or till opened before that hand-over runs on and closes: its records are applied and flagged (`open-work.ts`).
  The station app hides what the plan lacks (`inPlan` in `sync/from-dip-ledger.ts`) and refuses a new shift or till itself.

## AI rules (PRD BR-AI, AI2, AI3, NFR-22 to 24)

- **Advisory only.** AI code never writes business records. It writes `ai_suggestions` rows (feature, tenant, user,
  input refs, output JSON, model, prompt version, status pending/accepted/dismissed). A user accepting a suggestion
  goes through the normal domain service and permission check; the audit entry notes the suggestion id.
- **Server-side only.** One `AiGateway` service in `apps/api/src/ai` is the only code that calls the Claude API. It
  enforces the tenant's feature toggles and monthly cap, strips fields that must never leave (bank account numbers,
  BVN, RSA PIN, home addresses, payroll lines), logs usage to `ai_usage` (tokens, cost in kobo), applies timeouts
  (30 s interactive), and degrades gracefully: an AI failure never breaks a core screen. Devices never call Claude.
- **Offline core untouched.** The station app hides AI when offline; document photos taken offline are queued and
  sent for reading after sync.
- **Model and settings.** Model id is configured per feature in platform settings, default `claude-opus-5-5`; changing
  it is a product-owner decision. Set `output_config.effort` explicitly per feature (Opus 5.5 defaults to `medium`;
  thinking can't be disabled on it). Use the server-side refusal fallback (`fallbacks: "default"` with beta
  `server-side-fallback-2026-07-01`) and check `stop_reason` before reading content.
- **Extraction** (AI2-02 to 04): structured outputs (`output_config.format`, SDK `messages.parse()`) validated against
  the Zod schema in `packages/contracts`; invalid output fills nothing.
- **Q&A** (AI3-01 to 05): tool use with read-only tools over CRP curated datasets, run inside `withTenant` and the
  user's station scope; `tool_choice: auto` + `strict: true` tools (forced tool choice returns 400 on Opus 5.5).
  Never let the model write SQL.
- **Numbers come from our code** (BR-AI-07): detectors, totals and forecasts are computed in `packages/domain` or the
  worker; the model explains and ranks.
- **Cost:** prompt caching for stable system prompts and dataset descriptions; Message Batches API (50% cost) for
  nightly anomaly digests, briefing explanations and forecasts.
- **Quality:** each feature has an eval set under `apps/api/test/ai-evals/<feature>`; prompts, model ids and schemas
  are versioned in `apps/api/src/ai/prompts`; any change re-runs the eval (BR-AI-08).
- **Phase 1 AI readiness** (NFR-22): append-only ledgers, reason codes as enums (free text only as a note), every
  price change, reading, void, discount and approval timestamped and attributed, document photos stored in object storage
  with `doc_type` and linked record id, kept ≥ 24 months.

## Coding conventions

- NestJS: one module per PRD module code (`forecourt/shifts`, `forecourt/wetstock`, `mart/pos`, `mart/inventory`,
  `expenses`, `payroll`, `wholesale/*` (customers, pricing incl. mart price lists, orders, invoicing), `billing`, `platform-admin`, `notifications`, `reports`, `approvals`).
- Validate all input with Zod schemas from `packages/contracts`; the same schemas validate forms on web and app.
- No business maths in controllers, React components or SQL views except reporting aggregates; call
  `packages/domain`.
- Station-app strings go through i18n (`t('shift.close.title')`) from day one (L10N-01).
- Background work (emails, push, exports > 10,000 rows, billing, payroll, reminders) goes to BullMQ with retries.
- Webhooks (Paystack): verify signature, store raw event, process idempotently by event id. Tenant webhooks
  arrive on a per-tenant URL and are verified with that tenant's key.
- Customer money never flows through the platform Paystack account (BR-COL-01, INVC-11): payment links, virtual
  accounts and transfers always use the tenant's own credentials; never fall back to platform keys.
- Errors: report to GlitchTip with tenant id and release tag, never with personal data in the message. What is logged as an error
  is reported, by `packages/error-reports` only; it cleans the message, but a name in plain words could pass (ADR 0036).
- Push payloads contain no amounts or names (NOT-05).
- Push (NOT-01): `push_tokens` holds one row per person and app or browser. Only the API reads it; it is never synced.
  A row goes when its owner signs out, is deactivated, someone else signs in on the device or the device is removed,
  and when the push service says the address is gone. The worker sends to Expo's push service (which uses FCM) for
  the app and with the `VAPID_*` keys for browsers, then asks Expo 15 minutes later what became of each message.

