<!--
  Exported 14 Dec 2026 from the PRD Claude Doc (rev 48), word for word; back in step with the Doc at rev 74 on 19 Dec 2026. This file is the
  build reference inside the repo. Changes to requirements are agreed with the product owner
  and made here by PR; do not edit requirement text as a side effect of feature work.
  Updated 19 Dec 2026 with the product owner's 18–19 Dec decisions (one AI add-on, offline
  sign-in, Needs attention permissions, station price end and cancel, import prices, app version gate).
  Updated 22 Dec 2026: NFR-25 (branded outputs take the brand tokens; tenant documents are headed by the tenant), wording agreed by the CTO.
  Updated 2 Jan 2027: the sentences of docs/PRD-GAPS.md, each at its requirement (all but Nos. 113, 119 and 126), and three more, agreed by the CTO.
-->

# Dip Ledger PRD (all phases)

Dec 13, 2026 · @Obiorah

## Overview

Dip Ledger is a multi-tenant SaaS product that lets Nigerian petrol station businesses prove, every shift and every day, that each litre and each naira is accounted for. Phase 1 goes live at the first pilot station on Monday 15 February 2027; Phases 2 and 3 are specified here to the same depth so they can be built from this document without a second requirements pass.

This PRD is derived from Dip Ledger: feature spec and tech stack (background only; not in the repo). Where the two differ, this PRD is the build reference and the spec is the background. The companion technical brief (stack, data model, tenancy and offline rules) is the repository's CLAUDE.md, with detail in docs/ARCHITECTURE.md.

### How to read this document

- Every requirement has an ID: module code plus number, e.g. **SHF-07**. Pull requests, tests and issues cite these IDs.
- User stories follow "As a \[role\], I want \[capability\] so that \[outcome\]" and carry a story ID, e.g. **SHF-S3**.
- Acceptance criteria (ACs) are written to be turned directly into automated tests. "Must" is mandatory for the phase; "Should" may slip to the next release within the same phase with product owner approval.
- Statements marked **\[Assumption\]** are reasonable defaults that the pilot may prove wrong. They are listed again under Open questions and assumptions, and are reviewed at each phase gate.
- Money is in naira (₦) and stored in kobo; volumes are in litres and stored in millilitres; times are shown in Lagos time (WAT, UTC+1).

### Product goals

| Goal | Measure | Target |
| --- | --- | --- |
| Catch cash leakage at the forecourt | Shifts closed with a computed variance and an approval decision | 100% of shifts at live stations |
| Catch fuel loss in tanks | Tanks with a daily wet-stock reconciliation | 100% of active tanks, every trading day |
| Give owners one view of all stations | Owner opens the multi-station dashboard | At least 5 days a week per pilot owner |
| Keep trading through outages | Sales recorded while offline that later sync without loss | 100% (zero lost transactions) |
| Be a sellable SaaS product | New business signs up, sets up a station and pays without help | Under 2 hours from sign-up to first shift |
| Control spending (Phase 2) | Expenses and pay runs that went through an approval chain | 100% above each tenant's auto-approve limit |
| Control bulk credit (Phase 2) | Credit sales made over limit without a logged override | Zero |
| Cut delivery losses (Phase 3) | Deliveries with loaded vs delivered litres and transit loss recorded | 100% of dispatched deliveries |

### Phases at a glance

| Phase | Theme | Modules | Target window | Gate to start the next phase |
| --- | --- | --- | --- | --- |
| 1 | Sellable station control | Platform foundations, station setup, fuel shifts, wet stock, mart POS, mart inventory, simple expenses, notifications, reports and compliance outputs, sign-up and onboarding, subscriptions, platform admin | 14 Dec 2026 to 14 Feb 2027 (9 weeks); go-live 15 Feb 2027 | Pilot stations run 4 consecutive weeks on Dip Ledger without paper; at least 1 paying tenant |
| 2 | Money out and bulk money in | Approval engine, full expenses and budgets, payroll (monthly, daily-wage, commission), wholesale customers and credit, quotes and price lists, mart wholesale (lubricants, auto consumables, FMCG) by unit, pack or carton, bulk orders (station tank and depot-direct), invoicing and virtual accounts, accounting exports, custom roles, compliance registers, AI assistance (paid add-on) | About 10 weeks after the Phase 1 gate **\[Assumption\]** | 2 tenants run a full monthly payroll and a month of wholesale credit sales in Dip Ledger |
| 3 | Logistics and scale | Truck fleet (owned and hired), dispatch and proof of delivery, fleet cards and vouchers, customer portal, custom reports, open API and webhooks, e-invoicing adapter, tank gauge adapter, local-language labels, scale-out, AI insight and planning (with the same AI add-on) | About 10 weeks after the Phase 2 gate **\[Assumption\]** | General availability |

### Out of scope for all phases

- POS terminal integrations (Moniepoint, Zenith or any bank terminal). Card is a payment method the attendant taps; the terminal reference is optional.
- SMS and WhatsApp messaging. Notifications go by push, in-app and email only.
- iOS station app. Owners use the web back office on any phone browser.
- Direct sync with an accounting package (exports only) until paying customers ask for a specific one.
- Direct submission to NMDPRA systems until a format or interface is confirmed.
- Collecting tenants' customer money through Dip Ledger's own Paystack account (no subaccounts or split payments). Customers pay the business directly (BR-COL-01).
- AI that posts, approves or changes records on its own, and AI features while offline (BR-AI-01, BR-AI-02).

## Users, roles and permissions

Access is granted by permission, never by role name: each role is a named bundle of permissions, scoped to one or more stations or to the whole company. The matrix below is the default bundle every new tenant gets; Growth and Enterprise tenants can copy, rename and edit roles from Phase 2 (module ROL).

### Roles

| Role | Phase | Works on | Scope | Login |
| --- | --- | --- | --- | --- |
| Owner (tenant admin) | 1 | Web, phone browser, Android app | Company | Email + password or email code |
| Station manager | 1 | Android app, web | Assigned stations | Email login on web; PIN on shared device |
| Pump attendant | 1 | Android app | Assigned station | PIN on shared device |
| Mart cashier | 1 | Android app | Assigned station | PIN on shared device |
| Storekeeper | 1 | Android app | Assigned stations | PIN on shared device |
| Accountant | 1 | Web | Company or assigned stations | Email |
| HR / payroll officer | 2 | Web | Company | Email |
| Sales officer (wholesale) | 2 | Web | Company or assigned stations | Email |
| Dispatch officer | 3 | Web, Android app | Company or assigned depots/stations | Email; PIN on shared device |
| Driver | 3 | Android app (own phone) | Assigned trips only | Invite code + PIN |
| Customer portal user | 3 | Web | One wholesale customer account | Email |
| Platform admin | 1 | Admin console | All tenants (metadata); tenant data only with consent | Email + mandatory TOTP |

Every staff member, whatever their role, also has the self-service permissions: see own profile, raise an expense request or salary advance (Phase 2), view own payslips (Phase 2).

### Default permissions matrix

Key: **C** = company-wide, **S** = own stations only, **O** = own records only, **–** = no access. Columns: Own = Owner, Mgr = Station manager, Att = Attendant, Csh = Cashier, Stk = Storekeeper, Acc = Accountant, HR = HR/payroll, Sal = Sales officer, Dsp = Dispatch officer.

| Permission | Phase | Own | Mgr | Att | Csh | Stk | Acc | HR | Sal | Dsp |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| company.settings.manage | 1 | C | – | – | – | – | – | – | – | – |
| subscription.manage | 1 | C | – | – | – | – | – | – | – | – |
| staff.invite / staff.edit | 1 | C | S | – | – | – | – | C | – | – |
| device.register / device.revoke | 1 | C | S | – | – | – | – | – | – | – |
| sync.attention.view / sync.attention.decide (DEV-09 Needs attention; decided 18–19 Dec 2026) | 1 | C | S | – | – | – | – | – | – | – |
| station.setup (tanks, pumps, nozzles) | 1 | C | S (view) | – | – | – | C (view) | – | – | – |
| product.catalogue.manage | 1 | C | – | – | – | – | C | – | – | – |
| price.set (fuel and mart) | 1 | C | – | – | – | – | – | – | – | – |
| price.station.end (end a station price, "Return to company price"; BR-PRC-01, 19 Dec 2026) | 1 | C | S | – | – | – | – | – | – | – |
| pump.service.set (pump in or out of service; SET-06, 19 Dec 2026) | 1 | C | S | – | – | – | – | – | – | – |
| shift.open / shift.close | 1 | C | S | O (own nozzles) | – | – | – | – | – | – |
| fuel.sale.record | 1 | C | S | O | – | – | – | – | – | – |
| shift.variance.approve (tier 1) | 1 | C | S | – | – | – | – | – | – | – |
| shift.variance.approve (tier 2) | 1 | C | – | – | – | – | – | – | – | – |
| shift.reopen | 1 | C | – | – | – | – | – | – | – | – |
| tank.dip.record / pump.test.record | 1 | C | S | – | – | S | – | – | – | – |
| delivery.receive | 1 | C | S | – | – | S | – | – | – | – |
| mart.sale.record | 1 | C | S | – | O | – | – | – | – | – |
| mart.return / mart.void | 1 | C | S | – | O (request) | – | – | – | – | – |
| mart.discount.override | 1 | C | S | – | – | – | – | – | – | – |
| till.open / till.close | 1 | C | S | – | O | – | – | – | – | – |
| purchase.order.create | 1 | C | S | – | – | S | C | – | – | – |
| goods.receive / stock.count / stock.writeoff.request | 1 | C | S | – | – | S | – | – | – | – |
| stock.adjustment.approve | 1 | C | S (below limit) | – | – | – | C | – | – | – |
| stock.transfer | 1 | C | S | – | – | S | – | – | – | – |
| supplier.manage | 1 | C | – | – | – | – | C | – | – | – |
| expense.request | 1 | C | S | O | O | O | C | O | O | O |
| expense.approve | 1 | C | S (within limit) | – | – | – | C (within limit) | – | – | – |
| reports.station.view | 1 | C | S | – | – | S (stock only) | C | – | S (sales only) | – |
| reports.company.view / export | 1 | C | – | – | – | – | C | – | – | – |
| audit.log.view | 1 | C | S | – | – | – | C | – | – | – |
| approval.rules.manage | 2 | C | – | – | – | – | – | – | – | – |
| budget.manage | 2 | C | – | – | – | – | C | – | – | – |
| payroll.staff.records | 2 | C | S (view) | – | – | – | – | C | – | – |
| payroll.run.prepare | 2 | C | – | – | – | – | – | C | – | – |
| payroll.run.review | 2 | C | – | – | – | – | C | – | – | – |
| payroll.run.approve | 2 | C | – | – | – | – | – | – | – | – |
| attendance.record | 2 | C | S | – | – | – | – | C | – | – |
| customer.account.manage | 2 | C | – | – | – | – | C | – | C | – |
| credit.limit.set | 2 | C | – | – | – | – | – | – | – | – |
| credit.override | 2 | C | – | – | – | – | – | – | – | – |
| quote.create / order.create | 2 | C | S | – | – | – | – | – | C | – |
| order.loading.record (fuel loading and mart picking) | 2 | C | S | – | – | S | – | – | – | C |
| order.delivery.confirm | 2 | C | S | – | – | S | – | – | C | C |
| order.confirmation.send / proforma.issue | 2 | C | S | – | – | – | C | – | C | – |
| payment.provider.manage (connect own Paystack) | 2 | C | – | – | – | – | – | – | – | – |
| mart.trade.sale (customer price at POS) | 2 | C | S | – | O | – | – | – | C | – |
| mart.pricelist.manage (group and customer prices) | 2 | C | – | – | – | – | – | – | C | – |
| ai.settings.manage (turn AI features on, caps) | 2 | C | – | – | – | – | – | – | – | – |
| ai.assistant.use (suggestions, Q&A, briefings) | 2 | C | S | – | – | S | C | C | C | C |
| invoice.issue / payment.record | 2 | C | – | – | – | – | C | – | C (record only) | – |
| accounting.export | 2 | C | – | – | – | – | C | – | – | – |
| roles.manage | 2 | C | – | – | – | – | – | – | – | – |
| compliance.registers.manage | 2 | C | S | – | – | – | C | – | – | – |
| fleet.manage (trucks, hauliers, drivers) | 3 | C | – | – | – | – | – | – | – | C |
| trip.dispatch / trip.close | 3 | C | – | – | – | – | – | – | – | C |
| fleetcard.manage | 3 | C | – | – | – | – | C | – | C | – |
| api.keys.manage / webhooks.manage | 3 | C | – | – | – | – | – | – | – | – |

Drivers (Phase 3) hold only trip.view (O), trip.loading.record (O) and trip.delivery.confirm (O). Customer portal users (Phase 3) hold only their own account's orders, statements, invoices and payments.

### Permission rules

1. **ROLE-01** A user can hold different roles at different stations of the same tenant (e.g. manager at Station A, attendant at Station B). Effective permissions are evaluated per station.
2. **ROLE-02** Every API endpoint and every PowerSync upload handler checks the permission and the station scope on the server. Hiding a button in the UI is never the only control.
3. **ROLE-03** Nobody can approve a request, variance, adjustment or pay run they raised or are the subject of (BR-APR-04).
4. **ROLE-04** The Owner role cannot be removed from the last remaining owner of a tenant.
5. **ROLE-05** Permission changes take effect on the server immediately and on devices at the next sync; a revoked device or deactivated user is blocked on the device at next sync and its unsynced records are still accepted and flagged for review.
6. **ROLE-06** A user who belongs to two tenants (e.g. an outside accountant) sees a tenant switcher; no screen ever mixes data from two tenants.
7. **ROLE-07** Platform admins have no tenant data access by default. Support access requires the owner's time-limited consent (ADM-06) and every read is logged.

## Key business rules

These rules are shared by several modules and live in one shared package (`packages/domain`) used by the app, the web and the API, so every surface computes the same number. Defaults below are tenant settings unless marked fixed.

### Numbers and rounding (fixed)

1. **BR-NUM-01** Money is stored as integer kobo (₦1 = 100 kobo). Volumes are stored as integer millilitres; other units as integer thousandths of the base unit (grams for kg, litres for scm). No floating point in any stored value or business calculation.
2. **BR-NUM-02** Amount = quantity × unit price, computed in integers and rounded half-up to the nearest kobo once per line, never per sub-step.
3. **BR-NUM-03** Meter readings are stored as entered, to 2 decimal places of a litre (the precision of station totaliser meters) **\[Assumption\]**, converted to millilitres for arithmetic.
4. **BR-NUM-04** All timestamps are stored in UTC; the trading day runs from the tenant's day-start time (default 06:00 WAT) to the same time next day, and every record belongs to the trading day in which it happened. A shift or till, with all its sales, cash and stock, belongs to the trading day in which it was opened, also when it runs past the start of the next day.

### Fuel shift reconciliation

1. **BR-SHF-01** A shift belongs to one station, one attendant and one or more nozzles. A nozzle can be in at most one open shift at a time. When two phones that were offline opened the same nozzle, and the earlier shift is closed already when the later one arrives, the later record is taken and a manager is told (SHF-14).
2. **BR-SHF-02** Litres sold per nozzle = closing meter − opening meter − pump-test litres returned to tank during the shift.
3. **BR-SHF-03** The opening meter of a nozzle must equal the closing meter of its previous shift. A different value is accepted only with a reason and is raised as a meter-mismatch alert (SHF-14). A wrong closing meter is corrected only after an owner reopened the shift (SHF-17). A recount counts the money again and never changes a meter. Reasons come from fixed lists that end with "Other", which needs a typed reason. For a meter mismatch: the last reading was wrong; fuel was sold between shifts; pump repaired or recalibrated; meter reset after a power cut; pump sealed by an inspector; other.
4. **BR-SHF-04** Expected sales value = Σ over nozzles and price segments of (litres sold in the segment × price in force for the segment).
5. **BR-SHF-05** A price change that takes effect during an open shift splits it into price segments. The app prompts for an interim meter reading on every affected nozzle at the effective time; sales keep flowing at the new price, but the shift cannot close until each affected nozzle has an interim reading. A reading entered more than 30 minutes after the effective time is marked as an estimate, and the shift is flagged "late price-change reading".
6. **BR-SHF-06** Expected cash = expected sales value − card sales − transfer sales − account (credit/prepaid) sales − fleet-card sales (Phase 3) − approved petty-cash expenses paid from this shift's cash.
7. **BR-SHF-07** Cash variance = declared cash − expected cash. Negative is a shortage, positive an overage.
8. **BR-SHF-08** Variance approval bands (tenant setting): |variance| ≤ tier-1 threshold (default ₦1,000) closes automatically; above tier 1 and up to tier-2 threshold (default ₦10,000) needs station manager approval with a reason; above tier 2 needs owner approval. From Phase 2 the bands are approval rules in the engine (APR) with the same defaults.
9. **BR-SHF-09** Card reconciliation: at shift or day close the manager enters each terminal's end-of-day card total. Card difference = terminal total − card sales recorded. It is shown separately from cash variance and alerts when |difference| > ₦500 (default). A card sale does not name its terminal. A shift that used a terminal with a day total is checked whole in the day's card difference. A terminal total that replaces an earlier one needs a reason. The report shows it as corrected, with the total before. After the trading day has ended only an owner may replace one. A shop till's card sales are checked against the terminal totals of the till, entered at its close.
10. **BR-SHF-10** Transfer sales are reconciled later against the bank statement in the back office (RPT-09); they never change the shift's cash variance after close.
11. **BR-SHF-11** Two recording modes per station: per-transaction (each sale rung up) and totals (attendant enters totals per payment method at close). In totals mode, cash sales = expected sales value − non-cash totals entered.
12. **BR-SHF-12** A closed shift is immutable. Corrections are made by an owner reopening it (with reason), which reverses and re-posts its records; both versions stay in the audit trail. After an owner has reopened a shift, the owner or a manager of that station enters the corrections: meters, cash, terminal totals, pump tests and sales. The station, attendant and times never change. Whoever corrected may not approve the new variance.
13. **BR-SHF-13** A shortage can be charged to the attendant only after approval, and only through payroll (Phase 2). Until then it is recorded as "attendant shortage, uncharged".

### Wet stock and deliveries

1. **BR-WET-01** Tank volume from a dip = linear interpolation of the tank's calibration chart (dip in mm → litres). Dips outside the chart's range are rejected.
2. **BR-WET-02** Daily expected closing stock = opening stock (previous day's closing dip) + litres received + transfers in − meter sales (net of pump tests) − bulk sales drawn from the tank − transfers out. Without a closing dip the day before, the day's own opening dip is its opening stock. Without either, the opening stock is missing; it is never estimated.
3. **BR-WET-03** Daily stock variance = closing dip volume − expected closing stock. Variance % = variance ÷ litres dispensed that day. Alert when |variance %| exceeds the product tolerance (defaults: PMS 0.5%, AGO 0.3%, DPK 0.3%, LPG 1.0% **\[Assumption\]**). On a day with nothing dispensed, any variance is a gain or a loss.
4. **BR-WET-04** Received litres = (dip after discharge − dip before discharge) + meter sales from that tank during discharge. Short delivery = waybill litres − received litres; a claim is raised when short delivery > delivery tolerance (default 0.3% of waybill litres). Sales during a discharge come from the meters of every nozzle of the tank, read before and after, or from "Nothing was sold".
5. **BR-WET-05** Temperature correction is not applied in Phases 1–2; volumes are observed litres. Phase 3 adds optional correction to 15°C when a tank gauge supplies temperature **\[Assumption\]**.
6. **BR-WET-06** Fuel cost is weighted average cost per station and product, recalculated on each received delivery: new cost = (stock on hand × old cost + received litres × delivered unit cost) ÷ (stock on hand + received litres). Delivered unit cost = (product cost + freight + other landed costs) ÷ received litres. The product cost is the cost per litre × the waybill litres. A short delivery raises the delivered cost of each litre received. Fuel that arrives by transfer brings the sending station's average cost of that moment, and the average of the receiving station is worked out again, as for shop goods. Without a cost at the sending station it is "not recorded" at the receiving one, never 0.00; a cost added later flows on, as for a delivery.
7. **BR-WET-07** Stock can go negative in the books (sales recorded before a delivery syncs) but every negative balance raises an alert.

### Mart stock and cost

1. **BR-MRT-01** Mart cost is weighted average per station and item, recalculated on each goods receipt (same formula as BR-WET-06). Unit costs on orders, receipts and opening stock include VAT: they are what the business pays.
2. **BR-MRT-02** Units convert by fixed factors per item (e.g. 1 carton = 12 packs = 24 bottles). Stock is held in the item's base unit.
3. **BR-MRT-03** Open-drum lubricant sales are in litres from a drum item; a drum opened is converted to its litres at the time it is opened. Items with a litre or a kg as base unit are sold to 0.1 of it; all others in whole units. Whoever may count stock may record a drum as opened. One recorded by mistake is put right by a count of both items.
4. **BR-MRT-04** Till variance = declared cash − (cash sales − cash refunds − petty cash paid from till + float). Same approval bands as BR-SHF-08, separately configurable. The till's variance bands start at ₦1,000 and ₦10,000. A refund by card or transfer is taken off that method's total at till close.
5. **BR-MRT-05** Stock count variance = counted − system quantity at the count's snapshot time; sales made during the count are added back so a count does not need the till closed.
6. **BR-MRT-06** VAT (7.5% default, platform-maintained) applies per item according to its VAT status; prices are VAT-inclusive at the till and VAT is derived for reports.

### Pricing

1. **BR-PRC-01** Every price has a product, a scope (company or station), an effective date-time and the user who set it. The price in force is the latest effective price for the most specific scope (station beats company). A second price with the same product, scope and effective date-time is refused. A station price may have an end date-time; after it ends the company price applies. "Return to company price" ends the station's price now and, after the user confirms, cancels that station's scheduled (future) prices for the product; it needs price.station.end. A scheduled price can be cancelled before it starts, recording who cancelled it and when; a started price is never edited, and a wrong scheduled price is corrected by cancelling it and setting a new one. (Updated 19 Dec 2026.)
2. **BR-PRC-02** Price changes may be future-dated; devices receive them on sync and apply them at the effective time using the device clock checked against server time (DEV-04). A sale made at an out-of-date price is accepted, valued at the price in force when it was made, and marked "price corrected" with the price the device used.
3. **BR-PRC-03** Wholesale fuel prices resolve in this order: a valid quote for the customer, the customer's negotiated price, the customer group's volume-tier price, then the station's pump price (Phase 2). Mart wholesale prices resolve by BR-MWH-02.

### Approvals (Phase 1 subset, full engine in Phase 2)

1. **BR-APR-01** A rule matches on request type, station, category and amount band. When several match, the most specific wins (station + category > station > category > tenant default).
2. **BR-APR-02** A chain is an ordered list of steps; each step is one named user, any one member of a role, or all members of a role. Requests at or below the rule's auto-approve amount are approved instantly and logged.
3. **BR-APR-03** Any rejection ends the request. Approvers may ask for changes, which returns it to the requester with the chain restarting from step 1.
4. **BR-APR-04** A person cannot approve a request they raised or that pays them. That step passes to the next eligible approver; if none remains, it goes to the owner. Where the tenant has more than one owner, an owner's own request goes to another owner; only a sole owner's own request is auto-approved, labelled "owner self-approved", kept in a list of owner self-approvals that can be counted, and listed in the weekly owner report.
5. **BR-APR-05** Reminder after the step's response time (default 12 hours); escalation to the next step, or the owner, after twice that time.
6. **BR-APR-06** Delegation: an approver can delegate to a named user for a date range; delegated approvals record both names.
7. **BR-APR-07** The amount approved is locked. A change of more than ₦0 to amount, payee or station restarts the chain.

### Credit and prepaid accounts (Phase 2)

1. **BR-CRD-01** Available credit = credit limit − outstanding balance − value of approved orders not yet invoiced.
2. **BR-CRD-02** An account goes on hold automatically when available credit < 0 or any invoice is overdue by more than the grace days (default 7). On hold, new credit sales and orders are blocked.
3. **BR-CRD-03** Only an owner (credit.override) can allow a sale over limit or on hold, with a reason; the override covers one order only.
4. **BR-CRD-04** Prepaid accounts sell against the wallet balance; a sale may not take the wallet below zero.
5. **BR-CRD-05** Offline at a station, the device uses the last synced available credit and allows sales up to a per-customer offline allowance (default ₦50,000). Beyond it, a manager PIN is required and the sale is flagged for review.
6. **BR-CRD-06** Balances are always recomputed on the server from synced transactions; device balances are a cache.
7. **BR-CRD-07** Payments are allocated to the oldest open invoice first unless the user allocates them manually.

### Subscriptions

1. **BR-SUB-01** New tenants get a 30-day trial with Growth features and up to 3 stations.
2. **BR-SUB-02** At trial end without a plan, or 7 days after a failed renewal (grace), the tenant becomes read-only. A renewal paid within the 7 days of grace runs on from the last period. One paid after the business became read-only starts on the day it is paid. One paid during the trial starts when the trial ends.
3. **BR-SUB-03** Read-only means: no new shifts, tills, orders or price changes; shifts and tills already open can close; devices keep syncing; all reports and exports work. Data is never deleted for non-payment within the 12-month retention period. Read-only blocks everything that starts or sets up something new, and the changes of settings. What is open can be finished, what already happened can be recorded, access can be taken away, and bills can be paid. In a read-only business, an open shift cannot start its shop-items till; one already open goes on.
4. **BR-SUB-04** Plan limits (stations, users, devices and the others in BIL-12) are checked on the server at the moment of creation. A tenant cannot choose a downgrade to a plan whose limits are below its current usage until it brings usage within those limits (for example by archiving stations or deactivating users).
5. **BR-SUB-05** Upgrades and add-on purchases take effect immediately with a prorated charge. Downgrades and add-on cancellations take effect at the next renewal; until then the tenant keeps everything it paid for. When a business subscribes again after a break, its former add-ons come back in their latest version, and can be stopped on the same page.
6. **BR-SUB-06** Plans are versioned. Any change to a plan's price, entitlements or limits creates a new version; each subscription records the version it is on, and new subscribers always get the latest active version.
7. **BR-SUB-07** Changes that only add value (a new feature, a higher limit, a lower price) apply to every subscriber of the plan immediately, with an in-app notice. A subscriber kept on an older version does not get what newer versions add; BR-SUB-07 is for those on the version before the change.
8. **BR-SUB-08** Changes that take value away (a feature removed, a limit lowered, a price raised) never apply mid-period. Existing subscribers stay on their current version until their first renewal at least 30 days after an email and in-app notice. For each such change the admin chooses either "apply at renewal after notice" (default) or "grandfather", which keeps existing subscribers on their version until they change plan.
9. **BR-SUB-09** When a removal or lower limit takes effect, no data is ever deleted. A removed feature becomes read-only: its history can be viewed and exported, but no new records can be created. If usage is above a lowered limit, existing users, devices or stations stay active but no new ones can be added until usage is back within the limit; the owner sees what is over and the options to resolve it.
10. **BR-SUB-10** A retired plan disappears from sign-up and upgrade choices, but existing subscribers keep it and renew on it until the admin moves them to another plan with 30 days' notice (BR-SUB-08 applies if the new plan gives less). A plan with subscribers cannot be deleted.
11. **BR-SUB-11** A tenant's effective entitlements = its plan version + active add-ons + any tenant override (ADM-11). The most generous value wins for limits, and a feature is on if any source grants it. An add-on grants only the entitlements it lists for the tenant's plan (BIL-13); for example the AI add-on grants AI3 features on Growth but not on Starter.

### Customer payment collection (Phase 2)

1. **BR-COL-01** Wholesale customers always pay the business directly. Dip Ledger never receives, holds or routes a tenant's customer money; the platform's Paystack account is for Dip Ledger subscriptions only.
2. **BR-COL-02** Default for every tenant: customers transfer to the business's own bank account printed on the invoice (INVC-08); the accountant records the payment with optional proof (INVC-04) and matches it by hand or from a statement import (INVC-10).
3. **BR-COL-03** Optional per tenant: connecting the tenant's own Paystack account (INVC-09) enables payment links (INVC-05) and dedicated virtual accounts (INVC-06), which pay straight into the tenant's account and are recorded automatically from webhooks.
4. **BR-COL-04** A payment is recorded once. If a webhook payment and a manually recorded payment match on customer, amount and reference or date (within 2 days), the later one is flagged as a possible duplicate and is not allocated until the accountant confirms it.

### Mart wholesale (Phase 2)

1. **BR-MWH-01** Mart wholesale uses the same customer accounts, credit rules (BR-CRD), approvals, orders, invoices and payment collection (BR-COL) as fuel wholesale.
2. **BR-MWH-02** A mart wholesale price resolves in this order: a valid quote for the customer; the customer's negotiated price for the item and unit; the customer group's price list for the item and unit at the tier the quantity reaches; the station's retail price for that unit. When no price exists for the chosen unit, price = base-unit price × the unit's conversion factor (BR-MRT-02).
3. **BR-MWH-03** Per item and customer group, a tenant can set a minimum order quantity and a sell-in-multiples unit (for example cartons only). Orders and trade sales that break them are rejected unless a manager overrides with a reason.
4. **BR-MWH-04** Approving a wholesale order reserves its mart quantities at the fulfilling station. Available to sell = stock on hand − reserved. Reservations release when the order is cancelled or after 7 days unfilled (tenant setting). A retail sale that would dip into reserved stock shows a warning and needs a manager PIN.
5. **BR-MWH-05** Wholesale margin = price − weighted average cost (BR-MRT-01). The default margin floor is 5% of cost, set per tenant and overridable per item.
6. **BR-MWH-06** VAT follows each item's VAT status (BR-MRT-06). Price lists are marked VAT-inclusive or VAT-exclusive, and invoices always show net, VAT and gross.
7. **BR-MWH-07** A customer account can be enabled for fuel wholesale, mart wholesale or both (CUS-11).

### AI features (Phases 2 and 3)

1. **BR-AI-01** AI only advises. It never creates, edits, posts, approves or rejects a record. Every AI output is stored as a suggestion with its inputs, model and time, and takes effect only when a user with the normal permission accepts it through the normal screen; the audit log records "accepted AI suggestion".
2. **BR-AI-02** The offline core is unchanged. AI features show only when the device or browser is online; work captured offline (such as a document photo) is processed when the connection returns, and the user can always enter the data by hand instead.
3. **BR-AI-03** AI uses the hosted Claude API, called only from the server (API and worker), never from devices or browsers. The API key never leaves the server.
4. **BR-AI-04** Every AI call is metered: tenant, feature, user, input and output tokens and cost in kobo. Each tenant has a monthly AI cap from its plan; the owner is notified at 80%; at 100% AI features pause until the next month or until the cap is raised. Core features are never affected.
5. **BR-AI-05** AI is sold as one paid add-on at one price (BIL-11); there is no separate AI3 add-on. The tenant's plan decides which AI features the add-on turns on: AI2 on Starter and Growth, AI3 on Growth only. Enterprise includes AI2 and AI3 without buying the add-on. Trial tenants get a small capped allowance. (Updated 19 Dec 2026.)
6. **BR-AI-06** Only the data a task needs is sent. Bank account numbers, BVN, RSA PINs, staff home addresses and payroll lines are never sent. Tenants opt in per feature, and the privacy notice and data processing terms cover AI processing before release.
7. **BR-AI-07** Numbers come from Dip Ledger, not the model. Totals, variances and forecasts are computed by Dip Ledger's own code (packages/domain, report queries, statistical forecasts) and passed to the model or returned by read-only tools; the model explains, ranks and drafts. Every answer shows the data it used.
8. **BR-AI-08** Each AI feature has an evaluation set built from pilot data and must meet its accuracy target before release and after any model or prompt change.

## Phase 1 modules: sellable station control

Phase 1 delivers twelve modules that together let a business sign up, set up its stations, run fuel shifts and mart tills offline, reconcile tanks and cash, and see every station on one screen. All Phase 1 modules are available on every plan.

| Code | Module | Build week |
| --- | --- | --- |
| PLT | Platform foundations: tenancy, auth, staff, audit | 1 |
| DEV | Devices and offline sync | 2 |
| SET | Station setup, product catalogue and prices | 2 |
| SHF | Fuel shifts and sales | 3 |
| WET | Tank dips, deliveries and wet-stock reconciliation | 4 |
| POS | Mart point of sale | 5 |
| INV | Mart inventory and suppliers | 6 |
| EXP1 | Simple expenses and petty cash | 6 |
| NOT | Notifications | 3–7 (built alongside) |
| RPT | Reports, dashboards and compliance outputs | 7 |
| ONB | Self sign-up, setup wizard and trial | 8 |
| BIL | Subscriptions and plan limits | 8 |
| ADM | Platform admin console | 8 |

### PLT: Platform foundations

Every record belongs to exactly one tenant, every action belongs to exactly one user, and no tenant can ever read another tenant's data.

**User stories**

- **PLT-S1** As an owner, I want my business's data completely separate from every other business so that I can trust the product with my numbers.
- **PLT-S2** As an owner, I want to invite staff and give them roles at specific stations so that each person sees and does only what their job needs.
- **PLT-S3** As an attendant without an email address, I want to log in on the station's shared device with a short PIN so that I can start work quickly.
- **PLT-S4** As an owner, I want every change to prices, readings, voids, discounts and approvals recorded with who, when and what so that I can investigate disputes.
- **PLT-S5** As an accountant serving two businesses, I want one login that lets me switch between them so that I don't manage two accounts.

**Acceptance criteria**

1. **PLT-01** Every tenant-owned table has a non-null `tenant_id` and a Postgres row-level security policy that restricts reads and writes to the tenant set for the current transaction. A test with two tenants proves that every API endpoint, every report query and every sync bucket returns zero rows of the other tenant.
2. **PLT-02** The application database role cannot bypass RLS. Only migrations and the platform-admin metadata service use a separate role, and that role is not reachable from any tenant request path.
3. **PLT-03** An owner signs in with email and password, or with a 6-digit email code valid for 10 minutes. Five failed attempts lock the account for 15 minutes and email the owner.
4. **PLT-04** Staff are invited by email link, or by an 8-character invite code or QR for staff without email. An invite expires after 7 days and can be revoked before use.
5. **PLT-05** Staff without email sign in on a registered shared device with their staff number and a 4–6 digit PIN. PINs are stored hashed; 5 wrong PINs lock that staff member on that device until a manager unlocks it.
6. **PLT-06** A manager can reset a staff PIN for their stations; the staff member must choose a new PIN at next login.
7. **PLT-07** Shared-device sessions end after a configurable idle time (default 5 minutes) and at shift close; switching user on a device takes at most 2 taps plus PIN.
8. **PLT-08** A user can belong to several tenants and pick the active one; the active tenant is part of the session and is set as the RLS context on every request.
9. **PLT-09** Role assignments are (user, role, station or company). The server evaluates permissions per request using these assignments as described in Users, roles and permissions.
10. **PLT-10** Deactivating a staff member ends their sessions on the web immediately and on devices at next sync; their history stays intact and attributed.
11. **PLT-11** The audit log records, for each audited action: tenant, user, device (if any), action, entity type and id, before and after values, reason (if given) and server and device timestamps. Audited actions include at least: price changes, meter readings edited, shift reopen, variance approvals, voids, returns, discounts over limit, stock adjustments, expense approvals, role and permission changes, device registration and revocation, support access.
12. **PLT-12** The audit log is append-only: no API exists to edit or delete it, and the database role used by the app has no UPDATE or DELETE privilege on it.
13. **PLT-13** Audit log is searchable on the web by date range, user, station, action and entity, and exports to CSV.
14. **PLT-14** Each tenant has settings for business name, logo, address, RC number, TIN, trading-day start time, currency display and receipt footer.

### DEV: Devices and offline sync

The station app keeps working for a full trading day with no network, then syncs without losing or duplicating anything.

**User stories**

- **DEV-S1** As an owner, I want only devices I have approved to record sales for my stations so that nobody sells from an unknown phone.
- **DEV-S2** As an attendant, I want the app to keep working when the network is down so that I never have to stop selling.
- **DEV-S3** As a manager, I want to see when each device last synced so that I know whether the numbers on the dashboard are complete.
- **DEV-S4** As an owner, I want to revoke a lost or stolen device so that it can no longer be used.

**Acceptance criteria**

1. **DEV-01** A manager registers a device by scanning a QR code shown on the web (or entering its 8-character code) on the app; the device is then bound to one tenant and one station. Registration codes expire after 15 minutes.
2. **DEV-02** Only registered, non-revoked devices can sync or upload. A revoked device is wiped of tenant data at its next sync; records it created before revocation that reach the server are accepted and flagged "from revoked device".
3. **DEV-03** All station-app writes (shifts, readings, sales, dips, deliveries, counts, expenses) are saved to on-device SQLite before the screen confirms them, and survive the app being killed and the device rebooting.
4. **DEV-04** Each device records its clock offset from server time at every sync. If the offset exceeds 5 minutes, the app warns the user, and price changes and time-based rules use server-corrected time. The device's last_synced_at (shown by DEV-06 and DEV-10, and used for DEV-07's offline sign-in window) moves only when the device fetches a sync token or completes an upload. An upload made while nobody is signed in moves last_synced_at but does not restart DEV-07's offline sign-in window. (Updated 19 and 24 Dec 2026.) When a device's clock is wrong, a record made near the moment a feature was removed is accepted and flagged, never lost.
5. **DEV-05** Every record created on a device has a client-generated UUIDv7 id. Re-uploading the same record is idempotent: the server applies it once. Ids use a cryptographically secure random source only; if none is available the save is refused with a clear error, never generated from a weaker source. (Updated 19 Dec 2026.)
6. **DEV-06** The app syncs automatically when a connection is available and shows a sync indicator with pending-upload count and last successful sync time. A manual "sync now" action exists.
7. **DEV-07** The app works offline for at least 72 hours of normal trading (pilot sizes: 5+ pumps, a mart of up to 3,000 items, up to 600 mart sales a day) with no loss of function except: new device registration, new staff invites, and credit checks beyond the offline allowance. Offline sign-in (PLT-05): a staff member's first sign-in on a device needs a connection; after that, offline PIN sign-in is allowed until 72 hours have passed since the device last reached the server (last_synced_at, DEV-04). An upload made while nobody is signed in does not restart the 72 hours, because the device receives no new staff list with it. Devices hold a synced list of deactivated staff and refuse offline sign-in for anyone on it. 5 wrong PINs lock the staff member on that device offline too. PINs are typed on an on-screen PIN pad, never the system keyboard; each digit is announced as "Digit entered, N entered" (N = digits so far), and TalkBack reading the touched key aloud is accepted. PIN hashes kept on the device use 1,000 hash rounds (ADR 0006). (Updated 19 and 24 Dec 2026.)
8. **DEV-08** A device downloads only its own tenant and station data (sync buckets by tenant and station), plus company-wide catalogue and prices. First sync of a pilot-sized station completes in under 3 minutes on a 3G-quality connection (1 Mbps).
9. **DEV-09** When the server rejects an uploaded record (validation or permission failure), the record is kept on the device, shown in a "needs attention" list with the reason, and reported to the station manager; it is never silently dropped. Seeing the list needs sync.attention.view and deciding what happens to a held record needs sync.attention.decide; both are held by station managers (own stations) and business owners (there is no separate tenant admin role). An uploaded record whose creator lost the role it needs, or was deactivated, after the record's createdAt is held with reason CREATOR_CHANGED for that decision rather than applied or rejected. (Updated 19 Dec 2026.) A holder of sync.attention.decide marks a refused or flagged upload as dealt with, with an optional note. It leaves the open list and can still be found; the upload itself is never changed or deleted. On the phone, a person without sync.attention.view sees the refused records they made themselves, and no others. The server's record of every upload is kept.
10. **DEV-10** The web back office shows, per device: station, last sync time, pending uploads at last contact, app version, and battery level at last sync.
11. **DEV-11** The app supports a minimum Android version of 8.0 and runs on a 2 GB RAM device without crashing during a 12-hour shift (soak test).
12. **DEV-12** App updates during pilot are installed by APK; the server can mark a minimum supported app version, and older apps keep their records on the device but cannot upload and stop receiving new data until updated. (Updated 19 Dec 2026.)

### SET: Station setup, product catalogue and prices

Each business models its own stations, tanks, pumps, nozzles and products, and changes prices quickly with a full history.

**User stories**

- **SET-S1** As an owner, I want to describe each station's tanks, pumps and nozzles so that every litre sold can be traced to a tank.
- **SET-S2** As an owner, I want to add my own fuel and mart products with my own units so that the catalogue matches what I actually sell.
- **SET-S3** As an owner, I want to change the pump price for one station or all stations at a set time so that price changes are fast and every station applies them together.
- **SET-S4** As a manager, I want to mark a pump out of service so that sales are not recorded against it.

**Acceptance criteria**

1. **SET-01** A tenant has one or more stations, each with name, code (unique in tenant), address, state, LGA, GPS (optional), NMDPRA licence number (optional) and status (active, archived).
2. **SET-02** Fuel products PMS, AGO, DPK and LPG are preset on every new tenant with units litre (PMS, AGO, DPK) and kg (LPG); the owner can rename, deactivate or add products with unit litre, kg or standard cubic metre.
3. **SET-03** A tank has station, product, name, capacity, low-level alert (litres or %), dead stock volume, and a calibration chart of (dip mm, litres) pairs. The chart is entered by hand or imported from CSV, must be strictly increasing in both columns, and has at least 2 rows.
4. **SET-04** A pump has a name and one or more nozzles; each nozzle draws from exactly one tank and has a current meter reading. Changing a nozzle's tank is blocked while it is in an open shift.
5. **SET-05** A nozzle's starting meter value is set once at setup; later changes need a meter reset record (new meter fitted) with old final reading, new starting reading, reason and photo (optional), and are audited.
6. **SET-06** Pumps can be set out of service, and back in service, with a reason by users with pump.service.set (station managers and owners); out-of-service nozzles cannot be assigned to a new shift, and any sale recorded against one raises an alert (SHF-14).
7. **SET-07** Mart catalogue items have: name, category, brand, SKU, one or more barcodes, base unit, pack units with conversion factors, variants (e.g. size, grade, colour), VAT status, reorder level per station, track-expiry flag, and up to 10 custom fields defined by the tenant. In Phase 1 variants are descriptive only: they carry no separate price or stock. Variant pricing and stock come with MWH in Phase 2. (Updated 19 Dec 2026.)
8. **SET-08** Mart items are imported from Excel or CSV using a downloadable template. The import validates every row, shows errors by row and column, and creates nothing until the user confirms a clean file. 3,000 rows import in under 60 seconds. The template has an optional price column: prices in it are applied (as BR-PRC-01 prices) only if the importer has price.set; otherwise the row is flagged and its price is not applied. (Updated 19 Dec 2026.)
9. **SET-09** The catalogue ships with optional starter categories for lubricants (brand, grade such as 20W-50, pack size 1L/4L/25L/208L), auto consumables and FMCG; the tenant chooses which to load during setup.
10. **SET-10** Fuel prices are set per product at company level or station level with an effective date-time (now or future), following BR-PRC-01 and BR-PRC-02. Only users with price.set can change them. Station prices may have an end date-time, scheduled prices can be cancelled before they start, and "Return to company price" (price.station.end) works as in BR-PRC-01.
11. **SET-11** A bulk price change applies one new price to selected stations in one action, effective at one time; devices at those stations show a banner when a future price is pending and switch at the effective time.
12. **SET-12** Price history shows product, station, old price, new price, effective time, set by, set at, and is exportable. Station managers see their stations' history.
13. **SET-13** Mart item prices can differ per station; a station price overrides the company price.
14. **SET-14** Deleting a product, tank, pump or nozzle that has transactions is not possible; it can only be archived. Archived items are hidden from selection but remain in reports.

### SHF: Fuel shifts and sales

Every shift ends with litres sold, money expected, money declared and a variance that someone has accepted.

**User stories**

- **SHF-S1** As a manager, I want to open a shift by assigning an attendant to nozzles and recording opening meters so that the shift starts from a known point.
- **SHF-S2** As an attendant, I want to record each sale in two taps with the payment method so that customers aren't kept waiting.
- **SHF-S3** As an attendant at a station that doesn't ring up each sale, I want to enter totals by payment method at shift end so that I can still close properly.
- **SHF-S4** As a manager, I want to close a shift and see expected cash against declared cash so that I can approve or query the variance on the spot.
- **SHF-S5** As an owner, I want shortages above my threshold to need my approval so that large losses can't be quietly accepted.
- **SHF-S6** As a manager, I want pump tests excluded from sales so that calibration checks don't look like shortages.

**Acceptance criteria**

1. **SHF-01** Opening a shift requires: station, attendant, one or more free nozzles, and an opening meter for each nozzle. The opening meter is pre-filled from the previous closing (BR-SHF-03); an optional meter photo can be attached. A shift cannot open on a nozzle whose fuel has no price in force.
2. **SHF-02** An attendant can see and record sales only on nozzles in their own open shift.
3. **SHF-03** In per-transaction mode, a sale records nozzle, either litres or naira amount (the other is calculated at the price in force), payment method (cash, card, transfer, account) and an optional reference. The default flow is: pick nozzle, enter amount, pick method, confirm: 4 taps or fewer for a cash sale.
4. **SHF-04** The payment-method reference field is optional for card and transfer and never blocks a sale.
5. **SHF-05** Account sales (Phase 2 onwards) need a customer account and, for vehicles on the account, a vehicle number; until Phase 2, the account method is hidden.
6. **SHF-06** A sale can be voided by the attendant within 2 minutes of entry if the shift is open; after that a manager PIN is required. Every void records reason and user.
7. **SHF-07** In totals mode, closing asks for total card, transfer and account sales; cash sales are derived (BR-SHF-11).
8. **SHF-08** Pump tests record nozzle, litres dispensed and returned to tank, time and witness; they reduce litres sold (BR-SHF-02) and appear in the pump-test log. A pump test needs an open shift and a witness: a member of staff of the same station other than the person who records it. An inspector is not a witness.
9. **SHF-09** Closing a shift requires a closing meter for every nozzle that is ≥ the opening meter (BR-SHF-02). A closing meter lower than opening is rejected unless a meter reset record exists for that nozzle in the shift.
10. **SHF-10** Cash declaration accepts either a total or a count by denomination (₦1,000, ₦500, ₦200, ₦100, ₦50, ₦20, ₦10, ₦5 notes plus coins); the app shows expected cash, declared cash and variance (BR-SHF-06 and 07) before submission.
11. **SHF-11** Variance approval follows BR-SHF-08. A shift waiting for approval is in status "pending approval"; its nozzles can be assigned to a new shift (they are no longer in an open shift) so trading continues.
12. **SHF-12** Approving or rejecting a variance records approver, decision, comment and time; a rejected variance sends the shift back to the manager for recount, with the original declaration kept.
13. **SHF-13** The manager enters each card terminal's end-of-day total (terminal label, total, optional photo of the terminal's summary); the app shows card difference per BR-SHF-09.
14. **SHF-14** The app raises alerts for: closing meter below opening (blocked), opening meter different from previous closing, a sale on an out-of-service nozzle, a shift open longer than 16 hours, variance above tier 2, and the same attendant with shortages on 3 of their last 7 shifts. A meter mismatch stays under "Needs you" until the person marks it as seen.
15. **SHF-15** A shift report (on screen, printable on the Bluetooth printer and shareable as PDF) shows per nozzle: opening, closing, pump tests, litres sold, price, value; then totals by payment method, expected cash, declared cash, variance, card difference and approvals. From a shift and from its report, a manager, owner or accountant who can read the station's shift reports can open the shift's sales. For a shift recorded sale by sale this lists every sale: time, nozzle, quantity, amount, payment method and reference, with voided sales kept in the list, marked with their reason and left out of the sums. It shows the value of the sales rung up beside the value by the meters. For a shift recorded as totals it shows the totals by payment method and says that single sales were not recorded. The shift's own recording mode decides. On the station app the list works offline for open and waiting shifts; for a closed shift it needs the internet. With internet, a phone may read the report of any past day of its station, one day at a time.
16. **SHF-16** All shift calculations pass a shared test suite of at least 30 worked examples covering price changes mid-shift, pump tests, meter resets, totals mode, multiple nozzles and zero-sale shifts, run in both the app and the API.
17. **SHF-17** An owner can reopen a closed shift with a reason (BR-SHF-12); the reopened shift shows a version history.

### WET: Tank dips, deliveries and wet-stock reconciliation

Every tank is reconciled every trading day, and every delivery is checked against its waybill before it is accepted.

**User stories**

- **WET-S1** As a manager, I want to record dips in millimetres and have the app convert them to litres so that staff don't need the calibration chart.
- **WET-S2** As a storekeeper, I want to receive a truck by recording waybill details and before and after dips so that short deliveries are caught before the driver leaves.
- **WET-S3** As an owner, I want a daily loss or gain per tank against tolerance so that I spot leaks, theft or meter tampering early.
- **WET-S4** As an owner, I want the cost of each delivery to flow into fuel margin so that I know what I actually make per litre.

**Acceptance criteria**

1. **WET-01** A dip records tank, dip reading in mm, optional water level in mm, time, user and optional photo; the app shows the litres from the calibration chart (BR-WET-01) before saving. The water level is recorded and shown; it is not taken off the tank's litres.
2. **WET-02** The app requires an opening dip for every active tank at the start of each trading day and a closing dip at the end; a reminder fires 30 minutes after day start and 30 minutes before day end if a dip is missing. A trading day ends when the next one starts; the closing-dip reminder fires 30 minutes before. Dip reminders go to the station's managers and storekeepers, or to the owners when it has neither.
3. **WET-03** A delivery records: station, tank (or tanks, when a truck discharges to more than one), product, depot, supplier, waybill number, truck number, driver name, waybill litres, seal numbers (optional), product cost per litre, freight and other landed costs (optional, can be added later by the accountant), dip before, dip after and times. A delivery belongs to the trading day in which its discharge ended. Depot and supplier of a fuel delivery are typed as text in Phase 1.
4. **WET-04** Received litres and short delivery are calculated per BR-WET-04 and shown before confirmation. Above tolerance, the app asks for a claim note and creates a short-delivery claim with status open, settled or written off. A short-delivery claim is settled or written off by a holder of supplier.manage. A short-delivery claim is told to the station's managers, the owners and the holders of supplier.manage.
5. **WET-05** Received litres above tank capacity (ullage exceeded) are rejected with a message showing available ullage. Available room = capacity − dip before + litres sold during the discharge.
6. **WET-06** A delivery can be recorded on the device offline; cost fields can be completed later on the web without changing the litres. A cost added later counts from its delivery on, so average costs and margins after it change; litres never do. A delivery's costs are completed on the web by a holder of supplier.manage.
7. **WET-07** The daily wet-stock reconciliation per tank is calculated per BR-WET-02 and BR-WET-03 once the closing dip and all shifts of the day are closed, and recalculated if a shift is reopened. A tank's day is final once every shift of that day on the tank is closed. A shift waiting for approval is not closed; until then the day shows "Waiting" and the figures so far.
8. **WET-08** The reconciliation shows: opening dip volume, received, meter sales, pump tests, bulk sales (Phase 2), transfers, expected closing, actual closing, variance litres, variance % and status (within tolerance, gain, loss).
9. **WET-09** Tolerances are set per product per tenant, overridable per tank. A fuel the business adds has a tolerance of 0.5% until it sets another. Tolerances are set by owners (company.settings.manage), and each change is audited.
10. **WET-10** A tank below its low-level alert after any dip or calculated stock update raises a low-stock alert to the manager and owner. Calculated stock starts from the day's closing dip, or without one from its opening stock, and adds every movement after that. A tank with neither has no calculated stock.
11. **WET-11** Weighted average cost per station and product is updated on each delivery per BR-WET-06; deliveries without cost use the last known cost and are flagged "cost missing" in margin reports.
12. **WET-12** A 30-day loss and gain trend per tank is visible on the web. The 30-day trend judges every day by the tolerance in force now.
13. **WET-13** Fuel transfers between tanks (same product, same or another station of the tenant) record from-tank, to-tank, litres, dips before and after on both sides and truck details if moved by road. A transfer is recorded by a holder of delivery.receive at the sending station, and its arrival by one at the receiving station. Fuel leaves the sending tank on sending and enters the other on arrival. A transfer to another station needs the truck number and the driver's name. Nothing is sold from a tank during a transfer; its dips alone give the litres. Whoever may send a transfer sees the names of the other stations' tanks, and no figures of theirs.

### POS: Mart point of sale

The mart till sells, takes split payments, prints a receipt and closes balanced, online or offline.

**User stories**

- **POS-S1** As a cashier, I want to scan a barcode or tap a quick key so that items without barcodes are as fast as scanned ones.
- **POS-S2** As a cashier, I want to split a payment across cash, card and transfer so that I can serve customers the way they pay.
- **POS-S3** As a customer, I want a printed or emailed receipt so that I have proof of purchase.
- **POS-S4** As a manager, I want returns, voids and discounts over a limit to need my PIN so that the till can't be used to leak money.
- **POS-S5** As a cashier, I want to close my till with a cash count so that my shortages and overages are recorded fairly.
- **POS-S6** As a forecourt attendant, I want to sell lubricants and gas cylinders from my shift screen so that customers don't have to go into the mart.

**Acceptance criteria**

1. **POS-01** A cashier opens a till with an opening float (default ₦0, tenant setting). One till session per cashier per device at a time.
2. **POS-02** Items are added by camera or hardware barcode scan, by search (name, SKU), or by quick keys (up to 48 per station, arranged in pages). A scan adds the item in under 300 ms on a 2 GB RAM device with 3,000 items. Quick keys are arranged by holders of station.setup; station managers may view them.
3. **POS-03** Quantity can be changed per line; items sold in units or packs use their conversions (BR-MRT-02); open-drum lubricants are sold in litres to 0.1 L (BR-MRT-03). Typing a price or linking a barcode at the till needs product.catalogue.manage.
4. **POS-04** Unknown barcodes prompt the cashier to pick the item and optionally link the barcode, if the cashier has permission; otherwise to call a manager.
5. **POS-05** Payment supports cash (with change shown), card, transfer and (Phase 2) customer account, in any combination; the sale completes only when the payments total equals the sale total.
6. **POS-06** Line and sale discounts are allowed up to the cashier's limit (default 0%); above it a manager PIN is needed. Promotions: buy-X-get-Y and "free item with fuel purchase above ₦N" are configurable on the web, with start and end dates. For "free item with fuel" the cashier picks the fuel sale from today's at that station; each fuel sale earns one free item. It needs a station that records each sale. Promotions are set up by holders of price.set; those who see station setup may view them.
7. **POS-07** Receipts print on a paired 58 mm or 80 mm Bluetooth ESC/POS thermal printer with the tenant's logo, station, cashier, items, VAT line, payments and receipt number. If no printer is paired or printing fails, the sale still completes and the receipt can be reprinted or emailed. A phone reprints the receipts of its open till; an older receipt is emailed from the web. The printed receipt carries the logo, station, cashier, items, VAT, payments and number. The emailed one also has the address and TIN. A new logo prints on receipts after the printer is chosen again on that phone.
8. **POS-08** Receipt numbers are unique per tenant and are generated offline as station code + device code + sequence.
9. **POS-09** A return references the original receipt (scan or search), can be partial, records a reason code, needs a manager PIN above the cashier's return limit, refunds by the original method or cash, and puts saleable items back in stock (damaged returns go to write-off). The cashier's return limit is ₦0 by default: every refund needs a manager's PIN until the business sets a limit. Every void at the shop till by a cashier needs a manager's PIN. A return is taken only at the station that sold the goods. When a return means a free item is no longer earned, the cashier is asked to take it back; the refund goes on either way and is not reduced. A damaged return makes a write-off in the cashier's name, approved like any other. A return takes back the cost of the sale it belongs to.
10. **POS-10** Suspended sales: a cashier can park up to 5 sales and resume them. A till cannot close while a sale is parked; the cashier finishes or discards it first.
11. **POS-11** Till close requires a cash count (total or by denomination) and shows expected cash and variance per BR-MRT-04, with the same approval bands as fuel shifts (separately configurable). A till record made before the count that arrives after it is applied and flagged, and the count stays. One made after the count is refused. A till's variance is approved with the shift variance permissions: tier 1 by a manager, tier 2 by an owner. An owner may approve their own till's variance only when nobody else may decide it.
12. **POS-12** Forecourt attendants can sell mart items marked "forecourt" (lubricants, gas cylinders) from their shift screen; those sales post to mart stock and to the attendant's shift cash. Whoever holds fuel.sale.record may sell items marked "forecourt" in their own open shift, without mart.sale.record. A promotion's free item may be any item.
13. **POS-13** VAT is derived per BR-MRT-06 and shown on the receipt and in reports.
14. **POS-14** The POS works fully offline; sales sync later with their device time and the server records receipt time and sync time separately.

### INV: Mart inventory and suppliers

Stock on hand in Dip Ledger matches what is on the shelf, and every difference has a recorded reason.

**User stories**

- **INV-S1** As a storekeeper, I want to receive goods against a purchase order so that I only accept what was ordered at the agreed price.
- **INV-S2** As a storekeeper, I want to count stock without closing the mart so that counts happen more often.
- **INV-S3** As a manager, I want damages, expiries and internal use written off with reasons so that losses are visible, not hidden in count variances.
- **INV-S4** As an owner, I want low-stock and near-expiry alerts so that I don't lose sales or stock.
- **INV-S5** As an owner, I want to move stock between my stations so that slow stock at one station can sell at another.
- **INV-S6** As an accountant, I want supplier balances and payments in one place so that we pay the right amount on time.

**Acceptance criteria**

1. **INV-01** Stock is tracked per station and item in the base unit; every movement (sale, return, receipt, transfer, adjustment, write-off, count correction) is an immutable stock-ledger entry, and stock on hand is the sum of entries.
2. **INV-02** A purchase order records supplier, station, expected date, lines (item, unit, quantity, unit cost) and status (draft, sent, partly received, received, cancelled). It can be emailed to the supplier as PDF. A purchase order's lines never change; a wrong order is cancelled and made again.
3. **INV-03** Goods receipt can be against a PO (partial receipts allowed) or without one; it records quantities received, unit cost, batch and expiry (for expiry-tracked items), and supplier invoice number. Receipt updates stock and weighted average cost (BR-MRT-01). A wrong receipt is reversed whole by an approver, with a reason, and entered again. The average cost is then as if it had never come.
4. **INV-04** A receipt quantity or cost more than 10% above the PO line needs manager approval before it posts. A receipt above the 10% is approved by a holder of stock.adjustment.approve at the station other than the person who received it; a manager may approve any value.
5. **INV-05** Stock counts can be full (all items in a station) or cycle (a chosen category or list). The count snapshots system quantities at start and handles sales during the count per BR-MRT-05. A station's first stock is a full count marked "Opening stock" with the cost of each item; it always needs approval. An item nobody counted in a full count keeps its stock. It is not counted as zero. A count is blind: while an item is in an open count, only those who may approve the count see its stock.
6. **INV-06** Counts can be entered by scanning or by list, by two counters independently (optional blind recount for lines with variance); variances above the station's adjustment limit (default ₦20,000 value per count) need approval by a user with stock.adjustment.approve. The adjustment limit of a station is set by owners, and each change is audited.
7. **INV-07** Write-offs record item, quantity, reason (damaged, expired, internal use, theft, other), note and optional photo, and need approval above the station limit. A write-off for theft, or of an item without a cost, always needs approval.
8. **INV-08** Low-stock alert fires when stock on hand falls to or below the item's reorder level at that station; a reorder suggestion list proposes quantities to reach a target level. The target level is twice the reorder level, until the business sets one for the item at that station. The suggestion is in the pack last received at that station, rounded up to whole packs. The suggestion is from stock on hand only. Goods on order or on the way are shown beside it.
9. **INV-09** Near-expiry alert lists batches expiring within 30 days (tenant setting); sales consume batches first-expiry-first-out. Goods sent to another station keep their batch and expiry date once; sent on again, they have none.
10. **INV-10** A stock transfer between stations records from, to, lines and status (sent, received, received with differences); stock leaves the sender on send and enters the receiver on receipt; differences raise an alert to both managers. While a transfer is on the way, a holder of stock.transfer at the sending station may take it back, with a reason; the goods return at the cost they left with. An arrival of more than was sent, or of nothing, is asked about once and then recorded; both managers are told. Goods lost in a transfer are the sending station's loss.
11. **INV-11** Suppliers have name, contacts, bank details, payment terms and product price history (from receipts). Suppliers are kept by holders of supplier.manage. Others who may order see their names and contacts, never bank details or terms.
12. **INV-12** Supplier invoices are recorded from receipts; supplier payments (bank, cash, transfer) are recorded against invoices; the supplier statement shows balance and ageing. A supplier invoice is worth its receipts plus lines of their own for a delivery charge, a discount or another charge, each with a note. The balance with the supplier uses the whole amount. In Phase 1 these lines do not change the cost of the stock or the margin. A discount never makes an invoice negative. A supplier payment is recorded against invoices and is never more than they still owe; paying ahead is not recorded in Phase 1. Paying a supplier in cash does not change a shift's or till's cash. Cash from a drawer is recorded as an expense. Ageing is shown as not due, 1–30, 31–60, 61–90 and over 90 days past the due date.
13. **INV-13** Stock valuation report per station shows quantity, average cost and value per item and in total, at any past date. Stock below zero is valued at its average cost and lowers the total.

### EXP1: Simple expenses and petty cash

Phase 1 records spending at the station with one approver, so the daily report shows true cash; the full engine comes in Phase 2.

**User stories**

- **EXP1-S1** As a manager, I want to record generator diesel or a repair paid from shift cash, with a receipt photo, so that the cash variance is right.
- **EXP1-S2** As an owner, I want expenses above a limit to need my approval so that large spending doesn't happen without me.

**Acceptance criteria**

1. **EXP1-01** An expense records station, category (tenant-defined, with preset operational and administrative categories from the spec), amount, payee, payment source (shift cash, till cash, bank transfer, card), date, note and optional receipt photo. It works offline. People with "own records only" pay expenses only from their own open shift or till. Bank transfers and cards are for those who request for a station or the company. Every business starts with the preset categories in the app. The owner adds, renames and archives them; no two in use have the same name.
2. **EXP1-02** Expenses at or below the station's auto-approve limit (default ₦20,000) are approved immediately; above it they go to the owner (or a single named approver) for approval. The limit is for each expense by itself. Several small ones are not counted together; the approver is shown when they pass the limit together. Above the limit only an owner or the station's named approver approves; other holders of expense.approve approve up to the limit. A station has at most one named approver, who must hold expense.approve there; without one, the owners decide. Owners set the limit, the named approver and the categories (company.settings.manage). The maker may withdraw an expense before it is decided. An approved one is reversed, with a reason, by whoever could approve it; a sole owner may reverse their own, labelled "Owner self-reversed".
3. **EXP1-03** An approved expense paid from shift or till cash reduces that shift's or till's expected cash (BR-SHF-06, BR-MRT-04). An expense still pending at shift close is shown as pending and does not reduce expected cash; if approved later, the shift's variance is recalculated and the change is audited. An expense made after its shift's or till's count is refused. One made before the count that arrives later is accepted and changes the cash.
4. **EXP1-04** Rejected expenses paid from cash are shown in the shift report as unapproved cash out.
5. **EXP1-05** Expenses appear on the daily sales report and in the station P&L by category.
6. **EXP1-06** Receipt photos are compressed on the device to under 300 KB before upload.

### NOT: Notifications

People hear about what needs them, through push, in-app and email, without SMS or WhatsApp.

**User stories**

- **NOT-S1** As an owner, I want a push alert when a variance or loss needs my attention so that I can act the same day.
- **NOT-S2** As an owner, I want a daily summary at close of business by push and email so that I know how every station did without logging in.
- **NOT-S3** As any user, I want to choose which alerts I get and how so that I'm not flooded.

**Acceptance criteria**

1. **NOT-01** Notification channels: in-app inbox (web and Android), real-time delivery over WebSocket while the app or web is open, push via Expo/FCM to the Android app when closed, web push to the back office, and email via ZeptoMail.
2. **NOT-02** Each notification type has a default channel set and per-user preferences (on or off per channel); approvals and security notices cannot be turned off for email. Tank, delivery and stock alerts come in the app and by push; email is off until the person turns it on.
3. **NOT-03** Phase 1 notification types: approval requested, approval decided, variance above tier 1, tank below low level, wet-stock variance over tolerance, short delivery claim, meter anomaly, device not synced for more than 6 hours during trading, low mart stock (daily digest), near expiry (weekly digest), trial and billing notices, daily owner summary. The low-stock digest goes out daily and the near-expiry digest on Mondays, 30 minutes after the trading day starts, and only when there is something in it. Shift alerts go to the people in ADR 0007, item 2. Above tier 1 the approvers get a request; above tier 2 the owners and the station's managers get an alert as well. A device counts as silent during trading when its station has a shift open.
4. **NOT-04** The daily owner summary is sent at a time set by the owner (default 22:00 WAT), covering each station: litres by product, fuel and mart sales value, cash variance, wet-stock variance, expenses and open alerts; it links to the dashboard. A summary sent within 3 hours after the trading day started covers the day that just ended; later, it covers the day itself. A business without a shift or till in the last week gets no daily summary. A daily summary that could not be sent on time is sent up to 12 hours late, and after that not at all.
5. **NOT-05** Push payloads contain no amounts or customer names; they say what happened and link into the app. Email may contain amounts.
6. **NOT-06** Notifications are created by background jobs with retries; a failed push falls back to the in-app inbox and email for approval types.
7. **NOT-07** Device push tokens are stored per user per device and removed on logout or device revocation. A push goes only to a device where its recipient is signed in; on a shared station device that is whoever signed in last. The idle lock (PLT-07) and a session running out keep the token. Signing out (including at shift close), switching user, turning alerts off, revoking the device or removing the person deletes it. Someone signed in on no device still gets the item in the in-app inbox (NOT-01) and, for an approval, by email.

### RPT: Reports, dashboards and compliance outputs

The owner sees every station on one screen, and every report the business or NMDPRA needs is one click away.

**User stories**

- **RPT-S1** As an owner with 4 stations, I want one dashboard with today's sales, variances and alerts per station so that I know where to look first.
- **RPT-S2** As a manager, I want the daily sales report (DSR) for my station so that I can close the day properly.
- **RPT-S3** As an owner, I want gross margin per product and station so that I know which stations and products make money.
- **RPT-S4** As an accountant, I want cash lodged compared with cash declared so that cash that never reached the bank is caught.
- **RPT-S5** As a manager, I want NMDPRA-ready daily stock records and monthly returns so that inspections are easy.

**Acceptance criteria**

1. **RPT-01** Owner dashboard (web, mobile-friendly) shows, for the selected date and for each station plus a company total: litres sold by product, fuel sales value, mart sales value, cash variance, card difference, wet-stock variance, expenses, open alerts and last-sync time. Stations with stale data (no sync in 6 hours) are marked. Someone with no page in the back office is told so on Home, in one sentence. A station is marked when none of its devices has synced for 6 hours by the clock. One that never synced is not marked. Open alerts are: counts waiting for a decision, card differences above the limit, tanks outside tolerance, expenses waiting for a decision, and a station whose sync is late.
2. **RPT-02** The dashboard loads in under 3 seconds for a tenant with 20 stations and 1 year of data.
3. **RPT-03** Daily sales report per station: per product, litres and value by nozzle and by payment method; mart sales by category and payment method; shift and till variances; pump tests; expenses; cash to lodge.
4. **RPT-04** Wet-stock report per tank and day, and a period loss/gain trend chart.
5. **RPT-05** Gross margin by product and station for any period of up to 92 days, using weighted average cost (BR-WET-06, BR-MRT-01); lines with missing cost are flagged. Fuel sold in a shift costs the average cost at the moment the shift closed. Profit and loss takes approved expenses, write-offs, count differences, tank losses, goods lost on the way and cost corrections off the margin. Sales without a cost are left out of it, with their share shown above the table.
6. **RPT-06** Attendant performance: shifts, litres, value, variance total and count of shortages, per attendant per period. Attendant performance counts every shift that was short by any amount.
7. **RPT-07** Payment mix: cash, card, transfer and account share by station and day. Account sales join the payment mix with customer accounts in Phase 2.
8. **RPT-08** Mart reports: sales by item and category, stock valuation, slow movers (no sale in 30 days), write-offs, count variances.
9. **RPT-09** Cash and bank reconciliation: cash to lodge per day (the cash counted), lodgements recorded (bank, amount, teller/reference, date, optional slip photo), difference per day and cumulative; card terminal totals vs recorded card sales; transfers recorded vs bank statement lines imported from CSV (matched by amount and date ±1 day, manual match for the rest). Cash to lodge is the cash counted in shifts and tills, without floats. Expenses paid in cash are shown beside it and not taken off, as the cash was counted after they were paid. Owners and accountants record lodgements; a station manager sees those of their own station. Bank statement lines and their matches are seen only by owners and accountants of the whole business. A lodgement for several days fills the oldest first, up to what it still had to lodge; what is left counts on the last day. A station's running total starts at the first day any lodgement of it is for, or a later day the owner sets. A period begins with what was brought forward. A wrong lodgement is reversed, with a reason, and recorded again. Lodging more than was counted is shown, never refused. A shift recorded in totals has one transfer total, which several bank lines may make up.
10. **RPT-10** NMDPRA outputs per station: daily stock record (opening stock, receipts with waybill and depot, sales, closing dip, variance per product) and monthly product summary, as PDF and Excel. Columns, logo and period are adjustable per tenant; layout is generic until a sample is obtained.
11. **RPT-11** Pump-test and calibration log and price display log (every price change with time) per station, as PDF and Excel. Calibration dates come with CMP-03 (Phase 2); until then the column is empty. The price display log holds fuel prices, the ones on display.
12. **RPT-12** Every report exports to Excel (.xlsx) and PDF; exports over 10,000 rows run as a background job and the file is emailed as a link valid for 7 days. A report of all stations together is exported with reports.company.export. A manager exports the reports they may open for their own stations, a storekeeper stock reports only. A report covers at most 92 days.
13. **RPT-13** Report numbers are computed from the same ledger entries as the app screens; a reconciliation test checks that the DSR, dashboard and shift reports agree to the kobo for a seeded month of data.
14. **RPT-14** Station managers see only their stations' reports; accountants and owners see all stations they are scoped to. Costs, stock value and margin are for owners and accountants. Managers and storekeepers see stock reports without them.

### ONB: Self sign-up, setup wizard and trial

A new business signs up, sets up its first station and runs a first shift without talking to anyone.

**User stories**

- **ONB-S1** As a station owner who found Dip Ledger online, I want to sign up with my email and start a free trial so that I can try it before paying.
- **ONB-S2** As a new owner, I want a step-by-step setup wizard so that I set up stations, tanks, pumps, products and staff in the right order.
- **ONB-S3** As a new owner, I want sample data I can explore and then delete so that I can learn the product safely.
- **ONB-S4** As a platform admin, I want new businesses to upload their NMDPRA licence so that we can mark them verified.

**Acceptance criteria**

1. **ONB-01** Sign-up asks for owner name, email, phone number for calls and WhatsApp number (stored for support, and for marketing only with the person's separate consent; the system sends no SMS or WhatsApp messages), password, business name and number of stations; the email is verified by a 6-digit code before the tenant is created.
2. **ONB-02** After verification, the tenant is created on a 30-day trial (BR-SUB-01) and the owner lands in the setup wizard. An owner may start a trial for each business; the platform admin sees their earlier trials.
3. **ONB-03** The wizard steps, each savable and resumable: business details (RC number, TIN, address, logo); stations; tanks with calibration chart import; pumps and nozzles with starting meters; fuel products and prices; mart catalogue import (optional); staff invites with roles (a station manager's phone number for calls is required, the WhatsApp number optional); device registration; first shift checklist.
4. **ONB-04** A progress checklist shows on the dashboard until every step is done or dismissed; each step links to a short guide (text and a video link).
5. **ONB-05** "Load sample data" creates a separate sample business with one station and a week of shifts, dips and mart sales, clearly labelled; "remove sample data" deletes it completely and is the only bulk delete in the product. Sample data stays until the owner removes it. Sample data opens all Growth features, and says which the owner's plan does not have.
6. **ONB-06** Business verification: the owner uploads the NMDPRA retail outlet licence (PDF or image, max 10 MB) per station; status is unverified, pending, verified or rejected (with reason). Verification never blocks the trial or paid use.
7. **ONB-07** A first-time user on the Android app sees a 4-screen walkthrough of their role's main tasks, skippable.
8. **ONB-08** Time from sign-up to first test shift closed is measured in PostHog; target median under 2 hours.

### BIL: Subscriptions and plan limits

Tenants pay by card or direct debit through Paystack, per station per month, and plan limits are enforced on the server.

**User stories**

- **BIL-S1** As an owner, I want to choose a plan and pay by card so that my service continues after the trial.
- **BIL-S2** As an owner, I want to add a station and be charged only for the rest of the period so that growing is easy.
- **BIL-S3** As an owner, I want invoices with VAT for every payment so that my accountant can book them.
- **BIL-S4** As an owner who missed a payment, I want a grace period and a clear warning so that my stations don't stop trading by surprise.

**Acceptance criteria**

1. **BIL-01** Plans are data, not code. Each plan has a name, display order, status (draft, active, retired), price per station per month, billing intervals (monthly, quarterly at 5% off, annual at 10 months' price), feature entitlements and numeric limits (BIL-12). New platforms are seeded with Starter, Growth and Enterprise matching the spec's tiers; the platform admin can add, rename, reorder and retire plans (ADM-05).
2. **BIL-02** Checkout uses Paystack (card and direct debit). Recurring billing uses Paystack subscriptions or saved authorisations; the plan's quantity is the number of active stations.
3. **BIL-03** Annual plans can also be paid by bank transfer; the platform admin marks the invoice paid manually.
4. **BIL-04** Paystack webhooks are verified by signature, processed idempotently, and drive subscription state: trialing, active, past due, read-only, cancelled. A payment for something already paid is kept and shown to the platform admin, who refunds it.
5. **BIL-05** On failed renewal, the owner gets email and in-app notices on day 0, 3 and 6; on day 7 the tenant becomes read-only (BR-SUB-02 and 03); a successful payment restores full access within 1 minute of the webhook. The owner is warned 7 days and 1 day before the trial ends.
6. **BIL-06** Adding a station charges a prorated amount for the rest of the period; archiving a station reduces the quantity at next renewal. Upgrades and downgrades follow BR-SUB-05. When the charge for an added station fails, it goes on the next bill; the business does not become read-only for it.
7. **BIL-07** Each payment produces an invoice PDF with tenant details, Dip Ledger's details, VAT at 7.5% and a unique invoice number, emailed to the owner and listed in billing history. Plan prices are without VAT; VAT is added on top as its own line.
8. **BIL-08** Entitlements and limits are checked on the server on every request through one entitlement guard, and in the web and station app, which hide features the tenant isn't entitled to. Devices receive the tenant's effective entitlements at sync. Hitting a limit or a missing feature shows what the tenant's plan includes and an upgrade prompt. Records created offline before a device learned of a removal are accepted and flagged (BR-SUB-09).
9. **BIL-09** Coupons (percentage or fixed, duration in months, max redemptions) are applied at checkout; the pilot offer is a 50% coupon for 6 months. A business uses one coupon at a time, and each coupon once.
10. **BIL-10** Volume discounts (10% from 10 stations, 15% from 20) are applied automatically to the station quantity. Discounts are taken one after another: billing interval, then volume, then coupon.
11. **BIL-11** AI add-on: one add-on at one per-station monthly price, default ₦25,000 (2,500,000 kobo), stored as admin-editable data (BIL-13, ADM-05), with a monthly usage cap included (BR-AI-04, ADM-12). It attaches to Starter and Growth. Features follow the plan: on Starter it turns on AI2; on Growth it turns on AI2 and AI3. Enterprise includes AI2 and AI3 without it. There is no separate AI3 add-on. Owners can buy cap top-ups in blocks. The price is reviewed against real pilot usage cost (estimated ₦5,000–₦30,000 per station per month) before Phase 2 release. *(Updated 19 Dec 2026, product owner decision.)*
12. **BIL-12** Entitlement catalogue: every switchable feature has a fixed key defined in code and grouped by module (for example forecourt.shifts, mart.pos, wholesale.mart, ai.document\_reading, ai.anomaly\_alerts, ai.ask\_your\_business). Every numeric limit has a key too: stations, users, devices, AI monthly cap (kobo), storage (GB), API calls per day. A plan sets each feature on or off and each limit to a number or unlimited. The admin can't invent keys; new keys ship with the code that uses them, default off on existing plans.
13. **BIL-13** Add-ons (AI, dispatch, customer portal and any the admin creates) are priced bundles of entitlements and limits, per station per month, that a tenant can buy on top of chosen plans. Each add-on states which plans it can attach to, and which entitlements it grants on each of those plans, and is versioned like a plan (BR-SUB-06). The interval, volume and coupon discounts also count for add-ons.
14. **BIL-14** The owner's billing page shows the current plan and version, add-ons, every entitlement and limit with current usage, any scheduled change with its date, and a plan comparison for upgrades.

### ADM: Platform admin console

The Dip Ledger team runs the business from one console without touching tenant data unless invited.

**User stories**

- **ADM-S1** As a platform admin, I want a list of tenants with plan, status and activity so that I can spot trials to help and accounts at risk.
- **ADM-S2** As a platform admin, I want to verify licences and suspend abusive tenants so that the platform stays trustworthy.
- **ADM-S3** As a platform admin, I want to see a tenant's screens only when the owner has granted access so that support never breaches trust.
- **ADM-S4** As the business owner of Dip Ledger, I want MRR, churn and trial conversion so that I know how the business is doing.

**Acceptance criteria**

1. **ADM-01** The console is a separate Next.js app on its own subdomain; platform admins log in with email, password and TOTP (mandatory).
2. **ADM-02** Tenant list shows name, plan, subscription status, stations, users, created date, last activity, trial end, verification status, and filters by each.
3. **ADM-03** Tenant detail shows metadata, billing history, usage counts (shifts, sales, devices) and support-access history, but no transaction data.
4. **ADM-04** Admins can verify or reject licence documents, extend a trial, apply a coupon, mark a transfer invoice paid, suspend or reactivate a tenant (with reason, audited, owner emailed). A suspended business is read-only (BR-SUB-03) until an admin ends the suspension; paying does not end it. A suspended business is not charged, and the days of the suspension are not given back.
5. **ADM-05** Plan management: the admin creates, renames, reorders, activates and retires plans and add-ons, and edits their prices (including the AI add-on price, BIL-11), entitlements and limits, coupons and trial length. Saving a change shows how many subscribers it affects and whether it adds or takes away value; changes that take value away follow BR-SUB-08 (notice, then renewal, or grandfather), and retirement follows BR-SUB-10. Every change is audited with before and after values.
6. **ADM-06** Support access: the owner grants access from their settings for 1, 4 or 24 hours; the admin then sees the tenant's back office read-only; every page viewed is logged in the tenant's audit log, which the owner can see. Write access needs a separate grant. A grant to change things covers business details, stations, tanks and pumps, never money, stock, prices, people, devices or billing.
7. **ADM-07** Metrics page: MRR, active tenants, active stations, trial conversion rate, churn (logo and revenue) per month. A business is active when it pays or is on trial, and is not suspended. A missed renewal counts as churn after the 7 days of grace.
8. **ADM-08** Announcements: admins publish an in-app banner or release note to all tenants or a chosen plan, with start and end dates.
9. **ADM-09** Platform-maintained settings: VAT rate, statutory payroll rates (Phase 2) and minimum app version, each with effective dates. Platform admins also set the Paystack and ZeptoMail keys and details here; secrets are write-only, encrypted, and changed only with password and TOTP.
10. **ADM-10** Bulk plan moves: the admin can move all subscribers of one plan version to another plan or version, with a preview of who gains or loses what, a notice email per BR-SUB-08, and a scheduled effective date per subscriber at renewal.
11. **ADM-11** Tenant overrides: the admin can grant one tenant extra entitlements or higher limits (for pilots, negotiated Enterprise deals or support), with a reason and an optional expiry date. Overrides are audited, visible to the owner, and an expiring override triggers a notice 14 days before.
12. **ADM-12** AI monthly cap settings: the admin edits the AI monthly cap per plan and per add-on (ADM-05), and can also set one platform-wide AI cap that applies to all AI add-ons at once. Each add-on either follows the platform-wide value (the default) or overrides it with its own. Changes to the platform-wide value are versioned and audited, and follow BR-SUB-07 (a higher cap applies at once) and BR-SUB-08 (a lower cap applies at renewal after notice, or is grandfathered). *(Added 18 Dec 2026, CTO decision on PR #5.)*

## Phase 2 modules: money out and bulk money in

Phase 2 controls every naira that leaves the business (expenses, salaries, advances) through configurable approval chains, and adds bulk fuel sales on credit from station tanks and direct from depots. Modules are gated by plan: Starter gets APR in single-approver form only; the rest need Growth or Enterprise.

| Code | Module | Plan |
| --- | --- | --- |
| APR | Approval engine | All (Starter: one approver per type) |
| EXP2 | Full expenses, budgets and recurring expenses | All (budgets Growth+) |
| PAY | Payroll: staff records, attendance, pay runs, statutory remittances, advances and loans | Growth+ |
| CUS | Wholesale customer accounts and credit control | Growth+ |
| QPR | Price lists and quotes | Growth+ |
| ORD | Bulk orders: from station tank and depot-direct | Growth+ |
| INVC | Invoicing, payments and dedicated virtual accounts | Growth+ |
| ACC | Accounting exports | Growth+ (Starter: Excel only) |
| ROL | Custom roles | Growth+ |
| CMP | Compliance registers | All |
| MWH | Mart wholesale: lubricants, auto consumables and FMCG by unit, pack or carton | Growth+ |
| AI2 | AI assistance: document reading, bank-match suggestions, anomaly alerts, approvals assistant | AI add-on on Starter and Growth; included in Enterprise |

### APR: Approval engine

Each business decides who approves what, by type, station, category and amount, and changes it without code.

**User stories**

- **APR-S1** As an owner, I want to set approval chains by amount so that small spends are quick and large ones reach me.
- **APR-S2** As an approver, I want to approve or reject from a push notification on my phone so that requests don't wait for me to reach a laptop.
- **APR-S3** As a requester, I want to see where my request is and who holds it so that I can follow up.
- **APR-S4** As an approver going on leave, I want to delegate my approvals so that work doesn't stop.
- **APR-S5** As an owner, I want unanswered approvals to escalate so that nothing sits for days.

**Acceptance criteria**

1. **APR-01** Request types: expense, salary advance, staff loan, pay run, stock write-off, stock adjustment, price change, credit override, credit limit change, shift variance, till variance, purchase order above limit, short-delivery write-off, customer refund.
2. **APR-02** A rule has: type, optional station(s), optional category, amount band (from, to), auto-approve amount, steps, response time per step. Rule matching and precedence follow BR-APR-01; a test matrix of at least 20 cases proves the right rule is chosen.
3. **APR-03** A step is one named user, any one holder of a role, or all holders of a role (all must approve), scoped to the request's station where the role is station-scoped (BR-APR-02).
4. **APR-04** Every new tenant gets default rules equal to Phase 1 behaviour (variance bands, expense auto-approve ₦20,000 then owner), so upgrading changes nothing until the owner edits rules.
5. **APR-05** Approvers act from the web inbox, the Android app inbox or a push notification deep link; each action records decision, comment, time, device and channel.
6. **APR-06** Self-approval, reminders, escalation, delegation and amount lock follow BR-APR-03 to BR-APR-07.
7. **APR-07** A request shows a timeline: created, each step's assignee, reminders, escalations, decisions, and payment (where applicable).
8. **APR-08** Rule changes apply to new requests only; requests in flight keep the rule version they started with, recorded on the request.
9. **APR-09** Approval actions work offline on the Android app; they upload on sync and are rejected with a clear message if the request was already decided by someone else.
10. **APR-10** A report lists requests by type, status, average time to decide, and approver, for any period.

### EXP2: Full expenses, budgets and recurring expenses

Every expense is requested, approved by the right chain, paid, and posted to the right station's P&L against a budget.

**User stories**

- **EXP2-S1** As any staff member, I want to raise an expense request with a receipt photo from my phone so that I get approval before spending.
- **EXP2-S2** As an accountant, I want to record how and when an approved expense was paid so that requests and payments match.
- **EXP2-S3** As an owner, I want monthly budgets per station and category so that I see overspending early.
- **EXP2-S4** As an accountant, I want rent and subscriptions scheduled to recur so that I don't enter them every month.

**Acceptance criteria**

1. **EXP2-01** Expense lifecycle: draft, submitted, approved, rejected, changes requested, paid, cancelled. Both "request then pay" and "already paid, record for approval" (petty cash) flows are supported.
2. **EXP2-02** Each expense is either operational (station) or administrative (head office); head-office expenses can be allocated across stations by fixed % or by litres sold in the period, for the P&L.
3. **EXP2-03** Payment records method (cash from shift/till, cash from safe, bank transfer, card), paying account, reference, date and payer; partial payments are allowed.
4. **EXP2-04** Budgets per station, category and month; the request screen shows budget remaining; requests that would exceed budget are flagged and can route to a separate "over budget" rule.
5. **EXP2-05** Recurring expenses (weekly, monthly, quarterly, annually) create a draft or submitted request on schedule, through the normal chain.
6. **EXP2-06** Budget vs actual report by station, category and month, with variance and % used.
7. **EXP2-07** Vendors are a shared list with suppliers (INV-11), so a supplier paid for repairs and for goods has one balance.
8. **EXP2-08** Duplicate warning when the same payee, amount and date already exists within 7 days.

### PAY: Payroll

Monthly, daily-wage and commission-only staff are paid correctly from one payroll, every run approved, with statutory deductions calculated and remitted on time.

**User stories**

- **PAY-S1** As an HR officer, I want one record per staff member with pay type, bank, pension and tax details so that payroll has everything it needs.
- **PAY-S2** As a manager, I want daily-wage workers' pay to come from the shifts they actually worked so that I don't keep a separate attendance book.
- **PAY-S3** As an owner, I want attendants paid commission per litre sold so that pay follows performance.
- **PAY-S4** As an HR officer, I want PAYE, pension and NHF calculated from current rates maintained by Dip Ledger so that I don't maintain tax tables.
- **PAY-S5** As an owner, I want every pay run reviewed by the accountant and approved by me before money moves.
- **PAY-S6** As a staff member, I want my payslip in the app and by email so that I can see how my pay was worked out.
- **PAY-S7** As a staff member, I want to request a salary advance and see it repaid automatically.
- **PAY-S8** As an owner, I want approved cash shortages deducted from the attendant's pay so that shortages have consequences.

**Acceptance criteria**

1. **PAY-01** Staff record: name, staff number, station(s), grade, start date, end date, pay type (monthly, daily wage, commission only), bank name, account number, account name, BVN-verified flag (verified by name match through Paystack account resolution; BVN itself is not stored), PFA and RSA PIN, tax ID (TIN), NHF number, next of kin. Sensitive fields are encrypted at rest and visible only with payroll.staff.records.
2. **PAY-02** Monthly pay elements per staff: basic, housing, transport, other named allowances, each taxable or not; overtime rate; one-off bonuses per run.
3. **PAY-03** Daily wage: a day rate per staff (or per grade), with days worked taken from attendance. Attendance comes from closed fuel shifts and till sessions automatically, plus manual entries by a manager for non-POS staff (cleaners, security). A shift longer than the tenant's half-day threshold counts as a full day.
4. **PAY-04** Commission: rules per staff or grade, of three kinds: ₦ per litre sold (optionally per product), ₦ per shift worked, % of mart sales value. Commission is calculated from closed shifts and tills in the pay period. Staff can have commission on top of monthly or daily pay, or commission only.
5. **PAY-05** Pay frequencies: monthly for salaried staff; daily, weekly or monthly for daily-wage and commission staff. Each frequency has its own pay run, and each run goes through the pay-run approval chain.
6. **PAY-06** Statutory deductions are calculated from platform-maintained tables with effective dates: PAYE using the Nigeria Tax Act 2025 bands in force from 1 January 2026 (0% on the first ₦800,000 of annual taxable income, then 15%, 18%, 21%, 23% and 25% bands, and rent relief of 20% of annual rent up to ₦500,000), employee pension 8% and employer pension 10% of basic, housing and transport, and NHF 2.5% of basic. Seed values are checked against [PwC tax summaries](https://taxsummaries.pwc.com/nigeria/individual/taxes-on-personal-income) and a Nigerian payroll adviser before Phase 2 starts **\[Assumption\]**.
7. **PAY-07** For daily and weekly runs, PAYE is computed on an annualised basis and trued up in the last run of each month, so monthly PAYE equals what a monthly run would compute; a test suite of at least 25 cases covers each pay type and the true-up.
8. **PAY-08** Other deductions: salary advance and loan repayments, approved attendant shortages (BR-SHF-13), and named voluntary deductions. Total deductions in a run cannot take net pay below a tenant-set minimum (default 50% of gross); excess is carried to the next run and flagged.
9. **PAY-09** Pay run lifecycle: draft (prepared by HR), in review (accountant), approved (owner or rule), paid, closed. Any edit after review sends it back to draft. Variance vs previous run is shown per staff member (new joiners, leavers, changes over 10%).
10. **PAY-10** On approval, the run produces: payslips (PDF, in app and emailed), a bank payment file in CSV for bulk upload (generic layout plus layouts for 2 Nigerian banks the pilots use **\[Assumption\]**), and optionally a bulk transfer through Paystack Transfers once the tenant has linked its Paystack account.
11. **PAY-11** Payment status per staff line: pending, paid, failed (with reason), paid manually. Failed transfers can be retried or marked paid manually.
12. **PAY-12** Remittance schedules per run and per month for PAYE (by state of residence), pension (by PFA) and NHF, as PDF and Excel, with due-date reminders (PAYE and pension by the 10th of the following month, by default).
13. **PAY-13** Salary advances and loans: requested by staff or HR, approved through APR, paid as an expense, then repaid by fixed instalments deducted in pay runs; balance and schedule visible to the staff member.
14. **PAY-14** Staff self-service (Android app and web): view payslips for the last 24 months, request an advance, see advance and loan balances, see own attendance and commission per period.
15. **PAY-15** Payroll cost posts to each station's P&L by the station the staff member worked at; staff working at several stations are split by days worked.
16. **PAY-16** Payroll reports: payroll summary, payroll by station, statutory deductions, advances and loans outstanding, year-to-date earnings per staff, and an annual tax summary per staff.

### CUS: Wholesale customer accounts and credit control

Business customers buy on prepaid or credit terms, and nobody can sell beyond a limit without the owner's logged decision.

**User stories**

- **CUS-S1** As a sales officer, I want a full profile for each business customer, including approved vehicles and drivers, so that only authorised people collect fuel on the account.
- **CUS-S2** As an owner, I want to set a credit limit and payment terms per customer so that exposure is controlled.
- **CUS-S3** As an attendant, I want the app to tell me instantly whether an account can buy so that I don't have to call anyone.
- **CUS-S4** As an accountant, I want statements and ageing so that I can chase overdue customers.
- **CUS-S5** As a customer on a prepaid account, I want my deposits and purchases on one statement so that I can reconcile.

**Acceptance criteria**

1. **CUS-01** Customer account: company name, RC number, TIN, address, contacts (name, role, email, phone), delivery sites (address, GPS, site contact), customer group, account type (prepaid or credit), status (active, on hold, closed), sales officer.
2. **CUS-02** Approved vehicles (plate number, type, tank capacity) and drivers (name, phone, ID) per account; station sales on account require a listed vehicle, and optionally a listed driver.
3. **CUS-03** Credit accounts have credit limit, payment terms in days, and grace days; only credit.limit.set can change the limit, through the "credit limit change" approval rule.
4. **CUS-04** Available credit, hold and override follow BR-CRD-01 to BR-CRD-03; a hold sets status "on hold" and lifts automatically when the cause clears.
5. **CUS-05** Prepaid wallets follow BR-CRD-04; deposits are recorded by the accountant or matched automatically from the customer's virtual account (INVC-06) where the tenant has connected its own Paystack account (INVC-09).
6. **CUS-06** Offline sales on account at a station follow BR-CRD-05; the device shows available credit and last-sync time on the sale screen.
7. **CUS-07** Statement of account for any period: opening balance, invoices, payments, credit notes, deposits, closing balance; PDF and Excel; emailable from the screen.
8. **CUS-08** Ageing report with buckets 0–30, 31–60, 61–90, 90+ days past invoice date, per customer and total, at any past date.
9. **CUS-09** Payment reminders by email at 3 days before due, on due date and every 7 days after, per tenant settings, stopping when paid.
10. **CUS-10** Customer import from Excel with the same validate-then-confirm flow as SET-08.
11. **CUS-11** Each account is enabled for fuel wholesale, mart wholesale or both (BR-MWH-07), with a customer group for each. Mart-enabled accounts get a printable customer QR so cashiers can identify them at the till (MWH-09), and a list of stations where they may buy.

### QPR: Price lists and quotes

Bulk prices are set by group, volume and customer, and a quote locks a price for a fixed period even when pump prices move.

**User stories**

- **QPR-S1** As an owner, I want volume-tier prices by customer group so that large buyers get consistent discounts.
- **QPR-S2** As a sales officer, I want to send a quote that holds a price for a few days so that the customer can commit with confidence.
- **QPR-S3** As an owner, I want to see margin on every quote against latest cost so that we don't sell below cost.

**Acceptance criteria**

1. **QPR-01** Price lists per customer group and product with volume tiers (e.g. 0–9,999 L, 10,000–32,999 L, 33,000 L+), effective dates and fulfilment route (station or depot-direct).
2. **QPR-02** Negotiated price per customer and product, with effective and expiry dates.
3. **QPR-03** Price resolution for an order follows BR-PRC-03 and shows which source supplied the price.
4. **QPR-04** A quote has customer, product lines, quantity, price, route, delivery site, freight charge, validity (default 3 days), VAT treatment, terms and status (draft, sent, accepted, expired, cancelled). It is emailed as PDF.
5. **QPR-05** The quote screen shows estimated margin per litre and total: price − (weighted average cost for station route, or the latest depot price plus estimated freight for depot-direct).
6. **QPR-06** A quote below a tenant-set margin floor (default ₦5 per litre) requires approval via a "low margin quote" rule.
7. **QPR-07** An accepted quote converts to an order in one action, carrying its locked price; expired quotes cannot be converted.

### ORD: Bulk orders, from station tank and depot-direct

Every bulk order follows one flow from order to payment, and its route decides where the stock comes from and how margin is calculated.

**User stories**

- **ORD-S1** As a sales officer, I want to take an order and choose whether it is filled from a station tank or straight from a depot so that the stock and cost are right either way.
- **ORD-S2** As a station manager, I want bulk loadings from my tank recorded with meters and dips so that my wet stock still reconciles.
- **ORD-S3** As an owner, I want depot-direct orders to show depot cost, freight and margin so that I know what each deal earned.
- **ORD-S4** As a customer collecting at the station, I want my driver to load against the order so that I don't pay at the pump.

**Acceptance criteria**

1. **ORD-01** Order lifecycle: draft, pending approval (if over credit or low margin), approved, scheduled, loading, in transit (delivered orders), delivered or collected, invoiced, paid, closed, cancelled (with reason). Each transition is timestamped and attributed.
2. **ORD-02** An order records customer, product, quantity, price (from QPR-03 or quote), route (station tank or depot-direct), fulfilment (customer collects or we deliver), delivery site, requested date, and vehicle and driver (customer's) or truck (ours, Phase 3; until then free-text truck and driver).
3. **ORD-03** Credit check (BR-CRD-01 to 03) runs when the order is approved and again at loading; failure at loading blocks loading.
4. **ORD-04** Station-tank route: loading records the tank, nozzle or loading arm meter before and after (or dips before and after), loaded litres, seal numbers and time. Litres leave the tank and appear as bulk sales in wet-stock reconciliation (BR-WET-02), not as pump sales in any shift.
5. **ORD-05** Depot-direct route: records depot, supplier, depot purchase price per litre, loading ticket (number, date, litres), truck, freight cost (hired or own, Phase 3 adds trip costing), and delivered litres. Stock never enters a station tank and never affects station wet stock.
6. **ORD-06** Depot-direct margin = (selling price × delivered litres) − (depot price × loaded litres) − freight − other costs; transit loss = loaded − delivered litres, shown against tolerance (default 0.25%).
7. **ORD-07** Partial fulfilment: an order can be loaded and delivered in several loads; each load has its own ticket and the order closes when the quantity is met or the remainder is cancelled.
8. **ORD-08** Customer-collect orders can be fulfilled at the pump by the attendant: they select the order, record litres against it, and the sale posts to the order, not to the shift's cash expected.
9. **ORD-09** Order list and board view by status, filterable by customer, route, station, sales officer and date.
10. **ORD-10** Bulk sales report: litres and value by customer, product, route and station; margin per order and per customer.

**Order documents and Phase 2 delivery recording**

11. **ORD-11** Order confirmation: once an order is approved, a user with order.confirmation.send can email the customer an order confirmation PDF showing order number, products, quantities, price and its source (BR-PRC-03), route, fulfilment, delivery site, requested date and payment terms. Sending is logged on the order.
12. **ORD-12** Pro-forma invoice: for prepaid or pay-before-delivery customers, a user with proforma.issue creates a pro-forma from an order showing the amount due, the business's bank details (INVC-08) and, where connected, a payment link (INVC-05). A pro-forma does not post to the customer ledger; payments received against it are held as wallet credit and applied when the final invoice is issued after delivery.
13. **ORD-13** Who records what: loading is recorded by a user with order.loading.record at the loading station (manager or storekeeper; dispatch officer from Phase 3); delivery or collection is confirmed by a user with order.delivery.confirm. Each action records user, device and time, and the order timeline shows both.
14. **ORD-14** Proof of delivery before Phase 3: confirming a delivered load records delivered litres, receiver name and phone, date and time, seal status (intact or broken, with photo if broken), and proof as either the receiver's signature on the app or web screen, or a photo or scan of the signed paper delivery note. Dip Ledger generates a printable delivery note PDF per load before dispatch for the receiver to sign, and emails the completed note to the customer contact. Confirming without proof needs a manager reason and is flagged in the bulk sales report. From Phase 3, loads on a trip use DSP-05 and DSP-06; loads not on a trip keep this flow.

### MWH: Mart wholesale (lubricants, auto consumables and FMCG)

The business sells mart goods in bulk to mechanics, transporters, retailers and fleet operators by unit, pack, carton or drum, at customer prices, on the same accounts, credit, orders, invoices and payment collection as fuel wholesale. Retail sales stay as in POS and INV.

**User stories**

- **MWH-S1** As an owner, I want carton and drum prices for trade customer groups (mechanics, retailers, fleets) so that bulk buyers get consistent prices without haggling at the till.
- **MWH-S2** As a sales officer, I want to take an order for 50 cartons of drinks and 20 drums of engine oil on credit so that mart wholesale runs through the same flow as fuel orders.
- **MWH-S3** As a cashier, I want to attach a known trade customer to a sale so that their price and account terms apply automatically.
- **MWH-S4** As a storekeeper, I want stock reserved when an order is approved and a picking list to fill it so that retail customers don't buy stock that is already promised.
- **MWH-S5** As an owner, I want wholesale and retail mart sales and margins shown separately so that I know which channel earns more.

**Acceptance criteria**

1. **MWH-01** Mart price lists per customer group, per item and sellable unit (each, pack, carton, drum), with quantity tiers, effective dates, company or station scope, and a VAT-inclusive or VAT-exclusive flag. Price lists import from and export to Excel with the validate-then-confirm flow of SET-08.
2. **MWH-02** Negotiated mart prices per customer, item and unit, with effective and expiry dates.
3. **MWH-03** Price resolution follows BR-MWH-02 and every order, quote and POS line stores its price source. A price below the margin floor (BR-MWH-05) needs approval through the "low margin quote" rule.
4. **MWH-04** Quotes (QPR-04) can hold mart lines alongside or instead of fuel lines, with item, unit, quantity, price, VAT and line margin.
5. **MWH-05** Orders (ORD-02) can hold mart lines: item, unit, quantity, price and fulfilling station. Minimum order quantity and sell-in-multiples (BR-MWH-03) are enforced, and the credit check (ORD-03) uses the whole order value.
6. **MWH-06** Approving an order reserves the mart stock at the fulfilling station (BR-MWH-04). The storekeeper prints a picking list, records picked quantities with order.loading.record, and short picks are either backordered or cancelled with a reason. Collection or dispatch issues the stock through the stock ledger (entry type "wholesale issue"), batches first-expiry-first-out. Order confirmations, pro-formas and delivery notes (ORD-11, ORD-12, ORD-14) list mart lines with unit, quantity and, for expiry-tracked items, batch and expiry.
7. **MWH-07** Invoices (INVC-01) carry mart lines with VAT by item status (BR-MWH-06), showing net, VAT and gross per line and in total. Payment collection follows BR-COL.
8. **MWH-08** Wholesale returns reference the invoice, record reason and inspection result (back to stock or write-off), and produce a credit note through INVC-03.
9. **MWH-09** Trade sale at the till: a cashier with mart.trade.sale attaches a customer by search or by scanning the customer's QR (CUS-11). The till then applies the customer's prices (BR-MWH-02), offers a unit selector (each, pack, carton, drum), enforces minimum quantities and multiples, and shows the saving against retail. Payment can be any method, including account (POS-05), with the credit check and offline allowance of BR-CRD-01 to 05.
10. **MWH-10** A trade sale on account creates an invoice automatically with the customer's payment terms; a cash trade sale prints a receipt that shows the customer's name and TIN.
11. **MWH-11** Customer price lists for mart items sync to station devices for customers allowed at that station, so trade sales work offline; changes apply at next sync. Without a customer attached, the till always charges retail; changing a customer price at the till follows the discount limits of POS-06.
12. **MWH-12** Lubricant drums can be sold whole as wholesale units or opened for litre sales (BR-MRT-03); litres from an open drum can also be sold at a customer's per-litre price.
13. **MWH-13** Reports: mart sales split into retail and trade, by item, category, customer and station, with margin; mart trade sales appear as their own line in the daily sales report (RPT-03) and in the bulk sales report (ORD-10).

### INVC: Invoicing, payments and dedicated virtual accounts

Every bulk sale is invoiced correctly and customers pay the business directly: by bank transfer to the business's own account by default, or by payment link and virtual account for businesses that connect their own Paystack account.

**User stories**

- **INVC-S1** As an accountant, I want invoices created from delivered orders so that nothing delivered goes unbilled.
- **INVC-S2** As an accountant, I want each customer to have their own bank account number so that their transfers are identified without guesswork.
- **INVC-S3** As a customer, I want a payment link on my invoice so that I can pay by card or transfer immediately.
- **INVC-S4** As an accountant, I want credit notes for short deliveries and price disputes so that balances are right.

**Acceptance criteria**

1. **INVC-01** Invoices are created from delivered or collected orders (one or many loads per invoice), or manually; they carry customer details, lines, VAT where the product is VATable (fuel products are VAT-exempt by default, tenant-configurable), due date from payment terms, and a unique number per tenant.
2. **INVC-02** Invoice status: draft, issued, partly paid, paid, overdue, void (with reason; void only if no payments). Issued invoices are immutable; changes are made by credit note.
3. **INVC-03** Credit notes reference an invoice, have reason codes (short delivery, price adjustment, return, goodwill) and need approval via a "customer refund / credit note" rule above a limit.
4. **INVC-04** Payments record method, amount, date, reference, the tenant bank account that received the money, and an optional proof of payment (image or PDF, max 10 MB); allocation follows BR-CRD-07; overpayments sit as unallocated credit on the account.
5. **INVC-05** Payment links (only for tenants that have connected their own Paystack account, INVC-09): the invoice PDF and email include a Paystack payment link created on the tenant's own Paystack account; a verified webhook records the payment and allocates it automatically. Tenants without a connection get no link and nothing on the invoice refers to one.
6. **INVC-06** Dedicated virtual accounts (only for tenants with their own Paystack connected, INVC-09): each credit or prepaid customer can be given a dedicated virtual account created on the tenant's own Paystack account; incoming transfers arrive by webhook and are recorded as payments or wallet deposits on that customer within 1 minute.
7. **INVC-07** Invoice data is stored in a structure that maps to NRS e-invoicing fields (seller and buyer TIN, line items, VAT, unique identifier, timestamps) so an e-invoicing provider can be plugged in in Phase 3 (EINV).
8. **INVC-08** Bank-transfer collection (default for every tenant): the tenant records one or more receiving bank accounts (bank, account number, account name), company-wide or per station. Invoices, pro-forma invoices (ORD-12) and statements print the chosen account(s) and tell the customer to quote the invoice number as the transfer reference.
9. **INVC-09** Connect own Paystack (optional tenant setting): a user with payment.provider.manage enters the tenant's own Paystack secret and public keys. Dip Ledger verifies them with a test API call, stores the secret key encrypted at application level, shows it masked, and never writes it to logs, exports or error reports. Dip Ledger shows a webhook URL unique to the tenant for the owner to set in their Paystack dashboard, and verifies each webhook's signature with that tenant's key. Disconnecting stops new links and virtual accounts and keeps all existing payment records.
10. **INVC-10** Manual matching: the accountant imports a bank statement (CSV, as in RPT-09); Dip Ledger proposes matches between statement credits and open invoices or wallet top-ups by amount and by invoice number or customer name in the narration; the accountant confirms each match, and unmatched lines stay in a queue until matched or marked "not a customer payment".
11. **INVC-11** Dip Ledger never collects tenants' customer money (BR-COL-01): the platform's own Paystack account is used only for Dip Ledger subscription billing (BIL), and no subaccounts, split payments or settlements carry tenant customer funds. Every payment-link and virtual-account call uses the tenant's own credentials, and an automated test fails if it falls back to platform keys.

### ACC: Accounting exports

The accountant gets clean, mapped files that Zoho Books, QuickBooks Online and Sage can import, without retyping.

**User stories**

- **ACC-S1** As an accountant, I want to map Dip Ledger's categories to my chart of accounts once so that every export lands in the right accounts.
- **ACC-S2** As an accountant, I want a monthly general journal export so that I can post it in one go.

**Acceptance criteria**

1. **ACC-01** Account mapping screen: every revenue type (fuel by product, mart by category, bulk), cost type (fuel cost, mart cost), expense category, payroll element, VAT, cash, bank and receivable/payable control account maps to a tenant account code and name.
2. **ACC-02** General journal export (CSV and Excel) for any date range: date, journal number, account code, account name, station (as class or tracking category), description, debit, credit. Each journal balances; the export fails with a list of unmapped items if any exist.
3. **ACC-03** Ready-to-import files for Zoho Books, QuickBooks Online and Sage (Nigeria editions) for sales, purchases/bills, expenses and payroll journals, following each package's documented import templates, verified by importing into a trial account of each before release.
4. **ACC-04** Each export run is recorded (who, when, range, file); re-exporting a range that was already exported warns about duplicates.
5. **ACC-05** Starter tenants get plain Excel exports of sales, purchases and expenses only.

### ROL: Custom roles

Growth and Enterprise tenants can shape roles to their organisation without weakening controls.

**User stories**

- **ROL-S1** As an owner, I want a "supervisor" role that can close shifts but not approve variances so that roles match how my stations are run.

**Acceptance criteria**

1. **ROL-01** An owner can copy a default role, rename it and add or remove permissions from the full permission list grouped by module, with a description of each permission.
2. **ROL-02** Default roles cannot be deleted, only hidden; custom roles in use cannot be deleted until no user holds them.
3. **ROL-03** Permissions that make a role able to approve its own work are allowed, but ROLE-03 is still enforced at runtime.
4. **ROL-04** Role changes are audited and take effect per ROLE-05.
5. **ROL-05** A "view as role" preview shows which menus and actions a role sees.

### CMP: Compliance registers

Licences, calibrations, inspections and quality checks are recorded with expiry reminders, so a station is ready for an NMDPRA visit at any time.

**User stories**

- **CMP-S1** As an owner, I want reminders before each licence or permit expires so that no station trades unlicensed.
- **CMP-S2** As a manager, I want to record inspections and their findings so that I can show what was fixed.

**Acceptance criteria**

1. **CMP-01** Licence and permit register per station: type (NMDPRA retail outlet licence, fire certificate, state signage, environmental and others the tenant adds), number, issuer, issue date, expiry date, document file.
2. **CMP-02** Reminders by push and email at 90, 60 and 30 days before expiry and on the expiry date, to owner and station manager.
3. **CMP-03** Pump calibration register: pump, nozzle, date, calibrated by, certificate file, next due date; reminder 14 days before due.
4. **CMP-04** Inspection log: date, agency, inspector, findings, sanctions, corrective actions with owner and due date, status, attachments.
5. **CMP-05** Product quality checks: date, tank, product, test type (e.g. density, appearance, water), result, pass/fail, attachments.
6. **CMP-06** A compliance dashboard shows per station: items valid, due in 30 days, expired, open corrective actions.

### AI2: AI assistance for data entry and control

AI reads documents into forms, suggests bank matches, flags suspicious patterns and briefs approvers, so staff type less and owners catch leakage sooner. Every output is a suggestion a person accepts or ignores (BR-AI-01 to 08).

**User stories**

- **AI2-S1** As a storekeeper, I want to photograph a supplier invoice and have the goods receipt filled in so that receiving takes minutes, not half an hour.
- **AI2-S2** As a manager, I want to photograph a waybill or loading ticket and have the delivery or load filled in so that I don't retype numbers from paper.
- **AI2-S3** As an accountant, I want suggested matches for unmatched bank statement lines so that reconciliation goes faster.
- **AI2-S4** As an owner, I want to be told about suspicious patterns in plain language with the evidence so that I can act before small leaks become large.
- **AI2-S5** As an approver, I want a short summary and any warning signs on each request so that I approve with confidence.
- **AI2-S6** As an owner, I want to choose which AI features are on and see what they cost so that spending stays under control.

**Acceptance criteria**

1. **AI2-01** AI settings: an owner with ai.settings.manage turns each AI feature on or off and sees month-to-date usage and cost against the cap, with 12 months of history (BR-AI-04, BR-AI-05).
2. **AI2-02** Document reading: on the goods receipt (INV-03), supplier invoice (INV-12), fuel delivery (WET-03), depot loading (ORD-05), expense (EXP2-01) and delivery note (ORD-14) screens, the user photographs or uploads a document (image or PDF, max 10 MB). Within 20 seconds the form is pre-filled; each filled field is marked "AI-filled" and low-confidence fields are highlighted. The user must review and save, and the document is attached to the record.
3. **AI2-03** The fields for each document type are defined once in packages/contracts. The model returns structured output validated against that schema; an invalid response fills nothing and tells the user to enter the data by hand.
4. **AI2-04** Line items are matched to catalogue items by name, SKU, barcode and the supplier's past receipts; unmatched lines are flagged for the user to pick.
5. **AI2-05** A document photographed offline is queued and read when the device is back online; the user is notified when the pre-fill is ready and can type the data by hand meanwhile.
6. **AI2-06** Field-level accuracy is at least 95% on an evaluation set of 200 pilot documents, at least 40 per document type **\[Assumption\]**.
7. **AI2-07** Bank match suggestions: for each unmatched statement line (INVC-10, RPT-09) the accountant sees up to 3 candidates (invoice, wallet top-up, cash lodgement, supplier refund) with the reason for each. Accepting one creates the match through the normal flow. Top-1 accuracy is at least 85% on the evaluation set, and the acceptance rate is tracked.
8. **AI2-08** Anomaly alerts: a nightly job per tenant runs deterministic detectors in packages/domain (repeated small shortages by attendant or pump, wet-stock losses after deliveries, dips that don't match deliveries, unusual voids, returns or discounts by till, expenses just under an approval limit, split requests, after-hours activity, meter-reading jumps). Claude then groups, ranks and explains the flagged items in plain language as an alert digest.
9. **AI2-09** Each anomaly alert has severity, linked evidence records, an explanation, and actions: dismiss (with reason), assign for investigation, or mark confirmed. Feedback tunes detector thresholds per tenant. Alerts never charge, block or penalise anyone.
10. **AI2-10** Approvals assistant: every approval request (APR) shows a summary of up to 3 lines and flags for amount against history for the category, payee and station; budget remaining; possible duplicate; split-request pattern; and a receipt whose read total (AI2-02) differs from the requested amount. Approve and reject work exactly as before.
11. **AI2-11** Summaries are generated in the background when a request is created. If AI is unavailable or capped, the request shows "no AI summary" and approval goes ahead normally.
12. **AI2-12** Every AI output is labelled "AI suggestion: check before use" and has a helpful or not-helpful control with an optional reason; feedback is stored per feature for evaluation.

## Phase 3 modules: logistics and scale

Phase 3 runs the tanker fleet, lets wholesale customers serve themselves, opens Dip Ledger to other systems, and prepares the platform for hundreds of tenants.

| Code | Module | Plan |
| --- | --- | --- |
| FLT | Truck fleet: owned and hired | Enterprise; add-on on Growth |
| DSP | Dispatch, trips and proof of delivery | Enterprise; add-on on Growth |
| FCD | Fleet cards and vouchers | Enterprise; add-on on Growth |
| PRT | Customer portal | Enterprise; add-on on Growth |
| CRP | Custom reports and scheduled reports | Enterprise |
| API | Open API and webhooks | Enterprise |
| EINV | E-invoicing adapter (NRS) | Growth+ (when mandated for the tenant) |
| ATG | Automatic tank gauge adapter | Growth+ |
| L10N | Local-language labels | All |
| SCL | Scale and resilience | Platform |
| AI3 | AI insight and planning: ask your business, briefing explanations, forecasting, pricing suggestions | Same AI add-on as AI2, on Growth only; included in Enterprise; not on Starter |

### FLT: Truck fleet, owned and hired

Every truck that moves product, owned or hired, has its documents, compartments, costs and trips in one place, so freight cost per litre is always known.

**User stories**

- **FLT-S1** As a dispatch officer, I want each owned truck's compartments, documents and maintenance on record so that only roadworthy, compliant trucks are dispatched.
- **FLT-S2** As a dispatch officer, I want hauliers and their rates on record so that hired trips are costed automatically.
- **FLT-S3** As an owner, I want the full cost of each owned truck (fuel, maintenance, driver pay, allowances) so that I know whether owning beats hiring.

**Acceptance criteria**

1. **FLT-01** Owned truck: plate number, make, model, year, capacity, compartments (number, capacity each), status (available, on trip, maintenance, out of service), assigned driver, current odometer.
2. **FLT-02** Truck documents: road worthiness, insurance, vehicle licence, hackney permit, calibration chart, NMDPRA/DPR haulage permit and others the tenant adds, with expiry dates; reminders at 30, 14 and 1 day; a truck with an expired mandatory document cannot be dispatched without an owner override.
3. **FLT-03** Maintenance log: date, type (service, repair, tyres), odometer, vendor, cost (posted as an expense through EXP2), next service due by date or km.
4. **FLT-04** Drivers and motor boys: staff records (PAY-01) with licence number and expiry, assigned truck, trip allowance rules.
5. **FLT-05** Hauliers: company, contacts, bank details, trucks offered (plate, capacity), rate cards per route (₦ per trip, per litre or per km), performance (trips, transit loss %).
6. **FLT-06** Hired trips create a haulier payable; haulier invoices and payments are recorded and the haulier statement shows balance.
7. **FLT-07** Truck cost report per period: trips, litres moved, km, fuel used, maintenance, driver pay and allowances, cost per litre moved and per km; same for hauliers using hire cost.

### DSP: Dispatch, trips and proof of delivery

Every delivery trip is planned, loaded, tracked to the customer and signed for, with transit loss measured against tolerance.

**User stories**

- **DSP-S1** As a dispatch officer, I want to assign orders to a truck and driver on a board so that I can plan the day's deliveries.
- **DSP-S2** As a driver, I want my trip on my phone with the delivery address and what to deliver so that I don't need paper instructions.
- **DSP-S3** As a customer's site contact, I want to sign on the driver's phone so that delivery is confirmed on the spot.
- **DSP-S4** As an owner, I want transit losses per trip, driver and truck so that I can act on repeated losses.

**Acceptance criteria**

1. **DSP-01** A trip has: truck (owned or hired), driver, origin (depot or station tank), one or more orders with compartment allocation, planned date and route, status (planned, loading, loaded, in transit, delivering, delivered, closed, cancelled).
2. **DSP-02** Dispatch board shows open delivery orders and available trucks; allocating an order checks compartment capacity and document validity (FLT-02).
3. **DSP-03** Loading record per compartment: product, loaded litres (ticket or meter), seal numbers, loading ticket photo; station-tank origin updates wet stock per ORD-04.
4. **DSP-04** The driver app (Android, own phone, invite code plus PIN) shows assigned trips, lets the driver start the trip, records departure and arrival times, and works offline.
5. **DSP-05** Delivery record: seal check (intact or broken, with photo), delivered litres per compartment (customer's dip or meter), customer signature on screen and name, photos, time and GPS point. GPS is captured only at trip events, not tracked continuously **\[Assumption\]**.
6. **DSP-06** Delivery ticket PDF is generated on delivery and emailed to the customer contact; the order moves to delivered and can be invoiced.
7. **DSP-07** Transit loss = loaded − delivered litres per compartment; above tolerance (default 0.25%) it raises an alert and a transit-loss claim that can be charged to the haulier (hired) or driver (owned, through payroll with approval).
8. **DSP-08** Trip costs: fuel issued to the truck, driver allowances, tolls and levies, haulier charge; freight cost per litre delivered posts to the order's margin (ORD-06).
9. **DSP-09** Reports: trips per period, on-time delivery %, transit loss by truck, driver, haulier and route.
10. **DSP-10** Mart wholesale orders can ride on a trip as dry-cargo lines (no compartment): picked quantities load onto the trip, and the driver confirms delivered quantities per line; shortages raise a delivery claim and, if accepted, a credit note (MWH-08).

### FCD: Fleet cards and vouchers

A customer's drivers fill up at any of the tenant's stations with a card code or QR, charged to the company account within per-vehicle limits.

**User stories**

- **FCD-S1** As a transport company, I want my drivers to fill up at any of your stations without cash so that I control what they spend.
- **FCD-S2** As an attendant, I want to scan the driver's QR and see the allowed litres so that I fill only what's allowed.

**Acceptance criteria**

1. **FCD-01** Fleet cards are issued per vehicle (or per driver) on a customer account, as a printable QR card with a 10-character code; each has status, product allowed, limits per fill, per day and per month (litres or ₦), and stations allowed.
2. **FCD-02** At the pump, the attendant scans the QR or types the code; the app shows vehicle, allowed product and remaining limit, and records the sale as payment method "fleet card" (BR-SHF-06).
3. **FCD-03** Offline, the device checks limits from its last sync and allows up to the offline allowance (BR-CRD-05); the server rechecks on sync and flags breaches.
4. **FCD-04** A card can be blocked instantly by the tenant or by the customer (PRT); the block reaches devices at next sync and the server rejects later uploads with a flag, not a silent drop.
5. **FCD-05** One-off vouchers (fixed litres or ₦, expiry date) can be issued and redeemed once.
6. **FCD-06** Fleet-card sales appear on the customer's statement with vehicle, station, date, litres and odometer (optional entry).

### PRT: Customer portal

Wholesale customers place orders, see statements and pay online without phoning the sales officer.

**User stories**

- **PRT-S1** As a customer's purchasing officer, I want to place an order and see its status so that I don't need to call.
- **PRT-S2** As a customer's accountant, I want my statements and invoices online so that I can reconcile and pay.
- **PRT-S3** As a fleet manager, I want to see each vehicle's fills and block lost cards so that I control fuel spend.

**Acceptance criteria**

1. **PRT-01** Portal users are invited by the tenant per customer account; roles are portal admin (manages portal users and cards), buyer (places orders) and viewer.
2. **PRT-02** Portal users see only their own account: orders, deliveries and delivery tickets, invoices, statement, payments, fleet cards and fills.
3. **PRT-03** Orders placed in the portal enter ORD as draft with source "portal" and are priced by BR-PRC-03; the customer sees the price and available credit before submitting.
4. **PRT-04** Customers see the business's bank details on every invoice and pro-forma (INVC-08) and can upload proof of a transfer for the accountant to confirm; where the tenant has connected its own Paystack account (INVC-09), they can also pay by payment link (INVC-05) or see their dedicated virtual account details (INVC-06).
5. **PRT-05** The portal is branded with the tenant's name and logo and works on a phone browser.
6. **PRT-06** Portal orders can include mart items in the units, minimum quantities and prices of the customer's group (BR-MWH-02, 03), with available-to-sell shown per item.

### CRP: Custom reports and scheduled reports

Enterprise tenants build their own reports from the same data without asking for development.

**Acceptance criteria**

1. **CRP-01** A report builder over curated datasets (fuel sales, mart sales, wet stock, expenses, payroll, wholesale, trips) lets users choose columns, filters, grouping, totals and a chart type.
2. **CRP-02** Saved reports are shared with chosen roles and respect station scope and RLS.
3. **CRP-03** Any report (built-in or custom) can be scheduled daily, weekly or monthly to email recipients as PDF or Excel.
4. **CRP-04** A query over 12 months of data for 20 stations returns in under 10 seconds; heavier queries run as background jobs.

### API: Open API and webhooks

Enterprise tenants and their partners integrate with Dip Ledger through a documented, versioned API.

**Acceptance criteria**

1. **API-01** REST API under /api/v1 with an OpenAPI 3 document, covering read access to stations, products, prices, shifts, sales, tanks, dips, deliveries, customers, orders, invoices and payments, and write access to customers, orders, prices and payments.
2. **API-02** API keys are created per tenant by the owner, with scopes and optional station restriction; keys are shown once, stored hashed, and can be revoked.
3. **API-03** Rate limit per key (default 60 requests per minute) with standard headers; pagination by cursor.
4. **API-04** Webhooks for: shift closed, delivery received, wet-stock variance, order status changed, invoice issued, payment received; signed with HMAC-SHA256, retried with exponential backoff for 24 hours, delivery log visible to the owner.
5. **API-05** Breaking changes only in a new version; v1 is supported for at least 12 months after v2 ships.

### EINV: E-invoicing adapter

When a tenant falls under the NRS e-invoicing mandate, their invoices are submitted through an approved provider without changing how they work.

**Acceptance criteria**

1. **EINV-01** An adapter interface (submit invoice, submit credit note, get status) with one implementation for an NRS-approved provider chosen at Phase 3 start **\[Assumption\]**.
2. **EINV-02** Per tenant: on or off, provider credentials, start date; mandated tenants cannot issue an invoice as final until it is accepted or queued for retry.
3. **EINV-03** The invoice stores the provider's reference, IRN or QR data and status, and prints the QR on the invoice PDF where required.

### ATG: Automatic tank gauge adapter

Stations with tank gauges feed dips automatically, which removes manual dip errors.

**Acceptance criteria**

1. **ATG-01** A gauge reading (tank, product level mm, water mm, temperature, volume if provided, time) can be pushed through the API or a station-side connector.
2. **ATG-02** Gauge readings are stored as dips with source "gauge"; manual dips remain possible and are compared with gauge readings, alerting on differences over 0.5%.
3. **ATG-03** With temperature available, the tenant can switch reconciliation to volumes corrected to 15°C (BR-WET-05).

### L10N: Local-language labels

Station staff can use the Android app in the language they are most comfortable with.

**Acceptance criteria**

1. **L10N-01** All Android app strings are in translation files from Phase 1 (no hard-coded text), so this module only adds languages.
2. **L10N-02** Languages: English, Nigerian Pidgin, Yoruba, Igbo, Hausa; chosen per user, defaulting to the station's setting.
3. **L10N-03** Numbers and money always display in the same format (₦1,234.50) regardless of language.

### SCL: Scale and resilience

The platform supports at least 500 tenants and 2,000 stations without changing the product.

**Acceptance criteria**

1. **SCL-01** Postgres runs on its own server with a streaming replica; reports read from the replica.
2. **SCL-02** Large tables (sales, stock ledger, audit log) are partitioned by month; queries for the current month are unaffected by history size.
3. **SCL-03** Load test: 2,000 stations each syncing every 5 minutes at peak, API p95 under 500 ms, sync lag under 60 seconds.
4. **SCL-04** Disaster recovery drill twice a year: restore to a new server from B2 with RPO under 5 minutes and RTO under 4 hours.
5. **SCL-05** Per-tenant data export and per-tenant restore (to a point in time, into a separate schema for comparison) are available as admin tools.

### AI3: AI insight and planning

Owners ask questions of their own data, get daily briefings that explain why numbers moved, and receive forecasts and price suggestions they can accept or ignore (BR-AI-01 to 08).

**User stories**

- **AI3-S1** As an owner, I want to ask "Which station lost the most fuel this month?" and get an answer with a chart so that I don't have to build a report.
- **AI3-S2** As an owner, I want my daily summary to explain why a number moved so that I know what to look at.
- **AI3-S3** As a manager, I want to know when each tank will run low and how much to order so that we never run dry or over-order.
- **AI3-S4** As a storekeeper, I want reorder quantities for mart items based on real demand so that fast movers don't run out.
- **AI3-S5** As a sales officer, I want a suggested price on each quote line so that I quote competitively without dropping below margin.

**Acceptance criteria**

1. **AI3-01** Ask your business: owners, managers and accountants with ai.assistant.use type a question in English (or use the phone keyboard's voice input) and get an answer within 20 seconds as text plus, where useful, a chart and a table.
2. **AI3-02** The assistant answers only by calling read-only tools over the curated datasets of CRP-01, inside the user's tenant and station scope with RLS and permissions applied. It never writes SQL directly and never sees another tenant's data.
3. **AI3-03** Every answer lists the datasets, filters and period it used, links to the matching report, and says when data is incomplete (for example, a station not synced since 14:00).
4. **AI3-04** Questions the data can't answer (such as future pump prices) get a clear "I can't answer that from your data".
5. **AI3-05** At least 90% of answers are correct on an evaluation set of 50 pilot questions with known answers.
6. **AI3-06** Briefing explanations: the daily owner summary (NOT-04) adds up to 5 "why it moved" notes, each tied to evidence, for example "Station 3 cash variance −₦48,000, 80% from two shifts by one attendant". They are generated by the nightly batch job.
7. **AI3-07** Fuel forecast: per tank, daily sales for the next 14 days from history, day of week, public holidays and price changes, with projected run-out date and a suggested order quantity that respects ullage and truck sizes (default 33,000 and 45,000 L).
8. **AI3-08** Mart reorder: per item and station, suggested reorder quantities that replace the fixed-level suggestion of INV-08 when the feature is on, respecting pack sizes and supplier minimums.
9. **AI3-09** Forecasts are computed by a statistical model in the worker; Claude only explains the forecast and the adjustments for events the owner enters (such as a road closure). Each forecast shows its error over the last 30 days.
10. **AI3-10** Wholesale pricing suggestions: on quotes (QPR-04, MWH-04) and mart price lists (MWH-01), a suggested price per line from cost, margin floor, the customer's history, past quote wins and losses and the current pump price, with a one-line reason. The user edits freely; nothing is applied automatically.
11. **AI3-11** Mart retail price suggestions: a weekly list of items whose margin fell below target after cost changes, with suggested new prices; the owner applies any of them through the normal price change (SET-10, SET-13).
12. **AI3-12** Forecasts beat a 7-day moving average baseline on pilot history before release; every AI3 feature shows its usage against the cap.

## Non-functional requirements

These apply to every module in every phase; a feature is not done until it meets them.

### Offline and sync

1. **NFR-01** No station-app write depends on a network call to complete (DEV-03); network failure never shows the user an error on a write.
2. **NFR-02** Zero lost or duplicated transactions under these tests: airplane mode for 72 hours then reconnect; app killed mid-upload; device rebooted mid-shift; two devices at one station offline for 8 hours then syncing in either order.
3. **NFR-03** Business totals (stock, credit balances, shift results) are computed on the server from synced records; device-side totals are previews (BR-CRD-06).

### Security and privacy

1. **NFR-04** Tenant isolation by RLS (PLT-01, PLT-02) with an automated cross-tenant test suite that runs on every pull request.
2. **NFR-05** All traffic over TLS 1.2+; HSTS on web apps; secrets only in Dokploy environment settings, except the Paystack and ZeptoMail keys set in the admin console (ADM-09), which are stored encrypted; never in the repository.
3. **NFR-06** Passwords hashed with Better Auth defaults (scrypt or argon2); PINs hashed; sensitive staff fields (bank, RSA PIN, TIN) encrypted at application level.
4. **NFR-07** OWASP ASVS level 1 controls; dependency scanning on every pull request; a security review before each phase's go-live. A moderate fault in a package is put right within 30 days.
5. **NFR-08** NDPA 2023 compliance: privacy notice, data processing terms, staff and customer personal data minimised, data subject requests handled within 30 days, tenant export on request, deletion 12 months after account closure.
6. **NFR-09** Platform admin access requires TOTP; support access follows ADM-06.

### Performance

| Measure | Target |
| --- | --- |
| Station app: record a fuel or mart sale (tap to saved) | under 300 ms on a 2 GB RAM Android 8 device |
| Station app: cold start to PIN screen | under 4 s |
| API p95 response, normal endpoints | under 500 ms |
| Web back office: dashboard load | under 3 s for 20 stations, 1 year of data |
| Sync: record on device to visible on web dashboard when online | under 60 s |
| Report export, up to 10,000 rows | under 15 s |

### Availability, backup and recovery

1. **NFR-10** Production uptime target 99.5% per month for API and web (station apps keep working through outages).
2. **NFR-11** pgBackRest: full weekly, differential daily, continuous WAL archiving to Backblaze B2; RPO 5 minutes, RTO 4 hours for Phases 1–2; restore drill monthly during Phase 1, quarterly after.
3. **NFR-12** file store buckets (photos, documents, exports) replicated or backed up to B2 daily.
4. **NFR-13** GlitchTip captures errors from app, web and API with release tags; Uptime Kuma checks API, web, PowerSync and ZeptoMail delivery; an external UptimeRobot check watches the server.

### Audit and data integrity

1. **NFR-14** Financial and stock records are never hard-deleted; corrections are reversing entries (BR-SHF-12, INV-01).
2. **NFR-15** Every list of money or stock that can be exported totals to the kobo or millilitre with the matching on-screen report (RPT-13).

### Usability

1. **NFR-16** Station-app touch targets at least 48 dp, primary actions reachable with one thumb, readable in sunlight (high-contrast theme), usable by staff with basic literacy (icons plus short labels). The station app's settings show the device, its station, the app version and the person signed in. Nothing is changed there in Phase 1.
2. **NFR-17** Every station-app string is translatable from Phase 1 (L10N-01).
3. **NFR-18** The web back office works on a phone browser at 360 px width for dashboard, approvals and reports.
4. **NFR-25** Every screen and every branded output that leaves the system (reports, PDFs, printouts, push, error pages, HTML emails) takes its colours and typefaces from the brand tokens package. Plain-text emails, data exports and thermal prints are exempt from colours and typefaces. Documents a tenant issues or prints, including thermal receipts, are headed by the tenant's name (and logo when set), with Dip Ledger only as a small 'Powered by' mark. Dip Ledger's own documents, such as subscription invoices, carry the Dip Ledger brand. CI blocks new hardcoded colours and fonts.

### Quality and delivery

1. **NFR-19** Every acceptance criterion has at least one automated test that names its ID; shared business rules (BR-\*) have unit tests in `packages/domain` run in CI.
2. **NFR-20** CI on every pull request: type check, lint, unit tests, integration tests against Postgres with RLS, cross-tenant suite; merges blocked on failure.
3. **NFR-21** Staging deploys automatically on merge to main; production deploys weekly after product-owner sign-off on staging.

### AI readiness and AI safety

1. **NFR-22** From Phase 1, the history AI needs is kept clean: append-only ledgers; reason codes as fixed lists, with free text only as a note; every price change, reading, void, discount and approval timestamped and attributed; document photos stored with their type and linked record and kept for at least 24 months. No Phase 2 or 3 AI feature may require a migration of Phase 1 records. Photos are made smaller on the device: at most 1600 px on the longest side and 2 MB; receipts under 300 KB (EXP1-06). Whoever may make a record may add its photo; with "own records only", only to their own.
2. **NFR-23** All AI calls go through one server-side AI gateway that enforces caps, data minimisation (BR-AI-06), usage logging, timeouts (30 seconds for interactive calls), retries and refusal fallbacks. An AI outage never blocks a core screen.
3. **NFR-24** AI prompts, model ids and output schemas are version-controlled; any change re-runs that feature's evaluation set (BR-AI-08).

## Build order

Phase 1 is built in 9 weeks to go live on Monday 15 February 2027; Phase 2 and Phase 3 each take about 10 weeks after their gate. Each week ends with a staging demo the product owner accepts against the listed ACs. Phase 2 and 3 dates are planning targets **\[Assumption\]** and are re-baselined at each gate.

The week-by-week plan below is run as one-week sprints (plan Monday, demo Friday), with goals, story IDs, dependencies, risks and hypercare weeks, in [Dip Ledger sprint plan (all phases)](SPRINT-PLAN.md). Sprint IDs: P1.1 to P1.9, P2.1 to P2.10, P3.1 to P3.10.

### Phase 1: 14 December 2026 to 14 February 2027

| Week | Dates | Modules and ACs | Done when |
| --- | --- | --- | --- |
| 1 | 14–20 Dec | Repository, CI, staging on Dokploy; PLT-01 to PLT-14; permission checks (ROLE-01 to 07); entitlement guard with seeded plans (BIL-08, BIL-12) | Two test tenants exist and cannot see each other's data (cross-tenant suite green) |
| 2 | 21–27 Dec | DEV-01 to DEV-12; SET-01 to SET-14; BR-NUM and BR-PRC in packages/domain | A station is set up, edited offline on a phone, then syncs |
| 3 | 28 Dec–3 Jan | SHF-01 to SHF-17; BR-SHF test suite; NOT-01, 02, 05, 07 (channels) | A full test shift closes with a correct variance; 30 worked examples pass |
| 4 | 4–10 Jan | WET-01 to WET-13; NOT-03 alerts for shifts and tanks; first run on real station devices | A day of dips and a delivery reconcile against meter sales |
| 5 | 11–17 Jan | POS-01 to POS-14; Bluetooth printing on pilot printers | A mart till runs a test day and closes balanced |
| 6 | 18–24 Jan | INV-01 to INV-13; EXP1-01 to EXP1-06 | Stock on hand matches a physical count in testing |
| 7 | 25–31 Jan | RPT-01 to RPT-14; NOT-04 daily owner summary | Owner sees all 4 pilot stations on one screen |
| 8 | 1–7 Feb | ONB-01 to ONB-08; BIL-01 to BIL-10, BIL-12 to BIL-14; ADM-01 to ADM-12; BR-SUB-06 to 11 | A new business signs up, sets up and pays without help |
| 9 | 8–14 Feb | NFR security review, restore drill, load test; pilot setup on site; staff training; parallel paper run starts | Pilot staff run a real shift alongside paper records |

Slip rule: if the build is more than one week behind at the end of week 5, week 8 (ONB, BIL, ADM) moves to the two weeks after go-live and pilot tenants are set up by hand, keeping 15 February.

After go-live, 15 February to 14 March 2027 is stabilisation: pilot fixes, any slipped week-8 work, and the Phase 1 gate review.

### Phase 2: 15 March to 23 May 2027 (go-live Monday 24 May)

| Week | Dates | Modules | Done when |
| --- | --- | --- | --- |
| 1 | 15–21 Mar | APR-01 to APR-10 (Phase 1 approvals migrated to rules); ROL-01 to ROL-05 | Phase 1 approval behaviour unchanged under default rules; a 3-step chain works end to end |
| 2 | 22–28 Mar | EXP2-01 to EXP2-08 | A month of expenses runs against budgets with correct budget vs actual |
| 3 | 29 Mar–4 Apr | PAY-01 to PAY-04 (staff records, pay elements, attendance from shifts, commission rules) | Attendance and commission for a test month match hand calculation |
| 4 | 5–11 Apr | PAY-05 to PAY-08 (statutory tables, frequencies, true-up, deductions) | 25 payroll test cases pass, checked by a payroll adviser |
| 5 | 12–18 Apr | PAY-09 to PAY-16 (runs, payslips, bank files, transfers, remittances, advances, self-service) | A mixed monthly, daily-wage and commission payroll is approved and paid in staging |
| 6 | 19–25 Apr | CUS-01 to CUS-11; MWH-09 to MWH-12 (trade sales at the till) | Holds, overrides and offline allowance behave per BR-CRD |
| 7 | 26 Apr–2 May | QPR-01 to QPR-07; ORD-01 to ORD-04, ORD-08 (station-tank route); MWH-01 to MWH-04 (mart price lists and quotes) | A bulk loading from a tank reconciles in wet stock |
| 8 | 3–9 May | ORD-05 to ORD-07, ORD-09 to ORD-14 (depot-direct, order confirmation, pro-forma, proof of delivery); MWH-05 to MWH-08, MWH-13 (mart orders, picking, invoicing, returns); INVC-01 to INVC-04 | A depot-direct order shows correct margin and is invoiced |
| 9 | 10–16 May | INVC-05 to INVC-11 (bank-details invoices, statement matching, optional own-Paystack connection with payment links and virtual accounts); ACC-01 to ACC-05 (CMP-01 to CMP-06 moves to the first hypercare week) | A bank transfer with proof is recorded and matched from a statement import; for a tenant with its own Paystack connected, a transfer to a customer's virtual account posts automatically; a month's journal imports into Zoho Books, QuickBooks and Sage trials |
| 10 | 17–23 May | Security review, restore drill, pilot training on payroll and wholesale | Pilot accountant runs a test payroll and a credit sale unaided |

AI2 is built in the hypercare weeks after the 24 May go-live, which stays unchanged: week of 31 May, AI gateway, settings, metering and document reading (AI2-01 to AI2-06); week of 7 June, bank-match suggestions (AI2-07); week of 14 June, anomaly alerts and approvals assistant (AI2-08 to AI2-12). The AI add-on is released on Monday 21 June with the AI2 features.

Phase 2 gate (target late June 2027): two tenants complete a full monthly payroll and a month of wholesale credit sales in Dip Ledger.

### Phase 3: 5 July to 12 September 2027 (general availability Monday 13 September)

| Week | Dates | Modules | Done when |
| --- | --- | --- | --- |
| 1 | 5–11 Jul | FLT-01 to FLT-07 | Owned and hired trucks with documents and rate cards are on record |
| 2 | 12–18 Jul | DSP-01 to DSP-03 (trips, dispatch board, loading) | A multi-compartment trip is planned and loaded |
| 3 | 19–25 Jul | DSP-04 to DSP-10 (driver app, proof of delivery, transit loss, trip costs, mart dry cargo) | A trip is delivered offline on a driver's phone and syncs with signature and transit loss |
| 4 | 26 Jul–1 Aug | FCD-01 to FCD-06 | A fleet card sale respects limits online and offline |
| 5 | 2–8 Aug | PRT-01 to PRT-06 | A customer orders, sees status and pays through the portal |
| 6 | 9–15 Aug | API-01 to API-05 | A partner reads sales and receives signed webhooks |
| 7 | 16–22 Aug | CRP-01 to CRP-04 | An owner builds and schedules a custom report |
| 8 | 23–29 Aug | EINV-01 to EINV-03; ATG-01 to ATG-03 | Test invoices are accepted by the provider's sandbox; gauge readings post as dips |
| 9 | 30 Aug–5 Sep | L10N-01 to L10N-03; SCL-01 to SCL-03 | App runs in all 5 languages; load test passes at 2,000 stations |
| 10 | 6–12 Sep | SCL-04, SCL-05; security review; GA readiness | DR drill meets RPO and RTO |
| 11 | 13–19 Sep | AI3-01 to AI3-06 (ask your business, briefing explanations) | Owner asks 20 evaluation questions and at least 18 answers are correct with sources |
| 12 | 20–26 Sep | AI3-07 to AI3-12 (forecasting, pricing suggestions); AI release readiness | Forecasts beat a 7-day moving average on pilot history; AI3 features released Mon 27 Sep to AI add-on holders on Growth and to Enterprise |

General availability stays Monday 13 September without AI3; weeks 11 and 12 build AI3, released on Monday 27 September through the existing AI add-on (Growth) and in Enterprise.

## Open questions and assumptions

The questions below need the product owner's answer; the assumptions are the defaults the build uses until an answer or pilot evidence changes them.

### Questions for the product owner

| # | Question | Needed by | Affects |
| --- | --- | --- | --- |
| Q1 | Which pilot business and station goes live first on 15 February, and who on site is trained? | Week 4 (4 Jan) | Build order week 9 |
| Q2 | What devices will the first station use, and does the mart need printed receipts? | Week 4 (4 Jan) | DEV-11, POS-07 |
| Q3 | Will the pilot run paper alongside Dip Ledger for the first week? | Week 9 | Go-live plan |
| Q4 | Do the pilots ring up every fuel sale, or record totals at shift end? **Answered 23 Dec 2026: both.** The owner (tenant admin) chooses the mode for each station; a new station rings up every sale. A change applies to the next shift opened, and is in the audit log. | Week 3 (28 Dec) | SHF-03, SHF-07, BR-SHF-11 |
| Q5 | What variance thresholds do pilot owners use today (default ₦1,000 and ₦10,000)? | Week 3 | BR-SHF-08 |
| Q6 | When does the pilot's trading day start (default 06:00)? | Week 2 | BR-NUM-04 |
| Q7 | Can a pilot share a tank calibration chart and a sample waybill? | Week 4 | WET-01, WET-03 |
| Q8 | Which banks do pilots use for salary payments (for bank payment file layouts)? | Phase 2 week 5 | PAY-10 |
| Q9 | Which accounting package do pilots' accountants actually use? | Phase 2 week 9 | ACC-03 |
| Q10 | Which NRS-approved e-invoicing provider should Dip Ledger integrate with? | Phase 3 week 8 | EINV-01 |

### Assumptions in this PRD

| ID | Assumption | Where used | Review at |
| --- | --- | --- | --- |
| A1 | Meter readings have 2 decimal places of a litre | BR-NUM-03 | Week 3 |
| A2 | Wet-stock tolerances: PMS 0.5%, AGO and DPK 0.3%, LPG 1.0% | BR-WET-03 | Phase 1 gate |
| A3 | No temperature correction until tank gauges supply temperature | BR-WET-05 | Phase 3 |
| A4 | Weighted average cost (not FIFO) for fuel and mart margin | BR-WET-06, BR-MRT-01 | Phase 1 gate, with accountant |
| A5 | Fuel products are VAT-exempt; mart items carry 7.5% VAT unless marked otherwise | BR-MRT-06, INVC-01 | Before week 5 |
| A6 | PAYE, pension and NHF rates as seeded in PAY-06, confirmed by a payroll adviser | PAY-06 | Phase 2 start |
| A7 | Bank payment files for 2 banks the pilots use | PAY-10 | Phase 2 week 5 |
| A8 | Driver GPS captured only at trip events, not tracked continuously | DSP-05 | Phase 3 start |
| A9 | Phase 2 and Phase 3 take about 10 weeks each | Build order | Each gate |
| A10 | Trial is 30 days on Growth features, read-only after 7 days' grace | BR-SUB-01, 02 | Week 8 |
| A11 | The Expo project stays on the product owner's personal Expo account and moves to a company organisation before the first store release (decided 19 Dec 2026) | DEV-12, station app builds | Before first store release |
