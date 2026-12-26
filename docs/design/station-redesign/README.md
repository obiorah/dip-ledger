# Station app redesign: build pack

Look approved by the product owner on 23 Dec 2026, with a day picker in Shift reports and a full list in Sales,
both included here. This folder is the reference for `apps/station`. Nothing in it is imported by the app.

| File                | Use it for                                                                                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mockup/index.html` | The working mockup. Open it in a browser (no server needed) and click through it.                                                                          |
| `screens/*.png`     | What each screen must look like: 390 px wide at 2x. Long screens are shown at full height; the footer sits at the bottom of the phone's screen in the app. |
| `measurements.json` | Size, font, colour, border, radius, padding and gap of each part. 1 px here is 1 dp in the app.                                                            |
| `CHECKLIST.md`      | Every button, form and message of today's station app, and where each one goes. Ticked with proof.                                                         |
| This file           | What the mockup cannot say: rules, data, states, build order and checks.                                                                                   |

Open a screen directly by adding one of these to the mockup's address: `#attendant`, `#manager`, `#sell`, `#meters`,
`#close`, `#check`, `#sales`, `#void`, `#review`, `#manager-shift`, `#shifts`, `#open`, `#reports`, `#calendar`,
`#past-day`, `#past-day-offline`, `#alerts`, `#offline`, `#lock`.

**When sources differ:** `docs/PRD.md` wins on behaviour, this file on what is shown, the mockup on look. Do not copy the
mockup's script. Its people and amounts are invented.

## 1. In the mockup but not in the product

- The dark strip with Attendant, Manager, Offline and Start again.
- The dashed buttons "Fill in sample readings" and "Fill in a sample count".
- "Any 4 digits work in this mockup."
- Messages that say a screen is not drawn. Those screens exist: see section 6.

## 2. When it starts

Straight after the web redesign's part A is merged (its section 2, step 2), and before the tanks work, so that tank screens are built once in the new look
(decided 23 Dec 2026). It uses the tokens added there. It needs one new phone build at the end. No screen changes in the week of a pilot go-live.

## 3. What must not change

This is a rearrangement of screens. Business rules, permissions, sync, the outbox and every string's meaning stay.

**Nothing may get lost.** The product owner asked for this by name. `CHECKLIST.md` lists what the app does today and where each item goes. No item is
dropped, hidden or merged into another without the product owner's yes. Every pull request ticks its rows with proof.

- A write is saved on the phone first and never waits for the network (NFR-01). Never show a network error on a write.
- Every control is at least 48 dp; the main button is 56 dp (NFR-16). Text is ink or slate on white, 14 sp or more. Test with Android's font size at Large: text wraps and no control is cut.
- One amber button on a screen, at most. Amber is never text on white.
- Every string goes through `src/i18n/en.ts` (NFR-17). Keep today's keys and wording where the meaning is the same.
- PIN and staff-number fields keep `PRIVATE_FIELD_PROPS`, and PIN entry keeps today's `PinEntry`.
- Light for 2 GB phones (DEV-11): no charts, no blur, no animation library, no shadows on list rows.
- Add no dependency. The bottom bar, calendar and lists are plain React Native views, so nothing native changes.

## 4. Shared parts

Extend `src/ui.tsx`; do not make a second set.

| Part                             | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bottom bar                       | Attendant with an open shift that rings up sales: Home, Sell, Shifts, Alerts. Attendant without one: Home, Shifts, Alerts. Manager: Home, Shifts, Reports, Alerts. Each item keeps today's condition (`sellingShifts`, `mayReports`, permissions). A manager with their own selling shift gets Home, Sell, Shifts, Reports, Alerts. Someone without `shift.open` (storekeeper, cashier, accountant) gets Home and Alerts. The phone's back key goes from any of them to Home, and on Home does nothing: it never closes the app. Hidden on every inner screen, on PIN screens and while the keyboard is open. It respects the phone's own navigation area. |
| Fixed footer                     | The main button stays at the bottom of inner screens, above the keyboard. The content scrolls behind it and the last item can always be scrolled clear of it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Header                           | Inner screens: back arrow (48 dp), title, one line under it. The arrow does what the Back button does today, so move `BackButton`'s back-key handling to it. It is disabled while saving.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Card, chip, line, switch, choice | As measured. Chips: Open ●, Waiting (amber tint), Closed ✓ (green tint).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Difference                       | ▼ Short (`status-short`), ▲ Over (`status-over`), ✓ No difference (`status-balanced`), Not counted yet (slate). Never colour alone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Message                          | Shown at the top under the status bar for 4 seconds and read out by a screen reader. A refused or failed save stays on screen as an error, never only as a message.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

## 5. Screens

### Home

Order: greeting with station and device, lock button; sync bar; **Needs you**; then

- attendant: **Your shift** (sales so far, Record a sale, See sales, Close shift), or "You have no open shift" with Open a shift;
- manager: **Today so far** (four figures) and **Open shifts**;

then fuel prices and **More** (Pumps, Pump tests, Settings, Switch user, each with today's permission).

- The sync bar replaces the sync card. It keeps every state of `SyncIndicator`: syncing, offline, waiting count, failed, clock warning and update required. The last two are shown in full above it.
- Needs you replaces "Do now". First and always on top: meters due at a price change, then a recount, then a difference this person may decide, then changes the server refused, then an opening meter that did not match (unread alert), then a card difference over the limit. The first has a full-width amber button, the others are one-tap rows. The count is the number of items.
- Price changes still to come keep their banner above the prices.
- Today so far adds up what this phone holds for the trading day: closed shifts from their reports and open shifts from their sales. Put the sum in `packages/domain`, tested. They are previews (NFR-03): when offline, say "As of the last sync, 4:38 pm". When an open shift is recorded as totals at close, say so, as on the web.
- An attendant sees only their own shift and no station totals. With several own open shifts, each has its card. When their last shift still waits or was sent back, say so
  above "You have no open shift".
- Someone without `shift.open` sees the sync bar, Needs you, fuel prices and More, with no shift card. A storekeeper has Pump tests under More (`pump.test.record`).
- A recount is under Needs you for managers and owners only. SHF-12 sends the shift back to the manager, and the server refuses an attendant's recount.
- Your staff number and the lock time move from the foot of Home to Settings, which shows both today.

### Record a sale

Three numbered steps on one screen, as today. Naira and Litres become a switch. The saved line stays until the next
sale begins. Everything in `SellScreen` stays: price changed while typing, no price, pump out of service, one nozzle picked by itself, and the notice at the top with "Enter meters" when a price-change reading is due. The notice never stops a sale.

### Sales: every sale of the shift

- See sales opens the full list, not a sample: every sale of that open shift, newest first, voided ones too. Nothing is cut off or paged behind a button.
- Use `FlatList` or `SectionList`, so 600 sales scroll smoothly on a 2 GB phone. Headings group them by hour, with a count.
- Switch: All, Cash, Card, Transfer. The card under it shows the number and sum of what is listed, without voided sales. With All it equals the shift's figure on Home, to the kobo.
- A row shows method, nozzle, litres, time and amount, and the reference when there is one. A voided sale is struck through with its reason and stays in the list.
- Tapping a sale opens the void form under it, with today's rules (SHF-06): reasons, a note (required for Other), and after 2 minutes the manager's staff number and PIN. Cancel, or tapping the sale again, closes the form.
- The shift screen shows the last three sales and a "See all 86 sales" button.
- The phone only holds sales of open shifts. A closed shift has no See sales button.

### Shifts, shift, open a shift

- Manager: switch Waiting, Open, Closed with counts. Attendant: own shifts, no switch. Waiting is chosen first when it has any.
- A card opens the shift. Its screen joins today's variance screen and shift report: difference, what to do, meters, money, earlier counts and comments, and the buttons this person may use. Reopened and corrected shifts keep today's text.
- The shift screen, for a counted shift: each nozzle's opening and closing meter, litres, price (or prices, with "estimate") and value; pump tests, not sold; the late price reading
  note; the money lines; "Attendant shortage, uncharged"; every count with its time, cash, difference and decision; the shift's own card terminals with "Enter a terminal total"
  (managers and owners); and Share as PDF for every counted shift, also one that waits or was reopened. The worker shows with their role, as in the report.
- An open shift: "Meters at the price change" while a price has changed in it, also to put right a reading already entered. A shift closed by totals says "Totals are entered when this shift closes." in place of its sales.
- Open a shift stays at the foot of Shifts for everyone with `shift.open`, also when they have a shift open.
- Approve and Send back need a comment of at most 300 characters; until then a line says so. Nobody decides their own shift (ROLE-03): show "Waiting for another manager or the owner to approve."
- Open a shift keeps `OpenShiftScreen`'s rules. A long list of attendants or nozzles scrolls; it is not cut. The note under the four reasons stays, and is needed for Other.

### Close a shift

Three short screens: closing meters, count the cash (one total or by notes, plus coins), check the figures. A recount has
two, for managers and owners only. Totals mode adds card and transfer totals to the second. What is typed is kept when going back. All of
`CloseShiftScreen`'s checks stay, including a meter below its opening, a missing reading at a price change, pump tests above
the meter, and figures that moved while being read. A missing
price-change reading shows its error with the button "Enter the meter reading". The third step lists what each nozzle sold, with a line for each price, pump tests and the late
reading note, before the money. After closing, an attendant sees "Shift closed", is signed out and reads the result on Sign in.

### Shift reports, with a day picker

- Today, Yesterday, and Pick a day. Picking opens a calendar from the bottom of the screen; the third button then shows the day, such as "15 Dec", and the heading shows it in full.
- The calendar starts the week on Monday. Days after today cannot be picked. Today is outlined and the picked day is filled. Days are trading days (`tradingDayOf`), by server-corrected time. The back key closes it.
- **Today and yesterday** come from the phone, offline too, as now. The server stops sending older closed shifts to phones when a new day's shift opens (`leaveDevices`). Do not change that: it keeps phones small.
- **Older days** are read from the server when asked: `GET /shifts/reports?stationId&tradingDay`, which exists and checks `reports.station.view` and the station. Use the signed-in person's token and the 20-second limit of `createStationApi`. Parse the answer with its schema in `packages/contracts`. Nothing is written to the phone's database; keep at most the last few days in memory until the person changes or the app locks.
- If the phone still holds an older day (written there, not yet replaced), show the phone's copy when offline.
- States: loading; offline ("This day needs the internet", as drawn); server error with Try again; no shift that day ("No shift of this day has closed."); no permission, no Reports item at all.
- An older day is for reading: its shifts, meters, money, approvals, card terminals, and Share as PDF. Entering a terminal total stays for today and yesterday.
- Each shift of the day keeps its card-difference line when the terminals and the sales do not agree. The card for the whole station lists every terminal, says where the difference comes
  from, and keeps the sentence that tells when to enter a total there and when in the shift.
- The figures must match the web's report of the same day to the kobo.
- This is the first screen that reads live from the API, so write a short ADR (`docs/adr/`).

### Alerts and Locked

Alerts are today's notifications as cards, new ones in amber tint, each opening what it is about, with today's rule for who may open what (`targetOf`). One with nothing to open is
plain text, not a button. "Mark all as read" stays. A tapped push message still waits for the PIN and never opens over a half-filled form.

Locked and sign-in keep today's behaviour with the larger keys: the Unlock and Sign in buttons (a PIN has 4 to 6 digits, so nothing is sent by itself), Switch user on Locked, and
"New here? Use your invite code" and the staff number on Sign in.

## 6. Screens not drawn

Pumps, Pump tests, Meters at the price change, Needs attention, Settings, Sign in, Join, Change PIN, Register, Scan and
Removed keep their content. Give them the header, cards, choices, fields and fixed footer.

## 7. Build order

Small PRs, each green and merged before the next: (1) shared parts, header and footer; (2) bottom bar and Home; (3) Sales
list and Record a sale; (4) Shifts, the shift screen and Open a shift; (5) Close a shift; (6) Shift reports with the day
picker and its ADR; (7) the remaining screens; (8) the final walk through `CHECKLIST.md`. Then one phone build with all of them.

## 8. Acceptance checks

- [ ] `CHECKLIST.md` is filled in: every row has a before and an after, walked through as attendant, station manager, owner and storekeeper, online and offline.
- [ ] Screenshots from the app at 360 and 412 dp beside the matching file in `screens/`, in each PR. Sizes within 2 dp of `measurements.json`, or a listed reason.
- [ ] Every control is 48 dp or more, in a test that walks each screen.
- [ ] Airplane mode: open, sell, void, close and recount all work; today and yesterday's reports open; an older day says it needs the internet.
- [ ] A shift with 600 sales opens its list in under a second on a 2 GB phone and scrolls without stutter. All 600 can be reached.
- [ ] The sum on the Sales screen equals the shift's figure, before and after a void.
- [ ] The day picker: a day with shifts, one without, today, yesterday, a month back, across a year, and a trading day that starts at 6 am.
- [ ] A person of another station or without `reports.station.view` cannot read an older day: tested on the server.
- [ ] The soak test (`pnpm --filter station soak`) and all existing tests pass. An expectation changes only for wording or layout, and the report lists each one.
- [ ] New tests start with their requirement ID (SHF-02, SHF-06, SHF-10, SHF-11, SHF-15, NFR-01, NFR-16).

## 9. Questions the PRD does not answer

Use the safe default and mark the place `TODO(PRD-GAP)`:

1. How far back a phone may read reports. Default: any past day, one at a time, with internet.
2. Whether a closed shift's single sales should be readable on the phone. Answered on 26 December 2026 (SHF-15):
   yes, for a manager, owner or accountant who can read the station's shift reports; live with internet for a
   closed shift, offline for an open or waiting one (ADR 0011).
