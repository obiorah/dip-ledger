# ADR 0031: the platform console has its own admins, its own sign-in and its own database role

Date: 1 Jan 2027. Status: accepted (direction given by the CTO in the P1.8 prompt). Serves ADM-01 to ADM-04, ADM-09,
ADM-11, ONB-06 and NFR-09.

## Decision

The people who run Dip Ledger are not users of any business, and a business's people are never platform admins. The console
(`apps/admin`) has separate accounts, sessions, cookie and audit log. It reads through a database role of its own that can
see what ADM-03 names and no transaction of a business.

## The role `app_console`

`db:migrate` makes it when `DATABASE_CONSOLE_URL` is set. It is no superuser, has no BYPASSRLS, owns nothing and belongs to
no other role. The API refuses to start on a console URL of another kind of role.

| It can                                                      | On                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| read named columns                                          | `tenants`, `subscriptions`, `subscription_addons`, `stations`, `memberships`, `role_assignments`, `devices`, `billing_bills`, `billing_payments`, `billing_invoices`, `billing_coupons`, `station_licences`, `tenant_overrides`, and `id`, `name`, `email`, `phone`, `whatsapp` of `users`, and who said yes to offers and when from `marketing_answers` |
| count rows, and nothing else (only `tenant_id` is readable) | `shifts`, `fuel_sales`, `mart_sales`                                                                                                                                                                                                                                                                                                                     |
| see when something last happened, not what                  | `audit_log` (`tenant_id`, `server_at`)                                                                                                                                                                                                                                                                                                                   |
| read and write                                              | the console's own accounts and sessions                                                                                                                                                                                                                                                                                                                  |
| read and add                                                | `platform_admin_log`, `vat_rates`, `min_app_versions`; it can also change `platform_settings`                                                                                                                                                                                                                                                            |
| read                                                        | the plan, add-on and coupon tables                                                                                                                                                                                                                                                                                                                       |

It writes nothing in any table of a business, but for the time the worker looks at it next (`billing_schedule.next_at`).
ADR 0033 lets it add plans, versions and coupons, rename, order and retire plans, and end a coupon. Row-level security stays forced: each readable table has a `console_read`
policy for this role alone, and column grants decide what of a row it sees. So `SELECT *` on a business's table fails.

The list is `CONSOLE_READS` in `packages/db/src/rls-check.ts`. CI compares it with what the database grants, in both
directions, so a migration cannot widen it unseen. `apps/api/test/platform/console-role.test.ts` tries every column of
every table of a business as this role and expects a refusal for each one that is not listed.

**What the console does to a business** (a longer trial, a suspension) runs as `app_user` inside `withTenant`, like any
other change there. Each writes two entries in that transaction: one in the business's audit log, where the owner sees who
and why, and one in `platform_admin_log`. `app_user` can add to that log but not read it, and cannot see the admin tables.

## Signing in

- A second Better Auth instance, at `/platform/auth`, over the admin tables. Its routes are an allow-list: no sign-up, no
  turning off of the second factor, no password reset by email.
- **The first admin, and every other, is made on the server:** `pnpm platform:admin add <email> "<name>"`. `reset` is for a
  lost phone, `remove` ends access at once. All three are logged.
- **A code app is always needed.** With the password alone an admin can only set it up. Ten recovery codes, each good once.
  "Trust this device" is not offered. A code works once, which Better Auth does not check by itself.
- When the code app is set up for the first time, the admin's other sessions end.
- Five wrong passwords lock the account for 15 minutes, as for a business's people; five wrong codes do the same.
- A session ends after an hour without use, and after 12 hours in any case.
- The cookie is for the API's host only and `SameSite=Strict`. The app and the console are the same site to a browser, so
  every console route also refuses a request whose `Origin` is not `ADMIN_URL`.

`PlatformAdminOnly` puts the public marker and the admin guard on a controller together, so one cannot be there without the
other. The route register has a third kind, `admin`: each such route is called without a session, as a business's owner and
as a device, and must refuse all of them.

## Licences (ONB-06)

The owner's browser sends the file straight to storage with a link signed for one size and type. The API then reads the
stored file's size and first bytes: PDF, JPEG or PNG up to 10 MB, whatever its name says. An admin opens it by a link that
lasts five minutes, and each opening is logged. The latest file of a station decides its status. Nothing waits for it.

## Suspension and overrides

- `subscriptions.suspended_at` is apart from the subscription's status, so that payment cannot lift it. The PRD does not say
  what "suspended" means: the default is read-only, without charges, until an admin ends it.
- An override is one more source for the one entitlement function. It only adds, and it stops counting at its end with no job.
  It is ended, never changed. The owners are told 14 days before.

## Support access (ADM-06)

- The owner opens it under Settings for 1, 4 or 24 hours (`support_grants`; the database refuses more than 24). Looking and
  changing are separate grants, and ending the first ends the second.
- **The console's role does not get a way in.** The admin uses the ordinary back office and API. Opening it from the console
  sets a cookie that only names the business. On every request `AuthGuard` asks again for the admin's own console session and
  for a grant in force, so access ends with the next request when the owner takes it back, the time is up, or the admin signs
  out. An open page asks every 30 seconds and then closes.
- While that cookie is there, the browser never falls back to another session: it would show another business unnoticed.
- Every method but GET is refused. A grant to change opens the list `SUPPORT_WRITES`: business details, stations, tanks and
  pumps. The PRD does not say what it covers, so money, stock, prices, people, devices and billing stay out.
- **Logged in the business's audit log before the answer is given:** going in, each page opened, and each address read. The
  same address within a minute is one entry, and the three reads of the page's frame (who am I, plan, notifications) are none.
  The records name "Dip Ledger support" and the admin's email.

## Left open

The plan editor (ADM-05) comes in the next PR. The admin log has no export yet.
