# Security review

NFR-04, NFR-06, NFR-07, NFR-09. Made on 1 January 2027, as somebody who wants in. Nothing was deployed then: what only a real
server can show says so, and is looked at again when there is one.

**This file is public. A fault that is not yet put right is never written here**, nor in a pull request or a commit: the product
owner hears of it directly. So "met" below speaks of what was looked at, and is not a promise that nothing is left: a few
questions wait for a decision of the product owner, who has the list, and the table does not show which points they touch.

## What was tried for real

Each is a test, so it is tried again on every pull request.

| Tried                                                                                            | What happens                                                                                          | Test, in `apps/api/test`              |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Ids of another business, and of another station, in every field of every body, query and address | Refused or not found, and nothing changes                                                             | `security/foreign-ids.test.ts`        |
| A link in the database from one business to another                                              | Every foreign key between tables of businesses includes the business                                  | `security/keys.test.ts`               |
| Every endpoint without a session, and with each role that lacks the permission                   | 401 and 403                                                                                           | `security/refusals.test.ts`           |
| Every upload table with each role that lacks the permission, and on a plan without the feature   | Refused                                                                                               | `security/refusals.test.ts`           |
| A role taken away while sessions are open, on the web and on a device                            | The next request is refused                                                                           | `security/attempts.test.ts`           |
| Somebody who left, with sessions open                                                            | They end at once                                                                                      | `staff/staff.test.ts`                 |
| The credential of a stolen device, without a PIN                                                 | Opens `POST /sync/upload` and nothing else, and only for people who signed in on that device (DEV-06) | `security/attempts.test.ts`           |
| The same after the device was removed                                                            | Refused; what it had not sent is held for a person to look at                                         | `device/pin.test.ts`                  |
| Guessing a PIN on several devices                                                                | Five on each device, then a manager must unlock it. A right PIN on one clears no other                | `security/attempts.test.ts`           |
| Many wrong PINs at one moment                                                                    | Counted one by one                                                                                    | `device/pin.test.ts`                  |
| Guessing passwords and codes                                                                     | Locked after five, and counted for each address                                                       | `auth/sign-in.test.ts`                |
| A PIN that is easy to guess: 1111, 1234, 1212, 1984                                              | Refused when it is set, by the same rule on the server and the phone (`packages/domain`)              | `device/pin.test.ts`                  |
| A station manager who resets the PIN of a manager or an owner                                    | 403: an owner does it. The person is told, and it is in the audit log                                 | `device/pin.test.ts`                  |
| A void, return or discount with the PIN of a manager who could not have approved it              | Counts, and managers see it at once under "Needs attention"                                           | `sync/pin-approvals.test.ts`          |
| An approval the named manager did not give                                                       | They see each one and say "This was not me": the owners are told, the record is marked                | `sync/pin-approvals.test.ts`          |
| Records from a phone whose clock is wrong, or was changed                                        | Applied and flagged, one line for each shift and phone; no trading day after today                    | `sync/record-time.test.ts`            |
| A file that is not what it says                                                                  | Refused, and never shown as a page                                                                    | `storage.test.ts`                     |
| A link to a file after its time, or changed                                                      | Refused by the store                                                                                  | `storage.test.ts`                     |
| A file made to be slow to read                                                                   | Read in one pass, with a limit                                                                        | `setup/spreadsheet.test.ts`           |
| Text that becomes a formula                                                                      | Stays text in CSV and Excel                                                                           | `security/attempts.test.ts`           |
| HTML in a name that goes into an email                                                           | Emails are plain text; a name in a subject holds no web address                                       | `security/attempts.test.ts`           |
| The console with a password and no second step                                                   | Opens the set-up of the code app and nothing else                                                     | `platform/sign-in.test.ts`            |
| A page of somebody else that sends a request with our cookie                                     | 403                                                                                                   | `auth/own-pages.test.ts`              |
| A webhook that is forged, changed, old or sent again                                             | 401, or counted once                                                                                  | `billing/billing.test.ts`             |
| The WebSocket from another page, or without a session                                            | Refused                                                                                               | `notifications/notifications.test.ts` |

## OWASP ASVS 5.0, level 1

All 70 points. Paths without a folder are in `apps/api/src`; tests in `apps/api`.

| No.      | What it asks                                                   | State          | Where                                                                                                                                                                                     |
| -------- | -------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.2.1    | Output is encoded for where it goes                            | Met            | React writes every text on the web; the API answers JSON; PDFs and emails hold no HTML (`mail.service.ts`)                                                                                |
| 1.2.2    | Untrusted parts of an address are encoded, safe protocols only | Met            | `URLSearchParams` and `encodeURIComponent` in `apps/web/lib/api.ts`; `apps/web/lib/own-path.ts` for where a sign-in goes on to; no address typed by a person becomes a link               |
| 1.2.3    | JavaScript and JSON are never built from text                  | Met            | `JSON.stringify` only; no `dangerouslySetInnerHTML` and no `innerHTML`                                                                                                                    |
| 1.2.4    | Queries take parameters                                        | Met            | Drizzle everywhere; the one `sql.raw` takes words of our own (`reports/shop-losses.report.ts`)                                                                                            |
| 1.2.5    | No commands of the operating system                            | Met            | The API starts no program                                                                                                                                                                 |
| 1.3.1    | HTML typed by people is cleaned                                | Does not apply | Nobody can type HTML                                                                                                                                                                      |
| 1.3.2    | No `eval`                                                      | Met            | None; the two in `rate-limiter.ts` are fixed scripts that run in Redis                                                                                                                    |
| 1.5.1    | XML readers follow no outside entity                           | Met            | `setup/spreadsheet.ts` reads tags and the five known entities only                                                                                                                        |
| 2.1.1    | The rules for input are written down                           | Met            | The Zod schemas in `packages/contracts`, the business rules in `docs/PRD.md`                                                                                                              |
| 2.2.1    | Input is checked against what is expected                      | Met            | `parse(schema, body)` in every controller, a Zod schema for every upload table                                                                                                            |
| 2.2.2    | It is checked on the server                                    | Met            | The same schemas and `packages/domain` in the API; RLS and constraints in the database                                                                                                    |
| 2.3.1    | Steps go in their order                                        | Met            | The state of a shift, a count, an order or an invoice is checked in the transaction that changes it                                                                                       |
| 3.2.1    | A browser never shows a file as something else                 | Met            | `nosniff`, `attachment` for downloads, a known type on every link to a file (`storage/storage.service.ts`)                                                                                |
| 3.2.2    | Text is shown as text                                          | Met            | As 1.2.1                                                                                                                                                                                  |
| 3.3.1    | Cookies are `Secure`, with `__Secure-` or `__Host-`            | Met            | Better Auth over https; `platform/support-access.ts`                                                                                                                                      |
| 3.4.1    | HSTS for at least a year                                       | Met            | 31,536,000 seconds on every host, `infra/dokploy/docker-compose.yml`                                                                                                                      |
| 3.4.2    | CORS for known origins only                                    | Met            | `main.ts`: `APP_URL` and `ADMIN_URL`                                                                                                                                                      |
| 3.5.1    | Requests come from our own pages                               | Met            | `common/own-pages.ts`; `test/auth/own-pages.test.ts`                                                                                                                                      |
| 3.5.2    | No way around the preflight                                    | Met            | The same, and bodies are read as JSON only (`common/http-app.ts`)                                                                                                                         |
| 3.5.3    | `GET` changes nothing                                          | Met            | The table below; a download only writes its line in the audit log                                                                                                                         |
| 4.1.1    | Every answer says its type                                     | Met            | Express for JSON, and the controllers for files                                                                                                                                           |
| 4.4.1    | WebSocket over TLS                                             | Met            | Through Traefik, as the API; `notifications/live.gateway.ts`                                                                                                                              |
| 5.2.1    | Files only of a size we can process                            | Met            | Signed size on a link to upload; 5 MB for a body; limits on rows and cells (`setup/spreadsheet.ts`, `domain/bank-statement.ts`)                                                           |
| 5.2.2    | A file is what it says it is                                   | Met            | First bytes: `documents.service.ts`, `storage/image-type.ts`, `onboarding` licences; `test/storage.test.ts`                                                                               |
| 5.3.1    | Uploaded files never run on a server                           | Met            | They are in the file store, which runs nothing                                                                                                                                            |
| 5.3.2    | File names are our own                                         | Met            | Keys are made of our ids under the prefix of the business; `..` is refused                                                                                                                |
| 6.1.1    | The limits on guessing are written down                        | Met            | "Limits on public endpoints" and "Lockouts" in `docs/ARCHITECTURE.md`                                                                                                                     |
| 6.2.1    | Passwords of at least 8 characters                             | Met            | 8 for a business, 12 for the console                                                                                                                                                      |
| 6.2.2    | A person can change their password                             | Met            | `POST /auth/change-password`, and by a code to their email address                                                                                                                        |
| 6.2.3    | A change asks for the present one                              | Met            | The same; counted, `test/auth/sign-in.test.ts`                                                                                                                                            |
| 6.2.4    | Not one of the 3,000 most used                                 | Met            | `auth/common-passwords.ts`                                                                                                                                                                |
| 6.2.5    | Any characters                                                 | Met            | Only the length is asked for                                                                                                                                                              |
| 6.2.6    | The field hides it                                             | Met            | `type="password"` in every form                                                                                                                                                           |
| 6.2.7    | Pasting and password managers work                             | Met            | `autoComplete` is set; nothing stops a paste                                                                                                                                              |
| 6.2.8    | It is compared as it was typed                                 | Met            | Better Auth hashes the whole of it, in one Unicode form, with scrypt                                                                                                                      |
| 6.3.1    | Guessing is held back as written                               | Met            | `common/rate-limiter.ts`, `auth/auth.config.ts`, `device/device.service.ts`; `test/onboarding/sign-up-limits.test.ts`, `test/device/pin.test.ts`                                          |
| 6.3.2    | No default accounts                                            | Met            | Only the local demo has any; `common/start-check.ts` refuses the values of the templates on a server                                                                                      |
| 6.4.1    | First passwords and codes are random and end soon              | Met            | `auth/tokens.ts`; 10 minutes for a code, 15 for a device, 7 days for an invitation; a reset PIN must be changed at once                                                                   |
| 6.4.2    | No secret questions                                            | Met            | None                                                                                                                                                                                      |
| 7.2.1    | Sessions are checked on the server                             | Met            | `auth/auth.guard.ts`, on every request                                                                                                                                                    |
| 7.2.2    | Session tokens are made anew each time                         | Met            | Better Auth; a device’s credential opens no session without a PIN                                                                                                                         |
| 7.2.3    | At least 128 random bits                                       | Met            | 32 characters of Better Auth’s secure generator; 32 bytes for a device                                                                                                                    |
| 7.2.4    | A new sign-in gives a new session and ends the one before      | Met            | `auth/auth.controller.ts`; `test/auth/sign-in.test.ts`                                                                                                                                    |
| 7.4.1    | A session that ended is of no use                              | Met            | The row is gone; the sync token of a device lives 10 minutes at most                                                                                                                      |
| 7.4.2    | All sessions end when somebody leaves                          | Met            | PLT-10, `test/staff/staff.test.ts`                                                                                                                                                        |
| 8.1.1    | Who may do what is written down                                | Met            | The matrix in `docs/PRD.md` (ROLE), `packages/domain/src/permissions.ts`                                                                                                                  |
| 8.2.1    | Functions only for who has the permission                      | Met            | The table below; `test/security/refusals.test.ts`                                                                                                                                         |
| 8.2.2    | Data only for whom it belongs to                               | Met            | RLS with `FORCE` on every table; `test/security/foreign-ids.test.ts`, `test/tenancy`                                                                                                      |
| 8.3.1    | It is the server that decides                                  | Met            | Guards and services; hiding a button is never the only check                                                                                                                              |
| 9.1.1    | Signed tokens are checked before they are read                 | Met            | PowerSync checks the sync token; the API checks the cookies                                                                                                                               |
| 9.1.2    | Only known algorithms                                          | Met            | EdDSA with one key, `sync/sync-keys.ts`, `infra/powersync/config.yaml`                                                                                                                    |
| 9.1.3    | Keys only from where we say                                    | Met            | `PS_JWKS_URI`, never an address in the token                                                                                                                                              |
| 9.2.1    | A token ends at its time                                       | Met            | 10 minutes                                                                                                                                                                                |
| 10.4.1–5 | Giving sign-ins to other apps (OAuth), 5 points                | Does not apply | We are no OAuth server                                                                                                                                                                    |
| 11.3.1   | No weak ways of encrypting                                     | Met            | None used                                                                                                                                                                                 |
| 11.3.2   | AES with GCM                                                   | Met            | `billing/secret-box.ts`, `providers/key-box.ts`: AES-256-GCM, bound to the row                                                                                                            |
| 11.4.1   | No weak hash functions                                         | Met            | scrypt, SHA-256, SHA-512. MD5 once, for the default of a staff number, which is no secret                                                                                                 |
| 12.1.1   | TLS 1.2 or newer                                               | Met            | What Traefik takes when nothing else is set. To look at on the real server                                                                                                                |
| 12.2.1   | TLS everywhere outside                                         | Met            | `infra/dokploy/check.mjs` refuses a host without it                                                                                                                                       |
| 12.2.2   | Certificates that browsers trust                               | Met            | Let’s Encrypt. To look at on the real server                                                                                                                                              |
| 13.4.1   | No `.git` on a server                                          | Met            | `.dockerignore`: only the name of the commit is read while the image is made                                                                                                              |
| 14.2.1   | No secrets in an address                                       | Met            | In headers and bodies. Two exceptions, on purpose: the link of an invitation, which works once, and links to files, which work for 5 minutes                                              |
| 14.3.1   | Nothing stays in the browser after signing out                 | Met            | The pages keep nothing of the business; `localStorage` has the ids of announcements put away. A station’s device keeps its records on purpose (DEV-05), and Android makes no copy of them |
| 15.1.1   | How soon a faulty package is replaced is written down          | Met            | "Packages" below                                                                                                                                                                          |
| 15.2.1   | And it is done                                                 | Met            | `pnpm audit:production` in CI                                                                                                                                                             |
| 15.3.1   | Only the fields somebody needs                                 | Met            | Columns are named, costs and bank lines only for who may see them; `test/staff/company-rights.test.ts`, `test/audit`                                                                      |

## Packages

- `pnpm audit:production` runs on every pull request. **A high or critical fault in what runs in production stops the merge**, so it is
  put right before anything else is merged. A moderate one is put right within 30 days, or has its reason here.
- One is set aside by its number in `package.json`: **GHSA-wp8c-jm64-5g84** (`parse5`). It comes with `jsdom`, which only the tests
  of pages load; the image of the API leaves both out.
- Moderate on 1 January 2027: `esbuild` and `minimatch`, in build tools and in the package that writes Excel files. They need a
  development server that is open to others, or a file pattern typed by a stranger. We have neither.

## Secrets

Gitleaks 8.30.1 over the **whole** history, with every branch and every pull request: no real secret. Its six hits were looked at one
by one: four keys that `.env.example` had for a PC, two of them no longer in it and the other two refused by a server at its start;
one name of a permission; and one made-up key in a test. No server has run yet, and each gets new keys (`docs/STAGING.md`).

## Who may call what

Made from the code by `pnpm --filter api security:table`. CI fails when the code and this table differ, so a new endpoint cannot be
missing here. An endpoint without a permission must have its reason in `apps/api/test/tenancy`.

**Proof**, in `apps/api/test/security` unless it says otherwise:

- **N** nobody without a session gets in, and **R** nor does any role that lacks the permission (`refusals.test.ts`).
- **B** another business gets nothing (`test/tenancy/routes.test.ts`), and **I** nor do its ids in any field (`foreign-ids.test.ts`).
- **F** a plan without the feature is refused (`refusals.test.ts`).
- **C** nobody but a platform admin gets in (`test/platform`).
- **P** open on purpose, on a list that a test holds to these (`refusals.test.ts`).

<!-- table:start -->

<!-- prettier-ignore-start -->

### Endpoints (299)

| Endpoint | Who may call it | Permission | Plan feature | Proof |
| --- | --- | --- | --- | --- |
| `ALL /auth/*path` | Anybody: signing in, by Better Auth; a session gives no permission by itself | – | – | B |
| `ALL /platform/auth/*path` | Anybody: Signing in to the platform console | – | – | P |
| `DELETE /billing/authorization` | Owner | `subscription.manage` | – | B, N, R, I |
| `GET /` | Anybody: Greeting for uptime checks; reads no data. | – | – | P |
| `GET /announcements` | Every member: for everyone signed in to the business (ADM-08) | – | – | B, N, I |
| `GET /audit-log` | Owner, Station manager, Accountant | `audit.log.view` | – | B, N, R, I |
| `GET /bank/accounts` | Owner, Accountant | `reports.company.view` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `GET /bank/lodgements` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `GET /bank/matches` | Owner, Accountant | `reports.company.view` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `GET /bank/statements` | Owner, Accountant | `reports.company.view` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `GET /billing` | Owner | `subscription.manage` | – | B, N, R, I |
| `GET /billing/invoices/:id/pdf` | Owner | `subscription.manage` | – | B, N, R, I |
| `GET /business-exports` | Owner | `company.settings.manage` | – | B, N, R, I |
| `GET /catalogue` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `GET /catalogue/:id` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `GET /catalogue/import/template` | Owner, Accountant of the whole business | `product.catalogue.manage`, whole business | – | B, N, R, I |
| `GET /catalogue/options` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `GET /deliveries` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `forecourt.shifts` | B, N, R, I, F |
| `GET /devices` | Owner, Station manager | `device.register` | – | B, N, R, I |
| `GET /documents` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `GET /entitlements` | Every member: the app shows what the plan has (BIL-08) | – | – | B, N, I |
| `GET /expenses` | Owner, Station manager, Pump attendant, Mart cashier, Storekeeper, Accountant | `expense.request` | `forecourt.shifts` or `mart.pos` | B, N, I, F |
| `GET /expenses/categories` | Owner, Station manager, Pump attendant, Mart cashier, Storekeeper, Accountant | `expense.request` | `forecourt.shifts` or `mart.pos` | B, N, I, F |
| `GET /expenses/settings` | Owner, Station manager, Pump attendant, Mart cashier, Storekeeper, Accountant | `expense.request` | `forecourt.shifts` or `mart.pos` | B, N, I, F |
| `GET /expenses/settings/:stationId/approvers` | Owner | `company.settings.manage` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `GET /legal/:document` | Anybody: NFR-08: sends a phone to the privacy notice and the terms on the web; reads no data. | – | – | P |
| `GET /mart/adjustment-limit` | Owner, Station manager, Accountant | `stock.adjustment.approve` | `mart.pos` | B, N, R, I, F |
| `GET /mart/goods-receipts` | Owner, Station manager, Storekeeper | `goods.receive` | `mart.pos` | B, N, R, I, F |
| `GET /mart/goods-receipts/:id` | Owner, Station manager, Storekeeper | `goods.receive` | `mart.pos` | B, N, R, I, F |
| `GET /mart/goods-receipts/recent` | Owner, Station manager, Storekeeper | `goods.receive` | `mart.pos` | B, N, R, I, F |
| `GET /mart/goods-receipts/to-approve` | Owner, Station manager, Accountant | `stock.adjustment.approve` | `mart.pos` | B, N, R, I, F |
| `GET /mart/near-expiry` | Owner, Station manager, Storekeeper, Accountant | `purchase.order.create` | `mart.pos` | B, N, R, I, F |
| `GET /mart/promotions` | Owner, Station manager, Accountant | `station.setup` | `mart.pos` | B, N, R, I, F |
| `GET /mart/purchase-orders` | Owner, Station manager, Storekeeper, Accountant | `purchase.order.create` | `mart.pos` | B, N, R, I, F |
| `GET /mart/purchase-orders/:id` | Owner, Station manager, Storekeeper, Accountant | `purchase.order.create` | `mart.pos` | B, N, R, I, F |
| `GET /mart/purchase-orders/:id/pdf` | Owner, Station manager, Storekeeper, Accountant | `purchase.order.create` | `mart.pos` | B, N, R, I, F |
| `GET /mart/quick-keys` | Owner, Station manager, Accountant | `station.setup` | `mart.pos` | B, N, R, I, F |
| `GET /mart/receipts` | Owner, Station manager, Mart cashier | `mart.return` | `mart.pos` | B, N, R, I, F |
| `GET /mart/reorder` | Owner, Station manager, Storekeeper, Accountant | `purchase.order.create` | `mart.pos` | B, N, R, I, F |
| `GET /mart/settings` | Every member: every member may read them, as /settings; changing them needs a permission | – | `mart.pos` | B, N, I, F |
| `GET /mart/stock` | Owner, Station manager, Storekeeper, Accountant | `purchase.order.create` | `mart.pos` | B, N, R, I, F |
| `GET /mart/stock-alert-settings` | Every member: every member may read them, as /settings | – | `mart.pos` | B, N, I, F |
| `GET /mart/stock-counts` | Owner, Station manager, Storekeeper | `stock.count` | `mart.pos` | B, N, R, I, F |
| `GET /mart/stock-counts/:id` | Owner, Station manager, Storekeeper | `stock.count` | `mart.pos` | B, N, R, I, F |
| `GET /mart/stock-counts/:id/review` | Owner, Station manager, Accountant | `stock.adjustment.approve` | `mart.pos` | B, N, R, I, F |
| `GET /mart/stock-counts/categories` | Owner, Station manager, Storekeeper | `stock.count` | `mart.pos` | B, N, R, I, F |
| `GET /mart/stock-counts/to-approve` | Owner, Station manager, Accountant | `stock.adjustment.approve` | `mart.pos` | B, N, R, I, F |
| `GET /mart/stock-items` | Owner, Station manager, Storekeeper, Accountant | `purchase.order.create` | `mart.pos` | B, N, R, I, F |
| `GET /mart/stock/:productId/movements` | Owner, Station manager, Storekeeper, Accountant | `purchase.order.create` | `mart.pos` | B, N, R, I, F |
| `GET /mart/supplier-balances` | Owner, Accountant of the whole business | `supplier.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `GET /mart/suppliers` | Owner, Station manager, Storekeeper, Accountant | `purchase.order.create` | `mart.pos` | B, N, R, I, F |
| `GET /mart/suppliers/:id/prices` | Owner, Accountant of the whole business | `supplier.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `GET /mart/suppliers/:id/receipts-to-invoice` | Owner, Accountant of the whole business | `supplier.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `GET /mart/suppliers/:id/statement` | Owner, Accountant of the whole business | `supplier.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `GET /mart/tills` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `mart.pos` | B, N, R, I, F |
| `GET /mart/tills/:tillId` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `mart.pos` | B, N, R, I, F |
| `GET /mart/transfers` | Owner, Station manager, Storekeeper | `stock.transfer` | `mart.pos` | B, N, R, I, F |
| `GET /mart/transfers/:id` | Owner, Station manager, Storekeeper | `stock.transfer` | `mart.pos` | B, N, R, I, F |
| `GET /mart/transfers/destinations` | Owner, Station manager, Storekeeper | `stock.transfer` | `mart.pos` | B, N, R, I, F |
| `GET /mart/valuation` | Owner, Accountant | `supplier.manage` | `mart.pos` | B, N, R, I, F |
| `GET /mart/write-offs` | Owner, Station manager, Storekeeper | `stock.writeoff.request` | `mart.pos` | B, N, R, I, F |
| `GET /mart/write-offs/:id` | Owner, Station manager, Storekeeper | `stock.writeoff.request` | `mart.pos` | B, N, R, I, F |
| `GET /mart/write-offs/:id/review` | Owner, Station manager, Accountant | `stock.adjustment.approve` | `mart.pos` | B, N, R, I, F |
| `GET /mart/write-offs/to-approve` | Owner, Station manager, Accountant | `stock.adjustment.approve` | `mart.pos` | B, N, R, I, F |
| `GET /me` | Every member: the caller’s own account | – | – | B, N, I |
| `GET /me/contact` | Every member: the caller’s own number | – | – | B, N, I |
| `GET /notifications` | Every member: the caller’s own inbox (NOT-01) | – | – | B, N, I |
| `GET /notifications/preferences` | Every member: the caller’s own choices | – | – | B, N, I |
| `GET /notifications/push` | Every member: the caller’s own browser | – | – | B, N, I |
| `GET /nozzles/:id/meter-resets` | Owner, Station manager, Accountant | `station.setup` | `forecourt.shifts` | B, N, R, I, F |
| `GET /overview` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `forecourt.shifts` | B, N, R, I, F |
| `GET /overview/shifts/:shiftId` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `forecourt.shifts` | B, N, R, I, F |
| `GET /overview/trend` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `forecourt.shifts` | B, N, R, I, F |
| `GET /platform/addons` | A platform admin with a second factor | – | – | C, N |
| `GET /platform/announcements` | A platform admin with a second factor | – | – | C, N |
| `GET /platform/contacts` | A platform admin with a second factor | – | – | C, N |
| `GET /platform/licences` | A platform admin with a second factor | – | – | C, N |
| `GET /platform/licences/:id/file` | A platform admin with a second factor | – | – | C, N |
| `GET /platform/log` | A platform admin with a second factor | – | – | C, N |
| `GET /platform/me` | Anybody: Answers a platform admin about themself | – | – | P |
| `GET /platform/metrics` | A platform admin with a second factor | – | – | C, N |
| `GET /platform/plans` | A platform admin with a second factor | – | – | C, N |
| `GET /platform/privacy-requests` | A platform admin with a second factor | – | – | C, N |
| `GET /platform/settings` | A platform admin with a second factor | – | – | C, N |
| `GET /platform/settings/providers` | A platform admin with a second factor | – | – | C, N |
| `GET /platform/tenants` | A platform admin with a second factor | – | – | C, N |
| `GET /platform/tenants/:id` | A platform admin with a second factor | – | – | C, N |
| `GET /prices` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `GET /prices/history` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `GET /products` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `GET /reports` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | – | B, N, R, I |
| `GET /reports/:key` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | – | B, N, R, I |
| `GET /reports/:key/export` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | – | B, N, R, I |
| `GET /reports/exports/:id` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | – | B, N, R, I |
| `GET /reports/exports/:id/file` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | – | B, N, R, I |
| `GET /sample` | Owner | `company.settings.manage` | – | B, N, R, I |
| `GET /settings` | Every member: every member may read them (PLT-14); changing them needs a permission | – | – | B, N, I |
| `GET /settings/daily-summary` | Owner | `company.settings.manage` | – | B, N, R, I |
| `GET /setup/progress` | Owner | `company.settings.manage` | – | B, N, R, I |
| `GET /shifts/:shiftId/sales` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `forecourt.shifts` | B, N, R, I, F |
| `GET /shifts/approvals` | Owner, Station manager | `shift.variance.approve.tier1` | `forecourt.shifts` | B, N, R, I, F |
| `GET /shifts/reports` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `forecourt.shifts` | B, N, R, I, F |
| `GET /sign-up` | Anybody: ADM-05: the length of the trial, which the sign-up page promises to everybody. | – | – | P |
| `GET /staff` | Owner, Station manager | `staff.edit` | – | B, N, R, I |
| `GET /staff/invitations` | Owner, Station manager | `staff.invite` | – | B, N, R, I |
| `GET /stations` | Every member: names only, of the stations of the caller’s own roles | – | – | B, N, I |
| `GET /stations/:id` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `GET /stations/:id/licence` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `GET /stations/details` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `GET /stock-record-layout` | Owner | `company.settings.manage` | – | B, N, R, I |
| `GET /support/grants` | Owner | `company.settings.manage` | – | B, N, R, I |
| `GET /sync/attention` | Owner, Station manager | `sync.attention.view` | – | B, N, R, I |
| `GET /sync/attention/summary` | Owner, Station manager | `sync.attention.view` | – | B, N, R, I |
| `GET /sync/jwks` | Anybody: The public half of the sync signing key, for the PowerSync service (DEV-02). | – | – | P |
| `GET /sync/pin-approvals` | Every member: the caller’s own approvals (SHF-06, POS-09) | – | – | B, N, I |
| `GET /transfers/targets` | Owner, Station manager, Storekeeper | `delivery.receive` | `forecourt.shifts` | B, N, R, I, F |
| `GET /wet-stock/reconciliation` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `forecourt.shifts` | B, N, R, I, F |
| `GET /wet-stock/today` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `forecourt.shifts` | B, N, R, I, F |
| `GET /wet-stock/tolerances` | Owner | `company.settings.manage` | `forecourt.shifts` | B, N, R, I, F |
| `GET /wet-stock/trend` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | `forecourt.shifts` | B, N, R, I, F |
| `PATCH /bank/accounts/:id` | Owner, Accountant of the whole business | `reports.company.view`, whole business | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `PATCH /catalogue/:id` | Owner, Accountant of the whole business | `product.catalogue.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `PATCH /catalogue/categories/:id` | Owner, Accountant of the whole business | `product.catalogue.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `PATCH /catalogue/custom-fields/:id` | Owner, Accountant of the whole business | `product.catalogue.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `PATCH /expenses/categories/:categoryId` | Owner | `company.settings.manage` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `PATCH /mart/settings` | Owner | `company.settings.manage` | `mart.pos` | B, N, R, I, F |
| `PATCH /mart/stock-alert-settings` | Owner | `company.settings.manage` | `mart.pos` | B, N, R, I, F |
| `PATCH /nozzles/:id` | Owner, Station manager, Accountant | `station.setup` | `forecourt.shifts` | B, N, R, I, F |
| `PATCH /platform/addons/:id` | A platform admin with a second factor | – | – | C, N |
| `PATCH /platform/plans/:id` | A platform admin with a second factor | – | – | C, N |
| `PATCH /products/:id` | Owner, Accountant of the whole business | `product.catalogue.manage`, whole business | `forecourt.shifts` | B, N, R, I, F |
| `PATCH /pumps/:id` | Owner, Station manager, Accountant | `station.setup` | `forecourt.shifts` | B, N, R, I, F |
| `PATCH /settings` | Owner | `company.settings.manage` | – | B, N, R, I |
| `PATCH /stations/:id` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `PATCH /tanks/:id` | Owner, Station manager, Accountant | `station.setup` | `forecourt.shifts` | B, N, R, I, F |
| `POST /bank/accounts` | Owner, Accountant of the whole business | `reports.company.view`, whole business | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `POST /bank/lodgements` | Owner, Accountant | `reports.company.view` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `POST /bank/lodgements/:id/reversal` | Owner, Accountant | `reports.company.view` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `POST /bank/matches` | Owner, Accountant | `reports.company.view` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `POST /bank/matches/:id/undo` | Owner, Accountant | `reports.company.view` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `POST /bank/statements` | Owner, Accountant | `reports.company.view` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `POST /bank/statements/:id/reversal` | Owner, Accountant | `reports.company.view` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `POST /bank/statements/preview` | Owner, Accountant | `reports.company.view` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `POST /billing/addons` | Owner | `subscription.manage` | – | B, N, R, I |
| `POST /billing/addons/cancel` | Owner | `subscription.manage` | – | B, N, R, I |
| `POST /billing/addons/quote` | Owner | `subscription.manage` | – | B, N, R, I |
| `POST /billing/cancel` | Owner | `subscription.manage` | – | B, N, R, I |
| `POST /billing/pay` | Owner | `subscription.manage` | – | B, N, R, I |
| `POST /billing/paystack/webhook` | Anybody: Paystack calls it; only its signature over the raw body lets anything in (BIL-04). | – | – | P |
| `POST /billing/plan` | Owner | `subscription.manage` | – | B, N, R, I |
| `POST /billing/quote` | Owner | `subscription.manage` | – | B, N, R, I |
| `POST /billing/returned` | Owner | `subscription.manage` | – | B, N, R, I |
| `POST /business-exports` | Owner | `company.settings.manage` | – | B, N, R, I |
| `POST /business-exports/:id/file` | Owner | `company.settings.manage` | – | B, N, R, I |
| `POST /catalogue` | Owner, Accountant of the whole business | `product.catalogue.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `POST /catalogue/categories` | Owner, Accountant of the whole business | `product.catalogue.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `POST /catalogue/categories/starter` | Owner, Accountant of the whole business | `product.catalogue.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `POST /catalogue/custom-fields` | Owner, Accountant of the whole business | `product.catalogue.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `POST /catalogue/import` | Owner, Accountant of the whole business | `product.catalogue.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `POST /catalogue/import/check` | Owner, Accountant of the whole business | `product.catalogue.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `POST /deliveries/:deliveryId/costs` | Owner, Accountant | `supplier.manage` | `forecourt.shifts` | B, N, R, I, F |
| `POST /deliveries/claims/:claimId/decision` | Owner, Accountant | `supplier.manage` | `forecourt.shifts` | B, N, R, I, F |
| `POST /device/change-pin` | Every member: the caller’s own PIN (PLT-06) | – | – | B, N, I |
| `POST /device/register` | Anybody: the one-time code is the proof (DEV-01) | – | – | B |
| `POST /device/sign-in` | Anybody: the device credential and the PIN are the proof (PLT-05) | – | – | B |
| `POST /devices/:id/revoke` | Owner, Station manager | `device.revoke` | – | B, N, R, I |
| `POST /devices/registration-codes` | Owner, Station manager | `device.register` | – | B, N, R, I |
| `POST /documents/stored` | Owner, Station manager, Pump attendant | `shift.open` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `POST /documents/uploads` | Owner, Station manager, Pump attendant | `shift.open` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `POST /expenses` | Owner, Station manager, Pump attendant, Mart cashier, Storekeeper, Accountant | `expense.request` | `forecourt.shifts` or `mart.pos` | B, N, I, F |
| `POST /expenses/:expenseId/decision` | Owner, Station manager, Pump attendant, Mart cashier, Storekeeper, Accountant | `expense.request` | `forecourt.shifts` or `mart.pos` | B, N, I, F |
| `POST /expenses/categories` | Owner | `company.settings.manage` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `POST /invitations/accept` | Anybody: the emailed token is the proof (PLT-04) | – | – | B |
| `POST /invitations/redeem-code` | Anybody: the device credential and the code are the proof (PLT-04) | – | – | B |
| `POST /mart/goods-receipts` | Owner, Station manager, Storekeeper | `goods.receive` | `mart.pos` | B, N, R, I, F |
| `POST /mart/goods-receipts/:id/decide` | Owner, Station manager, Accountant | `stock.adjustment.approve` | `mart.pos` | B, N, R, I, F |
| `POST /mart/goods-receipts/:id/reverse` | Owner, Station manager, Accountant | `stock.adjustment.approve` | `mart.pos` | B, N, R, I, F |
| `POST /mart/promotions` | Owner | `price.set` | `mart.pos` | B, N, R, I, F |
| `POST /mart/promotions/:promotionId/stop` | Owner | `price.set` | `mart.pos` | B, N, R, I, F |
| `POST /mart/purchase-orders` | Owner, Station manager, Storekeeper, Accountant | `purchase.order.create` | `mart.pos` | B, N, R, I, F |
| `POST /mart/purchase-orders/:id/cancel` | Owner, Station manager, Storekeeper, Accountant | `purchase.order.create` | `mart.pos` | B, N, R, I, F |
| `POST /mart/purchase-orders/:id/send` | Owner, Station manager, Storekeeper, Accountant | `purchase.order.create` | `mart.pos` | B, N, R, I, F |
| `POST /mart/stock-counts` | Owner, Station manager, Storekeeper | `stock.count` | `mart.pos` | B, N, R, I, F |
| `POST /mart/stock-counts/:id/cancel` | Owner, Station manager, Storekeeper | `stock.count` | `mart.pos` | B, N, R, I, F |
| `POST /mart/stock-counts/:id/decide` | Owner, Station manager, Accountant | `stock.adjustment.approve` | `mart.pos` | B, N, R, I, F |
| `POST /mart/stock-counts/:id/entries` | Owner, Station manager, Storekeeper | `stock.count` | `mart.pos` | B, N, R, I, F |
| `POST /mart/stock-counts/:id/submit` | Owner, Station manager, Storekeeper | `stock.count` | `mart.pos` | B, N, R, I, F |
| `POST /mart/supplier-invoices/:id/void` | Owner, Accountant of the whole business | `supplier.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `POST /mart/supplier-payments/:id/reverse` | Owner, Accountant of the whole business | `supplier.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `POST /mart/suppliers` | Owner, Accountant of the whole business | `supplier.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `POST /mart/suppliers/:id/archive` | Owner, Accountant of the whole business | `supplier.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `POST /mart/suppliers/:id/invoices` | Owner, Accountant of the whole business | `supplier.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `POST /mart/suppliers/:id/payments` | Owner, Accountant of the whole business | `supplier.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `POST /mart/tills/:tillId/decision` | Owner, Station manager | `shift.variance.approve.tier1` | `mart.pos` | B, N, R, I, F |
| `POST /mart/tills/:tillId/terminals` | Owner, Station manager, Mart cashier | `till.close` | `mart.pos` | B, N, R, I, F |
| `POST /mart/transfers` | Owner, Station manager, Storekeeper | `stock.transfer` | `mart.pos` | B, N, R, I, F |
| `POST /mart/transfers/:id/arrival` | Owner, Station manager, Storekeeper | `stock.transfer` | `mart.pos` | B, N, R, I, F |
| `POST /mart/transfers/:id/take-back` | Owner, Station manager, Storekeeper | `stock.transfer` | `mart.pos` | B, N, R, I, F |
| `POST /mart/write-offs` | Owner, Station manager, Storekeeper | `stock.writeoff.request` | `mart.pos` | B, N, R, I, F |
| `POST /mart/write-offs/:id/decide` | Owner, Station manager, Accountant | `stock.adjustment.approve` | `mart.pos` | B, N, R, I, F |
| `POST /me/contact/put-away` | Every member: the caller’s own reminder | – | – | B, N, I |
| `POST /meter-resets/photo-upload` | Owner, Station manager, Accountant | `station.setup` | `forecourt.shifts` | B, N, R, I, F |
| `POST /notifications/push` | Every member: the caller’s own browser | – | – | B, N, I |
| `POST /notifications/push/off` | Every member: the caller’s own browser | – | – | B, N, I |
| `POST /notifications/read` | Every member: the caller’s own inbox | – | – | B, N, I |
| `POST /nozzles/:id/meter-resets` | Owner, Station manager, Accountant | `station.setup` | `forecourt.shifts` | B, N, R, I, F |
| `POST /platform/addons` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/addons/:id/versions` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/addons/:id/versions/preview` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/ai-cap` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/ai-cap/preview` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/announcements` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/announcements/:id/stop` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/contacts/export` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/coupons` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/coupons/:id/end` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/licences/:id/decision` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/plan-moves` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/plan-moves/preview` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/plans` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/plans/:id/versions` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/plans/:id/versions/preview` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/privacy-requests` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/privacy-requests/:id/answer` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/settings/min-app-versions` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/settings/providers/email/back` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/settings/providers/email/test` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/settings/providers/paystack/back` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/settings/providers/paystack/check` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/settings/vat-rates` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/tenants/:id/coupon` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/tenants/:id/overrides` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/tenants/:id/overrides/:overrideId/end` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/tenants/:id/support` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/tenants/:id/suspension` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/tenants/:id/transfers/:billId` | A platform admin with a second factor | – | – | C, N |
| `POST /platform/tenants/:id/trial` | A platform admin with a second factor | – | – | C, N |
| `POST /prices` | Owner | `price.set` | – | B, N, R, I |
| `POST /prices/:id/cancel` | Owner, Station manager | `price.station.end` | – | B, N, R, I |
| `POST /prices/return-to-company` | Owner, Station manager | `price.station.end` | – | B, N, R, I |
| `POST /products` | Owner, Accountant of the whole business | `product.catalogue.manage`, whole business | `forecourt.shifts` | B, N, R, I, F |
| `POST /pumps/:id/nozzles` | Owner, Station manager, Accountant | `station.setup` | `forecourt.shifts` | B, N, R, I, F |
| `POST /pumps/:id/service` | Owner, Station manager | `pump.service.set` | `forecourt.shifts` | B, N, R, I, F |
| `POST /reports/:key/exports` | Owner, Station manager, Storekeeper, Accountant | `reports.station.view` | – | B, N, R, I |
| `POST /sample` | Owner | `company.settings.manage` | – | B, N, R, I |
| `POST /sample/removal` | Owner | `company.settings.manage` | – | B, N, R, I |
| `POST /settings/logo` | Owner | `company.settings.manage` | – | B, N, R, I |
| `POST /settings/logo-upload` | Owner | `company.settings.manage` | – | B, N, R, I |
| `POST /setup/dismiss` | Owner | `company.settings.manage` | – | B, N, R, I |
| `POST /shifts/:shiftId/corrections` | Owner, Station manager, Pump attendant | `shift.close` | `forecourt.shifts` | B, N, R, I, F |
| `POST /shifts/:shiftId/reopen` | Owner | `shift.reopen` | `forecourt.shifts` | B, N, R, I, F |
| `POST /shifts/approvals/:declarationId/decision` | Owner, Station manager | `shift.variance.approve.tier1` | `forecourt.shifts` | B, N, R, I, F |
| `POST /shifts/terminal-totals` | Owner, Station manager, Pump attendant | `shift.close` | `forecourt.shifts` | B, N, R, I, F |
| `POST /sign-up` | Anybody: ONB-01: before any account or business exists; answers only an id and a time. | – | – | P |
| `POST /sign-up/resend` | Anybody: ONB-01: sends the waiting sign-up another code; answers only its id and a time. | – | – | P |
| `POST /sign-up/verify` | Anybody: ONB-02: makes a new business for the proven address; answers only its id. | – | – | P |
| `POST /staff/:membershipId/deactivate` | Owner, Station manager | `staff.edit` | – | B, N, R, I |
| `POST /staff/:membershipId/pin/reset` | Owner, Station manager | `staff.edit` | – | B, N, R, I |
| `POST /staff/:membershipId/pin/unlock` | Owner, Station manager | `staff.edit` | – | B, N, R, I |
| `POST /staff/:membershipId/reactivate` | Owner, Station manager | `staff.edit` | – | B, N, R, I |
| `POST /staff/:membershipId/roles` | Owner, Station manager | `staff.edit` | – | B, N, R, I |
| `POST /staff/:membershipId/roles/:assignmentId/revoke` | Owner, Station manager | `staff.edit` | – | B, N, R, I |
| `POST /staff/invitations` | Owner, Station manager | `staff.invite` | – | B, N, R, I |
| `POST /staff/invitations/:id/revoke` | Owner, Station manager | `staff.invite` | – | B, N, R, I |
| `POST /stations` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `POST /stations/:id/licence` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `POST /stations/:id/licence/upload` | Owner, Station manager, Accountant | `station.setup` | – | B, N, R, I |
| `POST /stations/:id/pumps` | Owner, Station manager, Accountant | `station.setup` | `forecourt.shifts` | B, N, R, I, F |
| `POST /stations/:id/tanks` | Owner, Station manager, Accountant | `station.setup` | `forecourt.shifts` | B, N, R, I, F |
| `POST /support/grants` | Owner | `company.settings.manage` | – | B, N, R, I |
| `POST /support/grants/:id/end` | Owner | `company.settings.manage` | – | B, N, R, I |
| `POST /support/leave` | Anybody: Forgets a cookie of this browser; it reads and changes nothing | – | – | P |
| `POST /support/page-views` | Every member: support access alone; the route refuses everyone else (ADM-06) | – | – | B, N, I |
| `POST /sync/attention/:id/approve` | Owner, Station manager | `sync.attention.decide` | – | B, N, R, I |
| `POST /sync/attention/:id/refuse` | Owner, Station manager | `sync.attention.decide` | – | B, N, R, I |
| `POST /sync/attention/dealt` | Owner, Station manager | `sync.attention.decide` | – | B, N, R, I |
| `POST /sync/decisions` | Every member: what managers decided about this device’s own changes (DEV-09) | – | – | B, N, I |
| `POST /sync/pin-approvals/:id/not-me` | Every member: the caller’s own approvals (SHF-06, POS-09) | – | – | B, N, I |
| `POST /sync/token` | Every member: any device session; the token holds its own station alone (DEV-08) | – | – | B, N, I |
| `POST /sync/upload` | Every member: each record’s handler names the permission, checked per record (DEV-03) | – | – | B, N, I |
| `POST /wet-stock/tolerances` | Owner | `company.settings.manage` | `forecourt.shifts` | B, N, R, I, F |
| `PUT /bank/lodgements/start` | Owner | `company.settings.manage` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `PUT /expenses/settings/:stationId` | Owner | `company.settings.manage` | `forecourt.shifts` or `mart.pos` | B, N, R, I, F |
| `PUT /mart/adjustment-limit` | Owner | `company.settings.manage` | `mart.pos` | B, N, R, I, F |
| `PUT /mart/quick-keys` | Owner, Station manager, Accountant | `station.setup` | `mart.pos` | B, N, R, I, F |
| `PUT /mart/suppliers/:id` | Owner, Accountant of the whole business | `supplier.manage`, whole business | `mart.pos` | B, N, R, I, F |
| `PUT /me/contact` | Every member: the caller’s own number | – | – | B, N, I |
| `PUT /notifications/preferences` | Every member: the caller’s own choices | – | – | B, N, I |
| `PUT /platform/addons/order` | A platform admin with a second factor | – | – | C, N |
| `PUT /platform/plans/order` | A platform admin with a second factor | – | – | C, N |
| `PUT /platform/settings/company` | A platform admin with a second factor | – | – | C, N |
| `PUT /platform/settings/providers/email` | A platform admin with a second factor | – | – | C, N |
| `PUT /platform/settings/providers/paystack` | A platform admin with a second factor | – | – | C, N |
| `PUT /platform/settings/sign-up-emails` | A platform admin with a second factor | – | – | C, N |
| `PUT /platform/settings/trial` | A platform admin with a second factor | – | – | C, N |
| `PUT /settings/daily-summary` | Owner | `company.settings.manage` | – | B, N, R, I |
| `PUT /staff/:membershipId/contact` | Owner | `company.settings.manage` | – | B, N, R, I |
| `PUT /stock-record-layout` | Owner | `company.settings.manage` | – | B, N, R, I |
| `PUT /tanks/:id/calibration` | Owner, Station manager, Accountant | `station.setup` | `forecourt.shifts` | B, N, R, I, F |

### Tables a device uploads to (31)

Through `POST /sync/upload`. The permission is checked for the person who made the record, as they were then.

| Table | Whose records | Permission | Plan feature | Proof |
| --- | --- | --- | --- | --- |
| `barcode_links` | Owner, Accountant | `product.catalogue.manage` | `mart.pos` | I, R, F |
| `deliveries` | Owner, Station manager, Storekeeper | `delivery.receive` | `forecourt.shifts` | I, R, F |
| `dips` | Owner, Station manager, Storekeeper | `tank.dip.record` | `forecourt.shifts` | I, R, F |
| `expense_decisions` | Owner, Station manager, Pump attendant, Mart cashier, Storekeeper, Accountant | `expense.request` | `forecourt.shifts` or `mart.pos` | I, F |
| `expenses` | Owner, Station manager, Pump attendant, Mart cashier, Storekeeper, Accountant | `expense.request` | `forecourt.shifts` or `mart.pos` | I, F |
| `fuel_sale_voids` | Owner, Station manager, Pump attendant | `fuel.sale.record` | `forecourt.shifts` | I, R, F |
| `fuel_sales` | Owner, Station manager, Pump attendant | `fuel.sale.record` | `forecourt.shifts` | I, R, F |
| `goods_receipts` | Owner, Station manager, Storekeeper | `goods.receive` | `mart.pos` | I, R, F |
| `mart_returns` | Owner, Station manager, Mart cashier | `mart.return` | `mart.pos` | I, R, F |
| `mart_sale_voids` | Any role at the station, about themself | –, or the one of its till | `mart.pos` | I, F |
| `mart_sales` | Any role at the station, about themself | –, or the one of its till | `mart.pos` | I, F |
| `notification_reads` | Any role at the station, about themself | – | – | I |
| `pump_service_events` | Owner, Station manager | `pump.service.set` | `forecourt.shifts` | I, R, F |
| `pump_tests` | Owner, Station manager, Storekeeper | `pump.test.record` | `forecourt.shifts` | I, R, F |
| `receipt_emails` | Owner, Station manager, Mart cashier | `mart.sale.record` | `mart.pos` | I, R, F |
| `shift_closings` | Owner, Station manager, Pump attendant | `shift.close` | `forecourt.shifts` | I, R, F |
| `shift_decisions` | Owner, Station manager | `shift.variance.approve.tier1` | `forecourt.shifts` | I, R, F |
| `shift_declarations` | Owner, Station manager, Pump attendant | `shift.close` | `forecourt.shifts` | I, R, F |
| `shift_price_readings` | Owner, Station manager, Pump attendant | `shift.close` | `forecourt.shifts` | I, R, F |
| `shifts` | Owner, Station manager, Pump attendant | `shift.open` | `forecourt.shifts` | I, R, F |
| `stock_count_entries` | Owner, Station manager, Storekeeper | `stock.count` | `mart.pos` | I, R, F |
| `stock_drum_openings` | Owner, Station manager, Storekeeper | `stock.count` | `mart.pos` | I, R, F |
| `stock_transfer_arrivals` | Owner, Station manager, Storekeeper | `stock.transfer` | `mart.pos` | I, R, F |
| `stock_transfers` | Owner, Station manager, Storekeeper | `stock.transfer` | `mart.pos` | I, R, F |
| `stock_write_offs` | Owner, Station manager, Storekeeper | `stock.writeoff.request` | `mart.pos` | I, R, F |
| `tank_transfer_arrivals` | Owner, Station manager, Storekeeper | `delivery.receive` | `forecourt.shifts` | I, R, F |
| `tank_transfers` | Owner, Station manager, Storekeeper | `delivery.receive` | `forecourt.shifts` | I, R, F |
| `terminal_totals` | Owner, Station manager, Pump attendant | `shift.close` | `forecourt.shifts` | I, R, F |
| `till_closings` | Owner, Station manager, Mart cashier | `till.close` | `mart.pos` | I, R, F |
| `till_decisions` | Owner, Station manager | `shift.variance.approve.tier1` | `mart.pos` | I, R, F |
| `till_sessions` | Any role at the station, about themself | –, or the one of its till | `mart.pos` | I, F |

### Jobs (11)

| Job | What it does | Who starts it, and what it sees | Proof |
| --- | --- | --- | --- |
| `JobRunner deliver` | Sends the push messages and emails that wait | the API or the job before it, for one business; runs inside `withTenant` | `notifications/notifications.test.ts` |
| `JobRunner receipts` | Asks Expo what became of its messages | the API or the job before it, for one business; runs inside `withTenant` | `notifications/notifications.test.ts` |
| `JobRunner check` | Looks for shifts open too long | the API or the job before it, for one business; runs inside `withTenant` | `notifications/notifications.test.ts` |
| `JobRunner tanks` | Looks at tanks, devices, stock and the daily summary | the API or the job before it, for one business; runs inside `withTenant` | `notifications/tank-alerts.test.ts` |
| `ReceiptEmailRunner` | Emails a receipt to the address typed at the till | the API or the job before it, for one business; runs inside `withTenant` | `mart/till-receipts.test.ts` |
| `PurchaseOrderEmailRunner` | Emails a purchase order to its supplier | the API or the job before it, for one business; runs inside `withTenant` | `mart/purchase-orders.test.ts` |
| `ReportExportRunner` | Makes a large report’s file, and takes it away after its time | the API or the job before it, for one business; runs inside `withTenant`, as the person who asked | `reports/report-exports.test.ts` |
| `BusinessExportRunner` | Makes the file with all records of a business, and takes it away after its time | the API or the job before it, for one business; runs inside `withTenant`, asked by somebody who must still be an owner | `business-export/business-export.test.ts` |
| `BillingWorker` | Charges subscriptions that are due and sends their emails | the clock; takes its turn from a table of names and dates, then `withTenant` for each | `billing/billing.test.ts` |
| `FirstStepsWorker` | Counts the first steps of new businesses, without names | the clock; takes its turn from a table of names and dates, then `withTenant` for each | `onboarding/first-steps.test.ts` |
| `SampleEraserWorker` | Erases sample businesses whose owner asked for it, and nothing else | the clock; its own database role, which can touch samples alone | `onboarding/sample.test.ts` |

### Messages over the WebSocket (2)

| Message | What it says | Who hears it | Proof |
| --- | --- | --- | --- |
| `changed` | Says that something was recorded in the business, not what nor where; at most once in two seconds | every signed-in member, from our own page, in that active business; at most 30 minutes, then asked again | `notifications/notifications.test.ts` |
| `inbox` | Says that the person’s inbox changed, and no more | a signed-in member, from our own page, in their active business; at most 30 minutes, then asked again | `notifications/notifications.test.ts` |

<!-- prettier-ignore-end -->

<!-- table:end -->
