# Web app redesign: build pack

Look approved by the product owner on 22 Dec 2026. The fuel shifts demo (P1.3) was accepted on 23 Dec 2026, so step 1 can
start. On accepting it, the product owner asked for one change, included here: "How to tell me" moves from the Notifications page to a
new Settings page with its own link in the menu. This folder is the reference for `apps/web`. Nothing in it is imported by the app.

| File                | Use it for                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| `mockup/index.html` | The working mockup. Open it in a browser (no server needed) and click through it.                       |
| `screens/*.png`     | What each screen must look like. Desktop shots are 1440 px wide at 1x, phone shots 390 or 360 px at 2x. |
| `measurements.json` | Size, font, colour, border, radius, padding and gap of each part, read from the running mockup.         |
| `CHECKLIST.md`      | Every link, button, form and message of today's web app, and where each one goes. Ticked with proof.    |
| This file           | What the mockup cannot say: rules, data, states, build order and checks.                                |

Open a screen directly by adding one of these to the mockup's address: `#manager`, `#owner`, `#shifts`,
`#owner-shifts`, `#approve`, `#mismatch`, `#bell`, `#menu`, `#notifications`, `#settings`.

**When sources differ:** `docs/PRD.md` wins on behaviour, this file on what is shown, the mockup on look.
Copy the CSS values from the mockup's `<style>` block. Do not copy its script: it is a small template
runner with sample data. People, stations and amounts in it are invented.

## 1. In the mockup but not in the product

- The dark "Sample figures" strip with Manager, Owner and Start again.
- The dashed "Not built yet" boxes, and the menu items Tanks, Deliveries and Mart. Add each menu item in the
  sprint that builds its page. Never ship a menu item or card for a page that does not exist.
- "Works today, not drawn here" pages. They exist: see section 8.
- Fixed limits of ₦1,000 and ₦10,000. Read the tenant's real limits.

## 2. Steps, in order

Each step starts when the task before it is done, not on a date. If the plan runs early or late, the order stays the same.

| Step                        | Starts when                                               | What                                                                                                                                                                 | Done when                                                                                                                                                                                                                            |
| --------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Foundation               | The fuel shifts demo (P1.3) is accepted: done 23 Dec 2026 | Fonts, tokens, shell and menu with the Settings page, shared components                                                                                              | The first three PRs of section 12 are merged                                                                                                                                                                                         |
| 2. Web pages (part A)       | Step 1 is done                                            | Shifts and its panel, notifications panel and page, all other pages in the new style, and Home with: Needs you, the four figures, How customers paid, Today's shifts | Section 13's checks pass for part A                                                                                                                                                                                                  |
| 3. Station app              | Step 2 is done                                            | `docs/design/station-redesign`: the whole pack, ending in one phone build                                                                                            | That pack's section 8                                                                                                                                                                                                                |
| 4. New modules              | Each module's own sprint, after step 3                    | Tanks and deliveries, mart, expenses: pages built from the shared components, with their menu item and Home card                                                     | That sprint's acceptance criteria                                                                                                                                                                                                    |
| 5. Owner dashboard (part B) | Shifts, tanks, mart and expenses all record real figures  | The rest of Home, with RPT-01: Stations today, Sales by day, Which station is short this week, and the "against last Tuesday" comparison                             | Section 13's checks pass for part B. Stations today and the station picker: done 26 Dec 2026, from the overview the API already gives. Sales by day, Which station is short this week, the comparison and a day picker: done in P1.7 |

One step at a time. Tanks, deliveries, mart and expenses start after step 3, so that their pages and phone screens are built once, in the new
look (decided 23 Dec 2026). Their sprints move back by the time steps 1 to 3 take. Every page of section 8 belongs to step 2: none is left for later.

**Nothing may get lost.** The product owner asked for this by name. `CHECKLIST.md` lists what the web app does today and where each item
goes. No item is dropped, hidden or merged into another without the product owner's yes. Every pull request ticks its rows with proof.

In part A, Home leaves out part B's cards completely. How customers paid then takes the full row, with its
three methods side by side.

## 3. Fonts first

The 22 Dec screenshots of the real app show an Arial-like fallback instead of the brand fonts, although
`app/fonts.ts` loads them. Find out why before any styling, because every measurement here depends on them.
Check in the running app, in both `pnpm dev` and a production build:

- `getComputedStyle(document.body).fontFamily` starts with the Inter family that next/font generated;
- `document.fonts` holds loaded faces for all three families;
- the font files are requested from our own host and return 200.

If the cause is that the font download failed at build or dev time, use `next/font/local` with the TTF files
of the brand kit. Record the cause in the task report. Without the fonts the mockup itself also falls back:
it loads them from Google Fonts, so open it online.

## 4. Tokens

Every colour comes from `--dl-*` (NFR-25). The mockup already uses the token names. Add these four to
`docs/brand/tokens.json`, `packages/ui/src/tokens.ts` and both `tokens.css` files, and to the existing
equality and contrast tests:

| New token          | Value     | Used for                                 | Contrast                    |
| ------------------ | --------- | ---------------------------------------- | --------------------------- |
| `--dl-ink-tint`    | `#E6EAF4` | "Open" chip                              | ink on it 13.7              |
| `--dl-over-tint`   | `#FBE6E3` | Late sync mark                           | status-over on it 5.5       |
| `--dl-line-soft`   | `#EBE8DF` | Row lines, switch background, bar tracks | decoration only             |
| `--dl-line-strong` | `#8D8A7D` | Borders of buttons and fields            | 3.5 on white, 3.15 on paper |

Shade behind panels: `color-mix(in srgb, var(--dl-ink) 50%, transparent)`.

| Meaning               | Text              | Background             | Always with          |
| --------------------- | ----------------- | ---------------------- | -------------------- |
| Short                 | `status-short`    | none                   | ▼ and the word Short |
| Over                  | `status-over`     | none                   | ▲ and the word Over  |
| No difference, Closed | `status-balanced` | `balanced-tint` (chip) | ✓                    |
| Waiting, needs you    | `amber-text`      | `amber-tint`           | words                |
| Open                  | `ink`             | `ink-tint`             | ●                    |

Colour never carries meaning alone. Amber fills are for counts, icon tiles and the AGO series only. The main
button on the web is ink with white text; amber buttons belong to the station app.

## 5. Layout

- Width 1131 px and up: side menu 244 px, fixed while the page scrolls; content padding 26/32/48 px, column at most 1240 px.
- 1130 px and below: the menu becomes a drawer opened from a top bar; tables become stacked rows.
- Figure cards: four across above 1400 px, two across to 561 px, one below.
- Chart row (`.two`): two columns above 1180 px, then one.
- Gaps: 20 px between sections, 16 px between cards. Card radius 14 px, padding 20 px (16 px on phones).
- Touch targets: 40 px on desktop, 44 px at 1130 px and below.
- No page scrolls sideways at any width from 360 px (NFR-18).

## 6. Shell

**Menu** (order and groups as drawn). Home stands alone. Operations: Shifts, Needs attention. Setup: Stations,
Products, Prices. People: Staff, Devices. Records: Shift reports, Audit log.

- Keep one list in `lib/session.ts` (`PAGES`): add `group` and `icon` and keep today's permissions. A group with
  no visible item is not shown. "Stations" reads "My station" for someone who holds it at one station only.
- The current page has `aria-current="page"`. The amber count on Shifts is the number of differences waiting,
  for you or for someone else, at stations you can see. No count shows at zero.
- The box under the logo shows the business name and the station, or "All 4 stations". With several businesses
  it is the existing business switcher (PLT-08).
- A page inside another marks its parent: `/stations/{id}` marks Stations. "My station" opens the same Stations page.
- Sign out keeps its first step: this browser stops getting push messages.
- Without a menu, full page, as now: loading, the error with Try again, "No business" with Sign out, and the choice of business.
- The foot shows **Settings**, then the user's name, role and Sign out. Settings is there for everyone who is signed in,
  whatever their role: it is not in `PAGES`, which asks for a permission. It has `aria-current` like any other item.
- Settings must be reachable in the phone drawer too, which scrolls when it is taller than the screen.
- Icons: 19 px, 1.8 px line, `currentColor`. Take the paths from the mockup or an equal line set already in the repo.

**Page head**: title, a line under it with the trading day and time in Lagos, and the Notifications button with
its unread count. That is the number of unread notifications, as today, not the number of items under Needs you (the mockup shows the same
number for both). It keeps changing by itself through the live connection (`useInbox`).

**Panels** (shift details, notifications) slide over the right edge: 520 px wide, full width on phones. The
menu drawer is 300 px on the left. Each is a modal dialog: focus moves in and stays in, Escape and the shade
close it, focus returns to the button that opened it, the page behind does not scroll, and movement stops
under `prefers-reduced-motion`. The native `<dialog>` element gives most of this.

A shift's panel has its own address (for example `/shifts?shift=<id>`), so notification links open it and
the browser's Back button closes it.

## 7. Screens

### Home

1. **Needs you.** Up to five items, oldest first, then "See all". Hidden parts are never hinted at.

   | Item                                                         | Shown to                                                | Button                                                                    |
   | ------------------------------------------------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------- |
   | Approve {name}'s shortage/excess of {amount}                 | someone who can decide it (`canDecide`)                 | Review (opens the panel)                                                  |
   | Pump opened {litres} above or below its last closing meter   | people who get `meter_anomaly`, while unread            | Check (opens the panel; "Mark as seen" there marks the notification read) |
   | Card terminal is {amount} below or above recorded card sales | `reports.station.view`, when the item's `alert` is true | Check (Shift reports, that station and day)                               |
   | {station} has not synced since {time}                        | `device.register`, no sync for 6 hours (RPT-01)         | See devices                                                               |

   Main button for a decision, quiet button for a check. With nothing to do: "Nothing needs you now."

2. **Four figures.** Sales value, litres (with the PMS and AGO split), cash difference, open shifts.
   - Sales value and litres cover closed and open shifts. A shift recorded as totals at close has no sales until it
     closes: say "2 open shifts report at close" under the figure when that applies.
   - Cash difference adds up counted shifts only. It nets short against over, as the reports do. The line
     under it gives the number of closed shifts and how many wait for a decision.
   - Part B comparison: today so far against the same weekday last week up to the same time. Hide it when either
     day has a shift recorded as totals at close, or when there is no sale to compare.
   - Any station with a late sync: name it and say the total is incomplete.
3. **Stations today** (part B, more than one station): largest shortage first, a total row, last sync, and a late mark
   after 6 hours. A station name opens Shifts filtered to it.
4. **Sales by day** (part B): stacked bars, PMS in ink and AGO in amber, 2 px white gap between them, 4 px rounded top.
   Value or Litres, 7 or 14 days. Today is at 55% strength and labelled Today. One axis from zero with three or four
   round steps. Each day is a focusable target the full height of the plot, with a small box showing both products
   and the total, on hover and on keyboard focus. Provide the same figures as a table for screen readers. More than two fuel
   products: every other fuel is one slate part (CTO, 1 Jan 2027). Plain HTML and CSS is enough; add no chart library.
5. **How customers paid** (one station) or **Which station is short this week** (part B, several stations). Several stations in part A: How customers paid, added up.
6. **Today's shifts**: up to six. Waiting first (largest difference first), then open, then closed, newest first. "See all shifts" opens Shifts.
   Someone who may open no page at all sees "There is nothing for you in the back office yet." in place of the cards.
   Someone who may read reports but not decide (an accountant) has no Shifts page: their rows and "See all" open Shift reports.

### Shifts

- Switch: All, Waiting, Open, Closed, each with its count. Station list when there is more than one. Search by attendant name.
  Keep all three in the address so that Back and shared links work.
- A day picker is not drawn. Default to today's trading day; older days stay in Shift reports. Shifts from
  earlier days that still wait for a decision must stay visible under Waiting, with their date.
- Table columns: attendant, pump, time, sales value, cash difference, status. Choosing the name opens the panel.
- Phone row: name and value; pump and time; status and difference.
- **Limits** card under the table: today's `LimitsForm`, for people who may change them.

| Status in the data                                         | Chip                        |
| ---------------------------------------------------------- | --------------------------- |
| `open`                                                     | ● Open                      |
| `pending_approval`, you can decide                         | Waiting for you             |
| `pending_approval`, `waitingFor: owner`                    | Waiting for owner           |
| `pending_approval`, a manager can decide, seen by an owner | Waiting for manager         |
| `pending_approval`, `waitingFor: someone_else`             | Waiting for another manager |
| `pending_approval`, `waitingFor: recount`                  | Sent back for recount       |
| `reopened`                                                 | Reopened                    |
| `closed`                                                   | ✓ Closed                    |

Not counted yet: write "Not counted yet" in the difference column, never ₦0.00.

### Shift panel

- Name, then station, pump and times. Then the box with the difference, one sentence on what to do, and the chip.
- Meters: each nozzle's opening and closing reading, litres, unit price. An open shift shows "at opening" and no closing meter.
- Money: sales by the meters, less card, less transfer, and any other line today's shift report has (expenses, credit,
  cash drops), then cash expected, cash counted, difference. Reuse the shift report's lines and domain functions:
  the panel, the report and the PDF must agree to the kobo. For an open shift the lines read "Sales rung up so far"
  and "Cash expected so far".
- A meter mismatch shows the two readings and the attendant's reason in an amber-tint box.
- Decision: the comment is required, 300 characters at most. "Approve difference" and "Send back for recount" stay disabled
  until it has text. Nobody decides their own shift (ROLE-03). After a decision: close the panel, show the message
  "Approved. The shift is closed." or "Sent back for a recount.", and refresh the list and counts.
- If the server refuses (someone else decided first), keep the panel open, show the server's reason and reload the shift.
- Under the meters: "Pump tests, left out of the sales" with the litres, and today's late price-change note when `latePriceReading` is true.
- **Counts and decisions**, below the money: every count with its time, who counted, cash counted and difference, then its decision with the
  comment, by whom and when. For a recount, each count's own sales, card, transfer and expected cash can be opened, as today's table shows them.
- "Open the full shift report" is on every counted shift, for people with `reports.station.view`. It opens Shift reports at that station, day and shift.
  Reopen to correct, Correct this shift, terminal totals, earlier versions and printing stay there. Do not copy them into the panel.

### Notifications panel

"Needs you" (the same items as Home), then "For information" (latest read and unread others, at most ten; each opens what it is about, as "Open" on the page does), then
two buttons: "All notifications" (`/notifications`) and "How to tell me" (`/settings#how-to-tell-me`). Opening the panel does
not mark anything read.

### Notifications page

The inbox only: today's `InboxList` in one card, with "Mark all as read", "Open" and "Mark as read" as they work now. "Open" shows only when the
person may open that page (`pageFor`); an approval opens the shift's panel, a report opens its station and day. Under the card, one line says whether push messages are on in this browser, with the link "Choose how you are told in
Settings". Say nothing about push when its state is `unavailable` or not known yet, but keep the link. When it is `blocked`,
say that this browser blocks them. Emails and push messages keep opening `/notifications`.

### Settings

A new page, `/settings`, for every signed-in person. For now it has one card:

- **How to tell me** (`id="how-to-tell-me"`): the push row and the choices table, moved here from the Notifications page. Move
  `PushSwitch`, `PreferenceTable` and `choicesFor`; do not copy them. Nothing stays behind on the Notifications page except the line above.
- They are the person's own choices, so the page needs no permission. `choicesFor` still limits the rows to what the person can be told about.
- The push row has the four states of today's `PushSwitch`: off (main button "Turn on here"), on (quiet button "Turn off here"),
  blocked (the sentence that explains it, no button), and unavailable (no row).
- Boxes that cannot be turned off (NOT-02) are disabled, ticked and marked "Always on". A change saves at once, as now. If
  saving fails, the box returns to its real value and the reason shows.
- Phones: each notification type is a block with three rows, each 44 px high.
- No API, rule or database change is needed. Business settings are not on this page yet: the cash difference limits stay on Shifts, and a
  station's settings stay on its Stations page. When a later sprint adds business settings (such as PLT-14), they become
  further cards here, shown only to people with the permission and checked on the server.

## 8. Pages not drawn

Staff, Devices, Stations, Products, Prices, Shift reports, Needs attention, Audit log, and sign-in and
business choice keep their content and behaviour. Give each: the shell and page head; one card for each table or form;
the shared table, stacked into rows at 1130 px and below; shared fields, buttons and chips; and the empty, loading and
error states. Long forms are one column, at most 640 px wide. The sign-in screen has no menu.

Every row of `CHECKLIST.md` for these pages stays. Also:

- **Shift reports** reads `?station=` and `?day=` from the address (and `#` the shift), so that links from Home, the panel and notifications open the right
  report. Without them it opens as today. The server still checks the station.
- **Printing** keeps today's result. `globals.css` hides `.topbar`, `.no-print` and forms: the new menu, page head, drawer, panels, messages and
  buttons must be hidden too, cards print without shadow or colour, tables print as tables and not as stacked rows, and the print header shows. Test it by
  making a PDF of a day with two shifts, before and after.
- **Tabs** of Products and Prices use the shared switch and wrap on phones. Give each tab an address so that Back works.
- **Tables with many columns** (Audit log, History, Devices, Needs attention) show every column as a line in the stacked row. Leave none out.
- **Change and Manage** open their card where they do now, under the table, and move focus to it.
- **Questions before** archive, revoke, deactivate and cancel use one shared dialog with today's words.
- **Outside the menu:** sign in (password or email code), accept an invitation, choose a business, the error page and page not found. Each keeps its buttons.
- **Results of an action:** success may be a message that goes away. An error stays beside the form until the next action, with its table of problems by row.

## 9. States

- **Loading:** the page head shows at once; cards show quiet blocks in `line-soft` at their final height, so nothing jumps.
- **Empty:** one sentence saying what will appear here, inside the card.
- **Error:** one sentence and "Try again" inside the card that failed. Other cards still work. Never show zero for a figure that did not load.
- **No permission:** the card or menu item is absent.

## 10. Data

Existing endpoints cover the panel's decision, notifications, limits, reports and devices. None returns open shifts,
a day's totals or sales by day. Add one read-only overview (suggested `GET /overview?tradingDay=`), and extend it in part B:

- Contract in `packages/contracts`; every sum in `packages/domain`; money and volume as `bigint` kobo and ml.
- Runs inside `withTenant`; `@RequirePermission('reports.station.view')` limited to the caller's stations, plus the
  entitlement the shift reports use. A `stock_only` grant (storekeepers) is refused, as `shift-reports.service.ts` does today. In the cross-tenant suite, with a test that a manager of one station gets nothing of another.
- Someone without the permission gets no totals and no cash figures; their Home shows only the cards they may see.
- "Today" is each station's trading day (`tradingDayOf`), not midnight to midnight.
- Totals must equal the shift reports for the same day. Test that directly.
- RPT-02: under 3 seconds with 20 stations and a year of data. Check the query plan in part B.

## 11. Words and numbers

- Naira with two decimals in tables and panels. Figures over ₦100,000 on cards may show kobo smaller, as drawn; never round money.
- Litres to one decimal on these screens, from ml. Meters to one decimal as drawn, or more when the reading has more.
- Times as 2:14 pm, dates as Tuesday 22 December 2026. The app shows 24-hour times today: change `lib/time.ts` once, for
  every page, and update the tests that expect the old form. Say so in the report.
- Money, litres and meters use the figures font, right-aligned in tables.
- Use the mockup's wording for headings, buttons and messages.

## 12. Build order

Small PRs, each green and merged before the next: (1) fonts and tokens, (2) shell and menu, with the Settings page ("How to tell me" moves here in this PR, so the menu link never leads nowhere), (3) shared card, table, chip,
switch, panel, message and state components, (4) overview endpoint, (5) Shifts and the panel, (6) Home part A and the
notifications panel, (7) the Notifications page, (8) the remaining pages, in as many PRs as needed, (9) the final walk through `CHECKLIST.md`. Then the station app, then the tanks pages.

## 13. Acceptance checks

- [ ] `CHECKLIST.md` is filled in: every row has a before and an after, walked through as owner, station manager, accountant and storekeeper.
- [ ] A printed shift report is the same as before, with no menu or buttons on it.
- [ ] Brand fonts proven to load (section 3). `check-brand.mjs` passes with no new exception.
- [ ] Screenshots at 1440, 1200, 768, 390 and 360 px beside the matching file in `screens/`, attached to each UI PR. Differences
      are either fixed or listed with a reason. Compare sizes with `measurements.json`: within 2 px.
- [ ] Computed styles of the main parts match `measurements.json` (font, weight, size, colour, radius, padding).
- [ ] No sideways scroll at 360 px on every page, signed in as owner, station manager and accountant.
- [ ] Keyboard only: menu, panel, switches, chart and decision all work, with visible focus and focus returned on close.
- [ ] Settings: the link shows for every role, also one with no other menu item, on desktop and in the phone drawer. "How to tell me" is gone from the
      Notifications page, and turning push on or off and each choice still works (NOT-02, NOT-07).
- [ ] Permission tests: each role sees only its menu items, cards and stations. The server refuses the rest.
- [ ] Existing tests still pass. An expectation changes only for wording or time format, and the report lists each one.
- [ ] New tests start with their requirement ID (SHF-11, SHF-12, SHF-15, NOT-01, NOT-02, NOT-07, RPT-01, RPT-14, NFR-18, NFR-25).

## 14. Questions the PRD does not answer

Use the safe default and mark the place `TODO(PRD-GAP)`:

1. How long a meter mismatch stays under Needs you. Default: until that person marks it as seen.
2. What someone with no reports, or stock reports only (a storekeeper), sees on Home. Default: Needs you only, or "Nothing needs you now."
3. Colours for a third and fourth fuel product. Settled 1 Jan 2027: PMS ink, AGO amber, every other fuel slate.
