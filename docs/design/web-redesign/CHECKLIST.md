# Web app: nothing may get lost

Every link, button, form, field group, filter, export and message of `apps/web`, read from the code of `main` at `c2f0d3d` on 23 Dec 2026.
149 items: 108 kept, 17 moved, 24 added to the pack by this audit. None is dropped.

**How to use it**

1. Before the first change, walk through this list in the running app on up-to-date `main`. In **Before** put where you saw it (screen
   name or test name). Add a row for anything the app has that is not listed, also from work merged after `c2f0d3d`.
2. In each pull request, fill in **After** for the rows it touches: the screenshot or the test that proves the item still works, for the role
   named. Put those rows in the pull request's text. A row is done only with proof.
3. A row that cannot be ticked stops the merge. Do not remove, hide or merge an item into another without the product owner's yes.
4. In the last pull request, walk through the whole list once more, one role after another, and commit it filled in.

**What the results mean:** "Kept" is on the same page or screen. "Moved" is somewhere else, as described. "Added to the pack" was
missing from the first version of this pack, or not said clearly enough; it is now in the README, and in the mockup where that screen is drawn.

## Frame around every page (`components/BackOffice.tsx`)

| No.  | What it is                                                                   | Who sees it                     | Where it is in the redesign                                                                                                      | Result            | Before | After |
| ---- | ---------------------------------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------ | ----- |
| W001 | Logo opens Home                                                              | Everyone                        | Top of the side menu, and the phone's top bar                                                                                    | Kept              |        |       |
| W002 | Business switcher                                                            | Someone in several businesses   | Box under the logo                                                                                                               | Moved             |        |       |
| W003 | Business name, when there is only one                                        | Everyone                        | Box under the logo, with the station line under it                                                                               | Moved             |        |       |
| W004 | Link: Shifts                                                                 | `shift.variance.approve.tier1`  | Menu, Operations                                                                                                                 | Moved             |        |       |
| W005 | Link: Needs attention                                                        | `sync.attention.view`           | Menu, Operations                                                                                                                 | Moved             |        |       |
| W006 | Link: Stations                                                               | `station.setup`                 | Menu, Setup ("My station" for one station)                                                                                       | Moved             |        |       |
| W007 | Link: Products                                                               | `station.setup`                 | Menu, Setup                                                                                                                      | Moved             |        |       |
| W008 | Link: Prices                                                                 | `station.setup`                 | Menu, Setup                                                                                                                      | Moved             |        |       |
| W009 | Link: Staff                                                                  | `staff.edit`                    | Menu, People                                                                                                                     | Moved             |        |       |
| W010 | Link: Devices                                                                | `device.register`               | Menu, People                                                                                                                     | Moved             |        |       |
| W011 | Link: Shift reports                                                          | `reports.station.view`          | Menu, Records                                                                                                                    | Moved             |        |       |
| W012 | Link: Audit log                                                              | `audit.log.view`                | Menu, Records                                                                                                                    | Moved             |        |       |
| W013 | Link: Notifications, with the number unread                                  | Everyone                        | Notifications button on every page head and in the phone's top bar; it opens the panel, whose "All notifications" opens the page | Moved             |        |       |
| W014 | Unread number changes by itself when a message arrives (live connection)     | Everyone                        | Same, on the Notifications button                                                                                                | Added to the pack |        |       |
| W015 | Name of the person signed in                                                 | Everyone                        | Foot of the menu, with the role                                                                                                  | Moved             |        |       |
| W016 | Sign out, which first stops push messages in this browser                    | Everyone                        | Foot of the menu; the push step stays                                                                                            | Added to the pack |        |       |
| W017 | Loading text, and an error with Try again, when the account cannot be loaded | Everyone                        | Full page, no menu                                                                                                               | Added to the pack |        |       |
| W018 | "No business" message with Sign out                                          | Someone whose memberships ended | Full page, no menu                                                                                                               | Added to the pack |        |       |
| W019 | Choose a business, and "You can no longer open that business"                | Someone in several businesses   | Full page, no menu                                                                                                               | Kept              |        |       |
| W020 | Sent to sign-in and back to the same page afterwards                         | Signed out                      | Same                                                                                                                             | Added to the pack |        |       |

## Home (`/`)

| No.  | What it is                                         | Who sees it          | Where it is in the redesign                                              | Result            | Before | After |
| ---- | -------------------------------------------------- | -------------------- | ------------------------------------------------------------------------ | ----------------- | ------ | ----- |
| W021 | "Welcome, {name}"                                  | Everyone             | The menu foot shows the name; the page title says which stations and day | Moved             |        |       |
| W022 | List of links to every page the person may open    | Everyone             | The side menu                                                            | Moved             |        |       |
| W023 | "There is nothing for you in the back office yet." | Someone with no page | Home, in place of the cards                                              | Added to the pack |        |       |

## Shifts (`/shifts`)

| No.  | What it is                                                                                      | Who sees it                    | Where it is in the redesign                                                 | Result            | Before | After |
| ---- | ----------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------- | ----------------- | ------ | ----- |
| W024 | Every shift waiting for a decision, from any day                                                | `shift.variance.approve.tier1` | Shifts, under Waiting; earlier days show their date                         | Kept              |        |       |
| W025 | Attendant, station, opened and closed times                                                     | Same                           | Table row and the panel's head                                              | Kept              |        |       |
| W026 | Every count: when, by whom, sales by the meters, card, transfer, expected, declared, difference | Same                           | Panel: Money shows the last count; "Counts and decisions" lists every count | Added to the pack |        |       |
| W027 | Every decision: approved or sent back, comment, by whom, when                                   | Same                           | Panel, "Counts and decisions"                                               | Added to the pack |        |       |
| W028 | Late price-change reading note                                                                  | Same                           | Panel, under Meters                                                         | Added to the pack |        |       |
| W029 | "Pump tests, left out of the sales"                                                             | Same                           | Panel, under Meters                                                         | Added to the pack |        |       |
| W030 | Comment, required, 300 characters at most                                                       | Who may decide                 | Panel                                                                       | Kept              |        |       |
| W031 | Button: Approve                                                                                 | Who may decide                 | Panel, "Approve difference"                                                 | Kept              |        |       |
| W032 | Button: Send back for a recount                                                                 | Who may decide                 | Panel                                                                       | Kept              |        |       |
| W033 | Why someone else decides: owner, another manager, recount                                       | Who may not decide             | Panel's sentence and the chip                                               | Kept              |        |       |
| W034 | "No shift is waiting for approval."                                                             | Same                           | Waiting tab, when empty                                                     | Added to the pack |        |       |
| W035 | Limits: closes by itself up to                                                                  | `company.settings.manage`      | Limits card on Shifts                                                       | Kept              |        |       |
| W036 | Limits: a manager approves up to                                                                | `company.settings.manage`      | Limits card on Shifts                                                       | Kept              |        |       |
| W037 | Button: Save limits, with its two error messages and the note on closed shifts                  | `company.settings.manage`      | Limits card on Shifts                                                       | Kept              |        |       |

## Shift reports (`/shift-reports`)

| No.  | What it is                                                                                         | Who sees it                   | Where it is in the redesign                                                                 | Result            | Before | After |
| ---- | -------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------- | ----------------- | ------ | ----- |
| W038 | Station list                                                                                       | `reports.station.view`        | Same page, filter row                                                                       | Kept              |        |       |
| W039 | Trading day picker, any day                                                                        | Same                          | Same page, filter row                                                                       | Kept              |        |       |
| W040 | Opens at the station and day a link asks for                                                       | Same                          | `?station=` and `?day=`; today's page has no such address, but the redesign's links need it | Added to the pack |        |       |
| W041 | Button: Print or save as PDF                                                                       | Same                          | Same page, page head                                                                        | Kept              |        |       |
| W042 | Printed page: business, station, trading day, Powered by Dip Ledger, and no menu, buttons or forms | Same                          | Print rules must hide the new menu, page head, panel, message and forms                     | Added to the pack |        |       |
| W043 | "Your role does not include this station's shift reports."                                         | Storekeeper                   | Same page                                                                                   | Added to the pack |        |       |
| W044 | Number of shifts of the day still open; "No shift of this day has closed."                         | `reports.station.view`        | Same page                                                                                   | Kept              |        |       |
| W045 | Whole station's card terminals: totals, card sales, difference, where it comes from, alert         | Same                          | Same page, first card                                                                       | Kept              |        |       |
| W046 | Form: a terminal's total for the station (terminal, total, Save total)                             | `mayEnter`                    | Same card                                                                                   | Kept              |        |       |
| W047 | Each shift: attendant, times, status, version number                                               | `reports.station.view`        | One card for each shift                                                                     | Kept              |        |       |
| W048 | "These figures are being corrected", with by whom, when and why                                    | Same                          | Shift card, amber box                                                                       | Kept              |        |       |
| W049 | Meters table: opening, closing, pump tests, sold, price or prices with "estimate", value           | Same                          | Shift card; stacked rows on phones                                                          | Kept              |        |       |
| W050 | Late price-change reading note                                                                     | Same                          | Shift card                                                                                  | Kept              |        |       |
| W051 | Money table, cash difference and "Attendant shortage, uncharged"                                   | Same                          | Shift card                                                                                  | Kept              |        |       |
| W052 | "Price corrected" table                                                                            | Same                          | Shift card                                                                                  | Kept              |        |       |
| W053 | Card terminals of that shift                                                                       | Same                          | Shift card                                                                                  | Kept              |        |       |
| W054 | Form: a terminal's total for that shift                                                            | `mayEnter`                    | Shift card                                                                                  | Kept              |        |       |
| W055 | Counts and approvals list                                                                          | `reports.station.view`        | Shift card                                                                                  | Kept              |        |       |
| W056 | Form: Reopen to correct, with a reason                                                             | `mayReopen`, closed shifts    | Shift card. The Shifts panel links here with "Open the full shift report"                   | Added to the pack |        |       |
| W057 | Form: Correct this shift (each opening and closing meter, card, transfer, cash)                    | `mayCorrect`, reopened shifts | Shift card, reached the same way                                                            | Added to the pack |        |       |
| W058 | Earlier versions, each opening to its figures and counts                                           | `reports.station.view`        | Shift card                                                                                  | Kept              |        |       |

## Stations (`/stations`)

| No.  | What it is                                                                                        | Who sees it     | Where it is in the redesign       | Result | Before | After |
| ---- | ------------------------------------------------------------------------------------------------- | --------------- | --------------------------------- | ------ | ------ | ----- |
| W059 | Table: code, name (link), address, local government and state, NMDPRA licence, Active or Archived | `station.setup` | Same page; stacked rows on phones | Kept   |        |       |
| W060 | Form: Add a station. Afterwards the new station opens                                             | `mayEdit`       | Same page, its own card           | Kept   |        |       |
| W061 | Fields: name, code, address, state, local government, latitude, longitude, licence                | `mayEdit`       | Form, one column                  | Kept   |        |       |
| W062 | Field: how sales are recorded, each sale or totals at close                                       | `mayEdit`       | Form                              | Kept   |        |       |

## One station (`/stations/{id}`)

| No.  | What it is                                                                                    | Who sees it                      | Where it is in the redesign                      | Result            | Before | After |
| ---- | --------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------ | ----------------- | ------ | ----- |
| W063 | Page itself, reached from the Stations table                                                  | `station.setup`                  | Same address; the menu marks Stations as current | Added to the pack |        |       |
| W064 | Link: All stations                                                                            | Same                             | Page head                                        | Kept              |        |       |
| W065 | Archived mark; address and licence as text for people who may not edit                        | Same                             | Page head                                        | Kept              |        |       |
| W066 | Tanks table: tank, product, capacity, low-level alert, dead stock, dip chart, status          | Same                             | Tanks card                                       | Kept              |        |       |
| W067 | Button: Change (a tank), Close                                                                | `mayEdit`                        | Opens a card under the table, as now             | Kept              |        |       |
| W068 | Tank form: name, capacity, low-level alert, dead stock, Save                                  | `mayEdit`                        | That card                                        | Kept              |        |       |
| W069 | Dip chart: rows typed or from a CSV file, problems by row, Save                               | `mayEdit`                        | That card                                        | Kept              |        |       |
| W070 | Button: Archive or Use again (a tank), asks first                                             | `mayEdit`                        | That card                                        | Kept              |        |       |
| W071 | Form: Add a tank, with its product                                                            | `mayEdit`                        | Tanks card                                       | Kept              |        |       |
| W072 | Pumps table: pump, status with reason and since when, nozzle, tank, starting meter, meter now | `station.setup`                  | Pumps card                                       | Kept              |        |       |
| W073 | Button: Change (a pump)                                                                       | `mayEdit` or `maySetPumpService` | Opens a card, as now                             | Kept              |        |       |
| W074 | Button: Take out of service with a reason, or Put back                                        | `maySetPumpService`              | That card; a manager sees this part only         | Kept              |        |       |
| W075 | Pump name, Save                                                                               | `mayEdit`                        | That card                                        | Kept              |        |       |
| W076 | Each nozzle: name, tank, Save, Archive or Use again                                           | `mayEdit`                        | That card                                        | Kept              |        |       |
| W077 | Meter reset: old final reading, new start, reason, photo                                      | `mayEdit`                        | That card                                        | Kept              |        |       |
| W078 | Show earlier resets, with a link to each photo                                                | `mayEdit`                        | That card                                        | Kept              |        |       |
| W079 | Form: Add a nozzle                                                                            | `mayEdit`                        | That card                                        | Kept              |        |       |
| W080 | Button: Archive or Use again (a pump)                                                         | `mayEdit`                        | That card                                        | Kept              |        |       |
| W081 | Form: Add a pump, with nozzles and "Another nozzle"; "Add a tank first"                       | `mayEdit`                        | Pumps card                                       | Kept              |        |       |
| W082 | Station details form, Save; Archive or Use again (the station)                                | `mayEdit`                        | Last card                                        | Kept              |        |       |

## Products (`/products`)

| No.  | What it is                                                                         | Who sees it               | Where it is in the redesign                             | Result | Before | After |
| ---- | ---------------------------------------------------------------------------------- | ------------------------- | ------------------------------------------------------- | ------ | ------ | ----- |
| W083 | Tabs: Mart items, Fuel products, Categories and custom fields, Import              | `station.setup`           | Shared switch at the top; it scrolls or wraps on phones | Kept   |        |       |
| W084 | Search by name, brand, SKU or barcode; category filter; Active or Archived; Search | Same                      | Filter row                                              | Kept   |        |       |
| W085 | Items table: item, brand, category, SKU, unit, VAT, Open                           | Same                      | Card; stacked rows on phones                            | Kept   |        |       |
| W086 | Previous, Next and "x to y of z"                                                   | Same                      | Under the table                                         | Kept   |        |       |
| W087 | Button: Add an item                                                                | `mayEdit`                 | Page head of the tab                                    | Kept   |        |       |
| W088 | Item form: name, category, brand, SKU, barcodes, base unit, VAT, track expiry      | `mayEdit`                 | Card, one column                                        | Kept   |        |       |
| W089 | Item form: pack units, add and remove                                              | `mayEdit`                 | Same form                                               | Kept   |        |       |
| W090 | Item form: size, grade, colour, with suggestions                                   | `mayEdit`                 | Same form                                               | Kept   |        |       |
| W091 | Item form: reorder level for each station; custom fields                           | `mayEdit`                 | Same form                                               | Kept   |        |       |
| W092 | Item read only                                                                     | Who may not edit          | Same card, no buttons                                   | Kept   |        |       |
| W093 | Button: Archive or Use again (an item), asks first                                 | `mayEdit`                 | Same card                                               | Kept   |        |       |
| W094 | Fuel products table, Rename, Activate or Deactivate                                | `mayEdit` for the buttons | Card                                                    | Kept   |        |       |
| W095 | Form: Add a fuel product, name and unit                                            | `mayEdit`                 | Card                                                    | Kept   |        |       |
| W096 | Buttons that add a starter category                                                | `mayEdit`                 | Categories card                                         | Kept   |        |       |
| W097 | Categories: Add, Rename, Archive or Use again                                      | `mayEdit`                 | Categories card                                         | Kept   |        |       |
| W098 | Custom fields: Add, Rename, Archive or Use again, and the limit on their number    | `mayEdit`                 | Custom fields card                                      | Kept   |        |       |
| W099 | Import: Download template                                                          | Owner, accountant         | Import card                                             | Kept   |        |       |
| W100 | Import: choose a file, Check file, errors by row and column, preview               | Same                      | Import card                                             | Kept   |        |       |
| W101 | Import: warning about items without a price; Import N items                        | Same                      | Import card                                             | Kept   |        |       |
| W102 | "Only the owner or the accountant imports items."                                  | Others                    | Import card                                             | Kept   |        |       |

## Prices (`/prices`)

| No.  | What it is                                                                                             | Who sees it             | Where it is in the redesign                | Result | Before | After |
| ---- | ------------------------------------------------------------------------------------------------------ | ----------------------- | ------------------------------------------ | ------ | ------ | ----- |
| W103 | Tabs: Fuel prices, Mart prices, History                                                                | `station.setup`         | Shared switch                              | Kept   |        |       |
| W104 | Price table: company price, a column for each station, next change                                     | Same                    | Card; one block for each product on phones | Kept   |        |       |
| W105 | Button: Return to company price, with the list of schedules it cancels                                 | `price.station.end`     | Price table; same question first           | Kept   |        |       |
| W106 | Scheduled prices, with Cancel, asks first                                                              | Who may set or end them | Card                                       | Kept   |        |       |
| W107 | Form: Set a price: product, sold as, price, company or chosen stations with All stations, starts, ends | `maySet`                | Card                                       | Kept   |        |       |
| W108 | Mart: search an item, choose it, Choose another                                                        | `station.setup`         | Card                                       | Kept   |        |       |
| W109 | History: product and station filters                                                                   | Same                    | Filter row                                 | Kept   |        |       |
| W110 | History table: from, product, where, old, new, set by and when, ended or cancelled by                  | Same                    | Card                                       | Kept   |        |       |
| W111 | Button: Export CSV                                                                                     | Same                    | Filter row                                 | Kept   |        |       |
| W112 | Newer, Older and the total                                                                             | Same                    | Under the table                            | Kept   |        |       |

## Staff (`/staff`)

| No.  | What it is                                                             | Who sees it                 | Where it is in the redesign   | Result | Before | After |
| ---- | ---------------------------------------------------------------------- | --------------------------- | ----------------------------- | ------ | ------ | ----- |
| W113 | Table: name, staff number, email, roles, status, Manage                | `staff.edit`                | Card; stacked rows on phones  | Kept   |        |       |
| W114 | Manage: roles with Remove; Give role with the place                    | Same                        | Card, as now                  | Kept   |        |       |
| W115 | Manage: Reset PIN, showing the temporary PIN once                      | Same                        | Same card                     | Kept   |        |       |
| W116 | Manage: Unlock on a device                                             | Same, and `device.register` | Same card                     | Kept   |        |       |
| W117 | Manage: Deactivate with a reason, asks first; Reactivate with a reason | Same                        | Same card                     | Kept   |        |       |
| W118 | Form: Invite someone: name, email, role                                | `staff.invite`              | Card                          | Kept   |        |       |
| W119 | Invite code and QR code, shown once, with its expiry                   | `staff.invite`              | Same card; must fit at 360 px | Kept   |        |       |
| W120 | Invitations table, Revoke                                              | `staff.edit`                | Card                          | Kept   |        |       |

## Devices (`/devices`)

| No.  | What it is                                                                                                           | Who sees it       | Where it is in the redesign   | Result | Before | After |
| ---- | -------------------------------------------------------------------------------------------------------------------- | ----------------- | ----------------------------- | ------ | ------ | ----- |
| W121 | Form: Register a device: station, name, Get code                                                                     | `device.register` | Card                          | Kept   |        |       |
| W122 | Device code, QR code, instructions, Done                                                                             | Same              | Same card; must fit at 360 px | Kept   |        |       |
| W123 | "There is no station you can register at"                                                                            | Same              | Same card                     | Kept   |        |       |
| W124 | Table: device, station, registered, last synced, waiting to upload, version, battery, clock with its warning, status | Same              | Card; stacked rows on phones  | Kept   |        |       |
| W125 | Button: Revoke, asks first                                                                                           | `device.revoke`   | Table                         | Kept   |        |       |

## Needs attention (`/attention`)

| No.  | What it is                                                                | Who sees it                           | Where it is in the redesign  | Result | Before | After |
| ---- | ------------------------------------------------------------------------- | ------------------------------------- | ---------------------------- | ------ | ------ | ----- |
| W126 | Table: received, station, device, made by, made at, what happened, reason | `sync.attention.view`                 | Card; stacked rows on phones | Kept   |        |       |
| W127 | Details: the whole record, opened and closed                              | Same                                  | Table row                    | Kept   |        |       |
| W128 | Buttons: Approve, Refuse                                                  | `sync.attention.decide`, held uploads | Table row                    | Kept   |        |       |
| W129 | Decision form: note or reason, Cancel                                     | Same                                  | Under the row, as now        | Kept   |        |       |
| W130 | Text when there is nothing                                                | `sync.attention.view`                 | Card                         | Kept   |        |       |

## Audit log (`/audit`)

| No.  | What it is                                                                            | Who sees it            | Where it is in the redesign                         | Result | Before | After |
| ---- | ------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------- | ------ | ------ | ----- |
| W131 | Filters: from, to, station, action, record type, record id, Search                    | `audit.log.view`       | Filter row; stacked on phones                       | Kept   |        |       |
| W132 | Filter: who                                                                           | Same, and `staff.edit` | Filter row                                          | Kept   |        |       |
| W133 | Button: Export CSV                                                                    | `audit.log.view`       | Filter row                                          | Kept   |        |       |
| W134 | Table: when, who, station, action, record, before, after, reason; "No entries match." | Same                   | Card; before and after wrap, stacked rows on phones | Kept   |        |       |

## Notifications (`/notifications`)

| No.  | What it is                                                                         | Who sees it            | Where it is in the redesign         | Result            | Before | After |
| ---- | ---------------------------------------------------------------------------------- | ---------------------- | ----------------------------------- | ----------------- | ------ | ----- |
| W135 | List: title, time, New, text, detail; "Nothing yet."                               | Everyone               | Same page, Inbox card               | Kept              |        |       |
| W136 | Button: Mark all as read                                                           | Everyone               | Inbox card                          | Kept              |        |       |
| W137 | Link: Open, to the page it is about, and marks it read                             | Who may open that page | Each row, and each row of the panel | Added to the pack |        |       |
| W138 | Button: Mark as read                                                               | Everyone               | Each unread row                     | Added to the pack |        |       |
| W139 | Push messages in this browser: Turn on here, Turn off here, blocked, not available | Everyone               | Settings, How to tell me            | Moved             |        |       |
| W140 | Table: tell me when, by inbox, push and email, with "Always on"                    | Everyone               | Settings, How to tell me            | Moved             |        |       |
| W141 | Emails and push messages open this page                                            | Everyone               | Same address                        | Kept              |        |       |

## Before signing in, and other pages

| No.  | What it is                                                                          | Who sees it     | Where it is in the redesign | Result            | Before | After |
| ---- | ----------------------------------------------------------------------------------- | --------------- | --------------------------- | ----------------- | ------ | ----- |
| W142 | Sign in with a password: email, password                                            | Signed out      | Same page, no menu          | Kept              |        |       |
| W143 | Sign in with an email code: email, Send code, code                                  | Signed out      | Same page, no menu          | Kept              |        |       |
| W144 | Accept an invitation: Accept, choose a password, "you have joined", link to sign in | Someone invited | Same page, no menu          | Added to the pack |        |       |
| W145 | Error page: Try again, Back to the start                                            | Everyone        | Same, new look              | Added to the pack |        |       |
| W146 | Page not found: Back to the start                                                   | Everyone        | Same, new look              | Added to the pack |        |       |

## On every page

| No.  | What it is                                                              | Who sees it       | Where it is in the redesign                                      | Result            | Before | After |
| ---- | ----------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------- | ----------------- | ------ | ----- |
| W147 | The result of an action, good or bad; errors stay until the next action | Everyone          | Success as a message; an error stays on the page beside the form | Added to the pack |        |       |
| W148 | Problems listed by row and column                                       | Import, dip chart | Same place                                                       | Kept              |        |       |
| W149 | Question before archive, revoke, deactivate, cancel                     | Who may do it     | Same questions, in a dialog that can be closed with Escape       | Added to the pack |        |       |
