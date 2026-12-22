# Brand: output surfaces inventory (NFR-16)

Taken on 22 Dec 2026, after the screen brand passes (#41–#43, #52, #53). Those covered screens. This page lists
everything that **leaves** the system or is seen outside a branded screen: reports, emails, push, exports,
print, error and empty states. For each surface it records where the surface is made, whether it uses the
tokens, and what it hardcodes instead.

The tokens package is **`@dip-ledger/ui`** (`packages/ui`), built from `docs/brand/tokens.json`:

- The station app reads it through `apps/station/src/ui.tsx` and `type.ts`.
- Web and admin import `@dip-ledger/ui/tokens.css` in `globals.css` and use the `--dl-*` variables.

The enforcement check is `scripts/check-brand.mjs`, with its baseline in `brand-check-baseline.txt` (see
"Enforcement" below).

Fixes are listed at the end. PR 2a (22 Dec 2026) did items 3 to 7; PR 2b does items 1 and 2. The rows below keep
what was found, with what was done added.

## Inventory

"Tokens" means the surface takes its colours and faces from `@dip-ledger/ui`. "n/a" means the medium carries
no colour or face of ours (plain text, CSV).

| #   | Surface                                                                     | Where it is made                                                                                                                                                                                                             | Tokens?              | Hardcoded / missing instead                                                                                                                                                                                                                                                                                            |
| --- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Shift report, shared PDF** (SHF-15), including the device report from #47 | `apps/station/src/report-pdf.ts` builds HTML, `share-pdf.ts` prints it with `expo-print` and opens the share sheet                                                                                                           | **No**               | `font-family: sans-serif` (the device's default face, not Inter or Plex Mono, so money and litres don't line up); `color: #0f1e3d` and `border … #dcd9cf` (ink and line, as literals); **no logo**, no "Powered by" line, no tenant logo. This is the file that gets printed, sent on WhatsApp and shown in a dispute. |
| 2   | Shift report and device report, on screen (station)                         | `apps/station/src/screens/ShiftReportScreen.tsx`, `ShiftReportsScreen.tsx`                                                                                                                                                   | Yes (`ui.tsx`)       | Nothing hardcoded.                                                                                                                                                                                                                                                                                                     |
| 3   | Shift report and **day report**, web (view and browser print)               | `apps/web/components/shift-reports.tsx` (`ShiftReport`, `DayReport`), `app/(office)/shift-reports/page.tsx`; data from `apps/api/src/forecourt/shifts/shift-reports.service.ts`; print rules in `globals.css` `@media print` | Yes (`globals.css`)  | Nothing hardcoded. Was: the printout had no header. **Done (2a):** every printed page starts with `PrintHeader`, the tenant name, station and trading day, with a small "Powered by Dip Ledger" gauge on the right.                                                                                                    |
| 4   | **Weekly owner report** (BR-APR-04, owner self-approvals)                   | Not built.                                                                                                                                                                                                                   | n/a                  | Nothing yet. Build it on the tokens from the start. It is the first report made on the server, so it needs a server-side branded template (see PR 2).                                                                                                                                                                  |
| 5   | Emails: sign-in code, account locked                                        | `apps/api/src/auth/auth.config.ts` via `apps/api/src/mail/mail.service.ts`                                                                                                                                                   | n/a (plain text)     | **Stays plain text (decided 22 Dec 2026, see item 8).** No HTML, no logo. The brand is just the sender (`MAIL_FROM`, default `Dip Ledger <no-reply@dipledger.com>`) and "Dip Ledger" in the subject.                                                                                                                   |
| 6   | Email: staff invitation                                                     | `apps/api/src/staff/invitation.service.ts`                                                                                                                                                                                   | n/a (plain text)     | As row 5.                                                                                                                                                                                                                                                                                                              |
| 7   | Email: notification copy (variance alerts and the rest)                     | `apps/api/src/notifications/delivery.service.ts` (`email`), text from `packages/domain/src/notifications.ts`                                                                                                                 | n/a (plain text)     | As row 5. The subject is the notification title alone, so it doesn't say "Dip Ledger".                                                                                                                                                                                                                                 |
| 8   | Push to the station app (Expo / FCM)                                        | `apps/api/src/notifications/push.service.ts` (title, body, `channelId: 'alerts'`); shown by Android using `apps/station/app.json`                                                                                            | **No** (static JSON) | `app.json` has `#0F1E3D` three times: the adaptive icon background, the splash background, and the notification accent colour (`expo-notifications` `color`). The values are right, but they're copies, not read from tokens. The notification icon is the monochrome mark.                                            |
| 9   | Web Push to the back office                                                 | `apps/web/public/push-worker.js` (`showNotification(title, { body, tag })`)                                                                                                                                                  | n/a                  | Was: no `icon` or `badge`. **Done (2a):** `icon` is `/brand/dipledger-mark-512.png` and `badge` is `/brand/dipledger-badge-mono.png`, the one-colour gauge.                                                                                                                                                            |
| 10  | Live (WebSocket) and in-app inbox                                           | `apps/api/src/notifications/live.gateway.ts`; inboxes in `apps/web/components/notifications.tsx`, `apps/station/src/screens/NotificationsScreen.tsx`                                                                         | Yes                  | Nothing hardcoded.                                                                                                                                                                                                                                                                                                     |
| 11  | CSV export: audit log                                                       | `apps/api/src/audit/audit.controller.ts` (`audit-log.csv`), cells via `packages/domain/src/csv.ts`                                                                                                                           | n/a                  | Data only, by design. The file name doesn't name the station or date (`audit-log.csv`). That is not a brand issue, but worth knowing for evidence files.                                                                                                                                                               |
| 12  | CSV export: price history                                                   | `apps/api/src/setup/prices.controller.ts` (`price-history.csv`)                                                                                                                                                              | n/a                  | As row 11.                                                                                                                                                                                                                                                                                                             |
| 13  | XLSX import template (SET-08)                                               | `apps/api/src/setup/spreadsheet.ts`                                                                                                                                                                                          | n/a                  | No styles written. Fine as is.                                                                                                                                                                                                                                                                                         |
| 14  | **Error and not-found pages, web and admin**                                | None: there is no `error.tsx`, `not-found.tsx` or `global-error.tsx` in `apps/web` or `apps/admin`                                                                                                                           | **No**               | Was: Next.js's own default pages. **Done (2a):** `not-found.tsx` and `error.tsx` in both apps. They show a plain message and a link back to the start (web adds "Try again"), and never the error, stack or digest.                                                                                                    |
| 15  | In-page error and empty states, web and admin                               | `.error` / `.muted` classes in `globals.css`, used across `apps/web/components` and pages                                                                                                                                    | Yes                  | Nothing hardcoded.                                                                                                                                                                                                                                                                                                     |
| 16  | Error and empty states, station                                             | `ErrorText` and the screens in `apps/station/src` (e.g. `ShiftReportsScreen.tsx` empty list, `RemovedScreen.tsx`)                                                                                                            | Yes (`ui.tsx`)       | Nothing hardcoded.                                                                                                                                                                                                                                                                                                     |
| 17  | Favicons: web and admin                                                     | `apps/web/app/icon.svg`, `apps/admin/app/icon.svg` (identical)                                                                                                                                                               | **No**               | The mark redrawn with `#0F1E3D`, `#FFFFFF` ×2 and `#F5A300`. Was: the mark redrawn, not a byte copy. **Done (2a):** both are now byte copies of `docs/brand/logo/dipledger-mark.svg`.                                                                                                                                  |
| 18  | Logo files served by the apps                                               | `apps/web/public/brand/*`, `apps/admin/public/brand/*`, `apps/station/assets/brand/*`                                                                                                                                        | Yes                  | Byte copies of `docs/brand/logo/*`; the check accepts them.                                                                                                                                                                                                                                                            |
| 19  | **ESC/POS thermal print** (P1.5: receipts, shift slips)                     | Not built.                                                                                                                                                                                                                   | n/a                  | Nothing yet. The rule is already written: `dipledger-gauge-mono.svg` in black (README "Thermal receipts"), tenant logo first, Dip Ledger only as "Powered by". Thermal printers have one colour and their own fonts, so the brand there is the mono mark plus layout, not tokens.                                      |

### Known screen items carried into PR 2 (done in 2a)

Both now use `figures()` (`styles.labelFigures`, `styles.noteFigures`), and `shifts.test.tsx` checks the face of each,
because the check can't. These were on branded screens but were missed by the screen passes. The check can't see them, because they use a
token style (just the wrong one), not a hardcoded value:

| Item                                                     | Where                                                                                                | What is wrong                                                                              |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| "= 10.417 litres" / "= ₦…" line under the amount on Sell | `apps/station/src/screens/SellScreen.tsx` (`sell.equalsLitres` / `sell.equalsNaira`, `styles.label`) | A computed figure in the body face (Inter). Figures belong in IBM Plex Mono (`figures()`). |
| "Opening meter …" hint under each meter on Close shift   | `apps/station/src/screens/CloseShiftScreen.tsx` (`close.opened`, `styles.note`)                      | As above: a meter reading in the body face.                                                |

### Also noticed (not a hardcoded value)

- The station face names (`FACES` in `apps/station/src/type.ts`, e.g. `Inter_400Regular`) are literal strings
  outside the tokens package. They are the Android file names of the token faces, needed by `expo-font`, and
  `type.test.ts` keeps them in step. The check allows a `fontFamily` that refers to `FACES`, but not a literal
  one.

## Enforcement

`pnpm lint` runs `turbo run lint` and then `pnpm lint:brand`, so the **Lint, typecheck and test** job runs it on
every PR. `lint:brand` runs the checker's own tests (`scripts/check-brand.test.mjs`) and then the check.

What it flags, in every tracked file of the repo (code, CSS, HTML, JSON, SVG), apart from those out of scope below:

- Colour values: `#rgb`, `#rrggbb` (with alpha too), `rgb()`/`rgba()`/`hsl()` and similar, and colour keywords used
  as a style value (`color: 'red'`, `fill="white"`).
- Font families: `font-family` and the `font:` shorthand in CSS and SVG, and `fontFamily: '<literal>'` in
  JS/TS styles.

What it allows:

- `var(--dl-…)` references, and `inherit`, `transparent`, `currentColor` and `none`.
- `fontFamily: FACES.x`, a reference rather than a literal.
- Comments.
- Out of scope by rule: the tokens package (`packages/ui`), `docs/` (where `tokens.json` and the logo
  originals live) and test files (they assert the brand's own values).
- Logo files that are byte copies of a file in `docs/brand`.

### Baseline

`docs/brand/brand-check-baseline.txt` listed the 14 occurrences that existed on 22 Dec 2026, one line each:
`path<TAB>kind<TAB>value`. Lines are matched by file and value, not by line number, so editing nearby code
doesn't break the baseline.

- A finding not in the list fails the check.
- A baseline line that no longer matches anything also fails, so a fix must delete its line. The list can only
  shrink. `node scripts/check-brand.mjs --prune` deletes the stale lines for you.
- There is no command that adds lines. Adding one is a deliberate, reviewable edit, and should not happen.

Baseline at the start, by surface: row 1 (3 lines: `report-pdf.ts`), row 8 (3: `app.json`), row 17 (8: the two
`icon.svg` files). After PR 2a: 6 lines (rows 1 and 8). PR 2b empties it. The empty file stays, so the check keeps
running and any new finding fails it.

## PR 2: the burn-down

1. **Shift and device report PDF** (row 1): take colours and faces from `@dip-ledger/ui`; embed or reference Inter
   and Plex Mono in the PDF HTML; add the tenant name header, Dip Ledger logo or "Powered by" mark per the README.
   Removes 3 baseline lines.
2. **`app.json` colours** (row 8): move them to `app.config.ts`, reading `color.ink` from `@dip-ledger/ui`.
   Removes 3 lines.
3. **Favicons** (row 17): make them byte copies of a file in `docs/brand/logo`, or generate them from it.
   Removes 8 lines.
4. **Web printout header** (row 3): a print-only logo and station line in the shift and day reports.
5. **Web Push icon and badge** (row 9): the mark, from `public/brand`.
6. **Branded `not-found.tsx` and `error.tsx`** for web and admin (row 14).
7. **The two known figures** (Sell, Close shift): switch to `figures()`.
8. ~~Emails (rows 5–7)~~: **skipped.** Decision of 22 Dec 2026: the system emails stay plain text. One shared
   HTML email template, on the tokens, is built with the first customer-facing emails (the daily summary,
   invoices), and every email after that uses it.

Status: items 3–7 done in PR 2a; items 1 and 2 in PR 2b (one phone build).
