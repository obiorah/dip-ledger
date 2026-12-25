# Station app: nothing may get lost

Every button, tile, form, field group and message of `apps/station`, read from the code of `main` at `c2f0d3d` on 23 Dec 2026.
119 items: 61 kept, 25 moved, 33 added to the pack by this audit. None is dropped.

Two fixes were being made while this was written: a device's "last synced" time (DEV-07) and Back after opening an alert. Take their
behaviour from `main`: Back from a shift opened from an alert must go where that fix says.

**How to use it**

1. Before the first change, walk through this list in the running app on up-to-date `main`. In **Before** put where you saw it (screen
   name or test name). Add a row for anything the app has that is not listed, also from work merged after `c2f0d3d`.
2. In each pull request, fill in **After** for the rows it touches: the screenshot or the test that proves the item still works, for the role
   named. Put those rows in the pull request's text. A row is done only with proof.
3. A row that cannot be ticked stops the merge. Do not remove, hide or merge an item into another without the product owner's yes.
4. In the last pull request, walk through the whole list once more, one role after another, and commit it filled in.

**What the results mean:** "Kept" is on the same page or screen. "Moved" is somewhere else, as described. "Added to the pack" was
missing from the first version of this pack, or not said clearly enough; it is now in the README, and in the mockup where that screen is drawn.

## Home (`HomeScreen.tsx`)

| No.  | What it is                                                                   | Who sees it                                           | Where it is in the redesign                                            | Result            | Before | After |
| ---- | ---------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------- | ----------------- | ------ | ----- |
| S001 | Greeting, station and device                                                 | Everyone                                              | Home, top                                                              | Kept              |        |       |
| S002 | Button: Settings (gear)                                                      | Everyone                                              | Home, More                                                             | Moved             |        |       |
| S003 | Button: Lock now                                                             | Everyone                                              | Lock icon, top right of Home                                           | Moved             |        |       |
| S004 | Button: Switch user                                                          | Everyone                                              | Home, More                                                             | Moved             |        |       |
| S005 | "Your staff number is"; "This device locks after"                            | Everyone                                              | Settings, which shows both today                                       | Moved             |        |       |
| S006 | Do now: enter the meters at a price change                                   | `shift.close`, a reading is due                       | Needs you, first                                                       | Moved             |        |       |
| S007 | Do now: Needs attention, with the number                                     | Everyone, when there is one                           | Needs you                                                              | Moved             |        |       |
| S008 | Sync: online, offline, syncing, last synced, waiting to upload, failed       | Everyone                                              | Sync bar                                                               | Moved             |        |       |
| S009 | Button: Sync now                                                             | Everyone                                              | Sync bar                                                               | Moved             |        |       |
| S010 | Sync: wrong clock; update needed                                             | Everyone                                              | In full, above the sync bar                                            | Moved             |        |       |
| S011 | Banner for each price change or end to come                                  | Everyone                                              | Above the fuel prices                                                  | Kept              |        |       |
| S012 | Fuel prices now, with the unit; "No price yet"                               | Everyone                                              | Home                                                                   | Kept              |        |       |
| S013 | Tile: Shifts                                                                 | `shift.open`                                          | Bottom bar                                                             | Moved             |        |       |
| S014 | Tile: Sell                                                                   | Someone with their own open shift that rings up sales | Bottom bar, and "Record a sale" on Home                                | Moved             |        |       |
| S015 | Tile: Pumps                                                                  | `pump.service.set`                                    | Home, More                                                             | Moved             |        |       |
| S016 | Tile: Pump tests                                                             | `pump.test.record`, storekeepers too                  | Home, More                                                             | Added to the pack |        |       |
| S017 | Tile: Shift reports                                                          | Managers and owners                                   | Bottom bar, Reports                                                    | Moved             |        |       |
| S018 | Tile: Alerts, with the number new                                            | Everyone                                              | Bottom bar                                                             | Moved             |        |       |
| S019 | Home for someone with no shift permission (storekeeper, cashier, accountant) | Those roles                                           | Sync, Needs you, prices, More; no shift card; bar with Home and Alerts | Added to the pack |        |       |

## Shifts (`ShiftsScreen.tsx`)

| No.  | What it is                                                                 | Who sees it                                 | Where it is in the redesign                        | Result            | Before | After |
| ---- | -------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------- | ----------------- | ------ | ----- |
| S020 | Own shifts, or the whole station's                                         | Attendant, or manager and owner             | Shifts                                             | Kept              |        |       |
| S021 | Attendant, nozzles, open since                                             | Same                                        | Shift card                                         | Kept              |        |       |
| S022 | Number of sales and their sum                                              | Shifts that ring up sales                   | Shift card and shift screen                        | Kept              |        |       |
| S023 | "Totals are entered when this shift closes."                               | Shifts closed by totals                     | Shift card and shift screen, in place of the sales | Added to the pack |        |       |
| S024 | Button: Sales of {nozzles}                                                 | Open shifts that ring up sales              | Shift screen "See all sales"; Home "See sales"     | Moved             |        |       |
| S025 | Button: Meters at the price change, also to put a reading right afterwards | `shift.close`, a price changed in the shift | Shift screen, for as long as the shift is open     | Added to the pack |        |       |
| S026 | Button: Close shift                                                        | `shift.close`                               | Shift screen; Home for one's own shift             | Moved             |        |       |
| S027 | "Closed and waiting for approval" or "Sent back", with the difference      | Own shifts, or the station's                | Shift card and shift screen                        | Kept              |        |       |
| S028 | Button: Cash of {nozzles}                                                  | Managers and owners                         | The shift card opens the shift screen              | Moved             |        |       |
| S029 | Button: Shift reports and card terminals                                   | Managers and owners                         | Bottom bar, Reports                                | Moved             |        |       |
| S030 | Button: Open a shift, also with a shift already open                       | `shift.open`                                | Shifts, fixed footer; Home                         | Added to the pack |        |       |
| S031 | Texts when there is no shift                                               | Everyone                                    | Shifts                                             | Kept              |        |       |

## Open a shift (`OpenShiftScreen.tsx`)

| No.  | What it is                                                             | Who sees it         | Where it is in the redesign                 | Result            | Before | After |
| ---- | ---------------------------------------------------------------------- | ------------------- | ------------------------------------------- | ----------------- | ------ | ----- |
| S032 | Attendant choice                                                       | Managers and owners | Same screen                                 | Kept              |        |       |
| S033 | Nozzle choice; "In an open shift", "Out of service", no nozzles set up | `shift.open`        | Same screen                                 | Kept              |        |       |
| S034 | Opening meter of each nozzle, last reading, error                      | Same                | Same screen                                 | Kept              |        |       |
| S035 | Reason when it differs: four choices                                   | Same                | Amber box                                   | Kept              |        |       |
| S036 | Note, or the reason in words for Other                                 | Same                | Same amber box                              | Added to the pack |        |       |
| S037 | Button: Open shift, and the reason when it could not be saved          | Same                | Fixed footer; the error stays on the screen | Kept              |        |       |

## Record a sale (`SellScreen.tsx`)

| No.  | What it is                                             | Who sees it                     | Where it is in the redesign              | Result            | Before | After |
| ---- | ------------------------------------------------------ | ------------------------------- | ---------------------------------------- | ----------------- | ------ | ----- |
| S038 | Price-change notice with "Enter meters"                | `shift.close`, a reading is due | Top of the screen; it never stops a sale | Added to the pack |        |       |
| S039 | Nozzle choice; one nozzle picked by itself             | Seller                          | Step 1                                   | Kept              |        |       |
| S040 | Price of the product; "No price is set"                | Seller                          | Step 1                                   | Kept              |        |       |
| S041 | "Pump is marked out of service"                        | Seller                          | Step 1                                   | Kept              |        |       |
| S042 | Amount or litres; "Enter litres instead"               | Seller                          | Step 2, as a switch                      | Moved             |        |       |
| S043 | The other figure, and the error texts                  | Seller                          | Step 2                                   | Kept              |        |       |
| S044 | Paid by: cash, card, transfer                          | Seller                          | Step 3                                   | Kept              |        |       |
| S045 | Reference                                              | Card and transfer               | Step 3                                   | Kept              |        |       |
| S046 | Button: Save sale with the amount; "the price changed" | Seller                          | Fixed footer; the error stays            | Kept              |        |       |
| S047 | "Saved" line; "Open a shift first."                    | Seller                          | Top of the screen                        | Kept              |        |       |

## Sales of a shift (`SalesScreen.tsx`)

| No.  | What it is                                                    | Who sees it      | Where it is in the redesign           | Result            | Before | After |
| ---- | ------------------------------------------------------------- | ---------------- | ------------------------------------- | ----------------- | ------ | ----- |
| S048 | Every sale: amount, nozzle, time, quantity, method, reference | Seller, managers | Sales list                            | Kept              |        |       |
| S049 | Voided, with the reason                                       | Same             | Row struck through                    | Kept              |        |       |
| S050 | Button: Void                                                  | Same             | Tap the sale; the form opens under it | Moved             |        |       |
| S051 | Five reasons                                                  | Same             | Form                                  | Kept              |        |       |
| S052 | Note, or the reason in words for Other                        | Same             | Form                                  | Added to the pack |        |       |
| S053 | After 2 minutes: manager's staff number and PIN               | Attendant        | Form, with today's private PIN entry  | Kept              |        |       |
| S054 | Button: Void sale, and its errors                             | Same             | Form                                  | Kept              |        |       |
| S055 | Button: Cancel                                                | Same             | Form                                  | Added to the pack |        |       |

## Close a shift (`CloseShiftScreen.tsx`)

| No.  | What it is                                                              | Who sees it                       | Where it is in the redesign                           | Result            | Before | After |
| ---- | ----------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------- | ----------------- | ------ | ----- |
| S056 | Closing meter of each nozzle, opening meter, errors                     | `shift.close`                     | Step 1                                                | Kept              |        |       |
| S057 | Total card and total transfer                                           | Shifts closed by totals           | Step 2                                                | Kept              |        |       |
| S058 | Cash as one total                                                       | Same                              | Step 2                                                | Kept              |        |       |
| S059 | Cash by notes, eight notes                                              | Same                              | Step 2, as a switch                                   | Moved             |        |       |
| S060 | Coins                                                                   | Same                              | Step 2, last row                                      | Added to the pack |        |       |
| S061 | "Counted" sum; error for amounts and notes                              | Same                              | Step 2                                                | Kept              |        |       |
| S062 | What each nozzle sold, with a line for each price                       | Same                              | Step 3, "Sold by the meters"                          | Added to the pack |        |       |
| S063 | Pump tests, not sold; late price reading note                           | Same                              | Step 3                                                | Added to the pack |        |       |
| S064 | Sales, card, transfer, expected, declared, difference                   | Same                              | Step 3                                                | Kept              |        |       |
| S065 | Who must approve, or "The shift closes now."                            | Same                              | Step 3                                                | Kept              |        |       |
| S066 | Button: Enter the meter reading, when a price-change reading is missing | Same                              | With the error, on the step where it shows            | Added to the pack |        |       |
| S067 | Buttons: Close shift, Change the figures                                | Same                              | Step 3 footer                                         | Kept              |        |       |
| S068 | "The figures changed while you were checking them."                     | Same                              | Step 3                                                | Kept              |        |       |
| S069 | Recount: why it was sent back; cash only; Save the new count            | Managers and owners only (SHF-12) | Steps 2 and 3                                         | Added to the pack |        |       |
| S070 | An attendant is signed out afterwards and told the result               | Attendant                         | "Shift closed, sending", then Sign in with the result | Added to the pack |        |       |

## Cash difference (`VarianceScreen.tsx`)

| No.  | What it is                                            | Who sees it         | Where it is in the redesign                     | Result            | Before | After |
| ---- | ----------------------------------------------------- | ------------------- | ----------------------------------------------- | ----------------- | ------ | ----- |
| S071 | Figures of every count, not only the last             | Managers and owners | Shift screen: Money, and "Counts and approvals" | Added to the pack |        |       |
| S072 | "Sent back" comment of each count                     | Same                | Counts and approvals                            | Kept              |        |       |
| S073 | Pump tests and late reading notes                     | Same                | Shift screen, under Meters                      | Added to the pack |        |       |
| S074 | Comment, Approve, Send back for a recount             | Who may decide      | Shift screen, footer                            | Kept              |        |       |
| S075 | Button: Count the cash again                          | Managers and owners | Shift screen, footer, and Needs you             | Kept              |        |       |
| S076 | "An owner must decide"; "Waiting for another manager" | Who may not decide  | Shift screen                                    | Kept              |        |       |

## Shift reports (`ShiftReportsScreen.tsx`)

| No.  | What it is                                                                           | Who sees it         | Where it is in the redesign                   | Result            | Before | After |
| ---- | ------------------------------------------------------------------------------------ | ------------------- | --------------------------------------------- | ----------------- | ------ | ----- |
| S077 | Day choice                                                                           | Managers and owners | Today, Yesterday, and now any day             | Kept              |        |       |
| S078 | Shifts of the day still open; none closed                                            | Same                | Under the day                                 | Kept              |        |       |
| S079 | Each shift: worker with role, nozzles, closed when, difference                       | Same                | Shift card                                    | Kept              |        |       |
| S080 | Card difference in red on a shift that has one                                       | Same                | Shift card                                    | Added to the pack |        |       |
| S081 | Button: Report                                                                       | Same                | The card opens the shift                      | Moved             |        |       |
| S082 | Station's card terminals: every total, sales, difference, where it comes from, alert | Same                | Card terminals                                | Kept              |        |       |
| S083 | Text: enter it here only when all shifts used the terminal                           | Same                | Card terminals                                | Added to the pack |        |       |
| S084 | Form: terminal, total, Save terminal total; correcting one                           | Same                | "Enter a terminal total" opens the form there | Moved             |        |       |

## One shift's report (`ShiftReportScreen.tsx`)

| No.  | What it is                                                                              | Who sees it         | Where it is in the redesign        | Result            | Before | After |
| ---- | --------------------------------------------------------------------------------------- | ------------------- | ---------------------------------- | ----------------- | ------ | ----- |
| S085 | Worker with role; times; version; waiting, reopened, corrected                          | Managers and owners | Shift screen                       | Kept              |        |       |
| S086 | Each nozzle: opening, closing, pump tests, sold, price or prices with "estimate", value | Same                | Shift screen, Meters               | Added to the pack |        |       |
| S087 | Late price reading note                                                                 | Same                | Shift screen, under Meters         | Added to the pack |        |       |
| S088 | Cash figures; "Attendant shortage, uncharged."                                          | Same                | Shift screen, Money                | Added to the pack |        |       |
| S089 | Counts and approvals                                                                    | Same                | Shift screen                       | Added to the pack |        |       |
| S090 | Card terminals of that shift, with the form                                             | Same                | Shift screen                       | Added to the pack |        |       |
| S091 | Button: Share as PDF, for every counted shift, and its error                            | Same                | Shift screen; not only closed ones | Added to the pack |        |       |

## Meters at the price change (`PriceReadingsScreen.tsx`)

| No.  | What it is                                                                 | Who sees it   | Where it is in the redesign | Result            | Before | After |
| ---- | -------------------------------------------------------------------------- | ------------- | --------------------------- | ----------------- | ------ | ----- |
| S092 | Each change: product, price, time; meter; errors; late note; Save readings | `shift.close` | Same screen, new look       | Kept              |        |       |
| S093 | Leads back to where it was opened: Home, Sell, Shifts or closing           | Same          | Same, and the shift screen  | Added to the pack |        |       |

## Pump tests (`PumpTestsScreen.tsx`)

| No.  | What it is                                                                             | Who sees it        | Where it is in the redesign | Result | Before | After |
| ---- | -------------------------------------------------------------------------------------- | ------------------ | --------------------------- | ------ | ------ | ----- |
| S094 | Nozzle, litres pumped, litres returned, witness's staff number, errors, Save pump test | `pump.test.record` | Same screen, new look       | Kept   |        |       |
| S095 | Tests in open shifts, with their witness                                               | Same               | Same screen                 | Kept   |        |       |
| S096 | Take back a test, with a reason, and Cancel                                            | Same               | Same screen                 | Kept   |        |       |

## Pumps (`PumpsScreen.tsx`)

| No.  | What it is                                                     | Who sees it        | Where it is in the redesign | Result | Before | After |
| ---- | -------------------------------------------------------------- | ------------------ | --------------------------- | ------ | ------ | ----- |
| S097 | Each pump, its nozzles, working or out of service and why      | `pump.service.set` | Same screen, new look       | Kept   |        |       |
| S098 | Take out of service with a reason, Cancel; Put back in service | Same               | Same screen                 | Kept   |        |       |

## Alerts (`NotificationsScreen.tsx`)

| No.  | What it is                                                                              | Who sees it                       | Where it is in the redesign    | Result            | Before | After |
| ---- | --------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------ | ----------------- | ------ | ----- |
| S099 | Title, time, New, text, detail; "Nothing yet."                                          | Everyone                          | Alerts                         | Kept              |        |       |
| S100 | Button: Mark all as read                                                                | Everyone                          | Alerts                         | Kept              |        |       |
| S101 | Decide or see this variance                                                             | Managers and owners               | Tap the alert; the shift opens | Moved             |        |       |
| S102 | See my shifts                                                                           | Attendant whose shift was decided | Tap the alert; Shifts opens    | Moved             |        |       |
| S103 | An alert with nothing to open                                                           | Everyone                          | Shown as text, not as a button | Added to the pack |        |       |
| S104 | A tapped push message opens its alert, after the PIN, and never over a half-filled form | Everyone                          | Same                           | Added to the pack |        |       |

## Needs attention (`NeedsAttentionScreen.tsx`)

| No.  | What it is                                                              | Who sees it | Where it is in the redesign           | Result | Before | After |
| ---- | ----------------------------------------------------------------------- | ----------- | ------------------------------------- | ------ | ------ | ----- |
| S105 | Each change: kind, time, refused or waiting for a manager, reason, code | Everyone    | Same screen, new look, from Needs you | Kept   |        |       |

## Settings (`SettingsScreen.tsx`)

| No.  | What it is                                              | Who sees it | Where it is in the redesign | Result | Before | After |
| ---- | ------------------------------------------------------- | ----------- | --------------------------- | ------ | ------ | ----- |
| S106 | Station, device, app version, staff number, locks after | Everyone    | Same screen, new look       | Kept   |        |       |

## Signing in

| No.  | What it is                                                                         | Who sees it               | Where it is in the redesign | Result            | Before | After |
| ---- | ---------------------------------------------------------------------------------- | ------------------------- | --------------------------- | ----------------- | ------ | ----- |
| S107 | Sign in: staff number, PIN, Sign in, station and business, why you were signed out | Everyone                  | Same screen, larger keys    | Kept              |        |       |
| S108 | Button: New here? Use your invite code                                             | Everyone                  | Sign in                     | Added to the pack |        |       |
| S109 | Join: invite code, new PIN twice, Join, Back to sign in                            | New staff                 | Same screen, new look       | Kept              |        |       |
| S110 | Locked: name, PIN                                                                  | Everyone                  | Same screen, larger keys    | Kept              |        |       |
| S111 | Button: Unlock, because a PIN has 4 to 6 digits                                    | Everyone                  | Fixed footer                | Added to the pack |        |       |
| S112 | Button: Switch user on the Locked screen                                           | Everyone                  | Locked                      | Added to the pack |        |       |
| S113 | New PIN after a reset: temporary PIN, new PIN twice, Save, Cancel                  | Staff whose PIN was reset | Same screen, new look       | Kept              |        |       |

## The phone itself

| No.  | What it is                                          | Who sees it        | Where it is in the redesign | Result | Before | After |
| ---- | --------------------------------------------------- | ------------------ | --------------------------- | ------ | ------ | ----- |
| S114 | Register: Scan QR code, or type the code, Register  | Unregistered phone | Same screen, new look       | Kept   |        |       |
| S115 | Camera: Allow camera, Type the code instead, Cancel | Same               | Same screen, new look       | Kept   |        |       |
| S116 | Removed: what happened, Register this device again  | Removed phone      | Same screen, new look       | Kept   |        |       |

## On every screen

| No.  | What it is                                                               | Who sees it         | Where it is in the redesign                                                | Result            | Before | After |
| ---- | ------------------------------------------------------------------------ | ------------------- | -------------------------------------------------------------------------- | ----------------- | ------ | ----- |
| S117 | Back, on screen and with the phone's own key; it never closes the app    | Everyone            | Header arrow and the phone's key; from a bottom-bar screen it goes to Home | Added to the pack |        |       |
| S118 | "This shift is no longer open on this device", and the same for a report | Whoever has it open | Same text with Back                                                        | Added to the pack |        |       |
| S119 | Locks after some minutes without a touch, and 12 hours after sign-in     | Everyone            | Same                                                                       | Kept              |        |       |
