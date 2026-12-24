<!--
  Exported 14 Dec 2026 from the sprint plan Claude Doc (rev 26), word for word.
  Status note (14 Dec 2026): the VPS is not set up yet. Until it is, "staging" in this plan means
  the local docker compose stack, and Friday demos run locally. See CLAUDE.md "Environments".
-->

# Dip Ledger sprint plan (all phases)

Dec 13, 2026 · @Obiorah

Dip Ledger is built in one-week sprints: 9 for Phase 1 (go-live Monday 15 February 2027), 10 for Phase 2 (go-live Monday 24 May 2027) and 10 for Phase 3 (general availability Monday 13 September 2027) plus 2 AI add-on sprints (released Monday 27 September), with hypercare weeks after each release. Requirement IDs refer to the [Dip Ledger PRD](PRD.md).

## How sprints run

Each sprint runs Monday to Sunday, is planned on Monday and is reviewed at a Friday demo; work not done by Friday moves to the next sprint, and nothing new enters a sprint once it starts.

| When | What happens | Who |
| --- | --- | --- |
| Monday | Sprint planning: confirm goal and AC list, raise blocking questions, Claude (CTO) writes the build specs for Claude Code | Obiorah, Claude |
| Monday to Thursday | Claude Code builds on feature branches with tests; Claude reviews pull requests daily; merges deploy to staging | Claude Code, Claude |
| Friday | Demo on staging against the sprint's ACs; Obiorah accepts or rejects each AC | Obiorah, Claude |
| Saturday to Sunday | Fixes from the demo, carry-over list written, next sprint drafted | Claude Code, Claude |

### Definition of done (every sprint item)

1. Every AC in scope has an automated test named with its ID, and the test passes in CI.
2. CI is green: type check, lint, unit, integration, cross-tenant suite, RLS check.
3. Claude has reviewed and approved the pull request.
4. The work is deployed to staging and Obiorah has accepted it at the Friday demo.
5. Any PRD gap found is logged as an open question, not built on a guess.

### Rules

- **Carry-over:** unfinished ACs move to the top of the next sprint. Two sprints of carry-over on the same module triggers a scope decision by Obiorah.
- **No mid-sprint additions:** new ideas go to a backlog and are considered at the next Monday planning, or at the phase retrospective if they change the PRD.
- **Buffer sprint:** the last sprint before each go-live holds no new features: security review, restore drill, load test, training and fixes.
- **Hypercare:** the weeks after each go-live are one-week sprints for pilot fixes and small improvements, planned from pilot feedback.
- **Phase close:** each phase ends with a release, a 1-hour retrospective in the first Friday after go-live, and a re-plan of the next phase's sprints.
- **Slip rule (Phase 1):** if more than one sprint behind at the end of P1.5, sprint P1.8 (sign-up, billing, admin) moves into hypercare and pilot tenants are set up by hand.
- **Holidays:** demos on public holidays move to the previous working day. Islamic holiday dates are approximate until announced.

## All sprints at a glance

There are 31 build sprints and 10 hypercare weeks, three of which build the AI2 add-on. Each phase starts only after the previous phase's gate in the PRD is met.

| Sprint | Dates | Demo | Goal | PRD scope |
| --- | --- | --- | --- | --- |
| **Phase 1: sellable station control** |  |  |  |  |
| P1.1 | 14–20 Dec 2026 | Fri 18 Dec | Tenants are isolated and people can log in | PLT, ROLE |
| P1.2 | 21–27 Dec | Thu 24 Dec | Stations are set up and sync offline | DEV, SET, BR-NUM, BR-PRC |
| P1.3 | 28 Dec–3 Jan 2027 | Thu 31 Dec | A fuel shift closes with a correct variance | SHF, BR-SHF, NOT channels |
| P1.4 | 4–10 Jan | Fri 8 Jan | Tanks and deliveries reconcile daily | WET, BR-WET, NOT alerts |
| P1.5 | 11–17 Jan | Fri 15 Jan | The mart till sells and closes balanced | POS, BR-MRT-02 to 06 |
| P1.6 | 18–24 Jan | Fri 22 Jan | Mart stock matches the shelf; expenses reduce cash | INV, EXP1, BR-MRT-01 |
| P1.7 | 25–31 Jan | Fri 29 Jan | Owner sees every station on one screen | RPT, NOT-04 |
| P1.8 | 1–7 Feb | Fri 5 Feb | A business signs up and pays without help | ONB, BIL, ADM, BR-SUB (incl. plan editor and entitlements) |
| P1.9 | 8–14 Feb | Fri 12 Feb | Buffer: secure, tested, pilot trained | NFR, pilot setup |
| Release | Mon 15 Feb |  | Phase 1 go-live at first pilot station |  |
| P1.H1 to H4 | 15 Feb–14 Mar | Fridays | Hypercare; retro Fri 19 Feb; Phase 1 gate review Fri 12 Mar | Pilot fixes, slipped items |
| **Phase 2: money out and bulk money in** |  |  |  |  |
| P2.1 | 15–21 Mar | Fri 19 Mar | Approval chains replace fixed approvals | APR, ROL, BR-APR |
| P2.2 | 22–28 Mar | Thu 25 Mar | Expenses run against budgets | EXP2 |
| P2.3 | 29 Mar–4 Apr | Fri 2 Apr | Staff records, attendance and commission are right | PAY-01 to 04 |
| P2.4 | 5–11 Apr | Fri 9 Apr | Payroll calculations are right for every pay type | PAY-05 to 08 |
| P2.5 | 12–18 Apr | Fri 16 Apr | A mixed payroll is approved and paid | PAY-09 to 16 |
| P2.6 | 19–25 Apr | Fri 23 Apr | Credit accounts are controlled online and offline | CUS, BR-CRD, MWH-09 to 12 (trade sales at the till) |
| P2.7 | 26 Apr–2 May | Fri 30 Apr | Fuel and mart quotes become orders; tank orders reconcile | QPR, ORD-01 to 04, ORD-08, MWH-01 to 04 |
| P2.8 | 3–9 May | Fri 7 May | Depot-direct and mart orders, documents and invoices | ORD-05 to 07, ORD-09 to 14, INVC-01 to 04, MWH-05 to 08, MWH-13 |
| P2.9 | 10–16 May | Fri 14 May | Customers pay the business; books export cleanly | INVC-05 to 11, BR-COL, ACC (CMP moves to P2.H1) |
| P2.10 | 17–23 May | Fri 21 May | Buffer: secure, tested, accountants trained | NFR, training |
| Release | Mon 24 May |  | Phase 2 go-live |  |
| P2.H1 to H6 | 24 May–4 Jul | Fridays | Hypercare through the first full payroll month; CMP in P2.H1; AI2 add-on built in P2.H2 to H4 and released Mon 21 Jun; retro Fri 28 May; Phase 2 gate review Fri 2 Jul | Pilot fixes |
| **Phase 3: logistics and scale** |  |  |  |  |
| P3.1 | 5–11 Jul | Fri 9 Jul | Every truck, owned or hired, is on record | FLT |
| P3.2 | 12–18 Jul | Fri 16 Jul | Trips are planned and loaded | DSP-01 to 03 |
| P3.3 | 19–25 Jul | Fri 23 Jul | Drivers deliver with proof, offline | DSP-04 to 10 |
| P3.4 | 26 Jul–1 Aug | Fri 30 Jul | Fleet cards work at any station | FCD |
| P3.5 | 2–8 Aug | Fri 6 Aug | Customers serve themselves in the portal | PRT |
| P3.6 | 9–15 Aug | Fri 13 Aug | Partners integrate through the API | API |
| P3.7 | 16–22 Aug | Fri 20 Aug | Owners build their own reports | CRP |
| P3.8 | 23–29 Aug | Fri 27 Aug | E-invoicing and tank gauges plug in | EINV, ATG |
| P3.9 | 30 Aug–5 Sep | Fri 3 Sep | Five languages; platform ready for 2,000 stations | L10N, SCL-01 to 03 |
| P3.10 | 6–12 Sep | Fri 10 Sep | Buffer: DR drill, security review, GA readiness | SCL-04, 05, NFR |
| Release | Mon 13 Sep |  | General availability; retro Fri 17 Sep |  |
| P3.11 | 13–19 Sep | Fri 17 Sep | Owners ask questions of their data; briefings explain why | AI3-01 to 06 |
| P3.12 | 20–26 Sep | Fri 24 Sep | Forecasts, reorder and price suggestions; AI release readiness | AI3-07 to 12 |
| Release | Mon 27 Sep |  | AI3 add-on released |  |

## Phase 1 sprints: 14 December 2026 to 14 March 2027

Phase 1 builds the foundations first, then the forecourt, then the mart, then reporting and the SaaS shell, so the riskiest technical piece (offline sync) is proven in week 2.

### P1.1 Foundations · 14–20 Dec · demo Fri 18 Dec

- **Goal:** two businesses can exist on the platform and can never see each other's data; owners and staff can log in.
- **Stories:** PLT-S1 to PLT-S5.
- **Acceptance criteria:** PLT-01 to PLT-14; ROLE-01 to ROLE-07.
- **Also:** monorepo, CI pipeline, Dokploy staging, Postgres with RLS, Better Auth with organizations, GlitchTip and Uptime Kuma on staging.
- **Depends on:** VPS, GitHub repository and domain ready (Obiorah); none in the codebase.
- **Risks:** Better Auth staff-PIN flow needs a custom plugin; VPS or domain not ready on day 1 delays staging.
- **Demo:** two test tenants side by side; the cross-tenant test suite runs green; an attendant logs in by PIN.
- **Obiorah actions:** create GitHub repo and VPS account; start Paystack business verification and ZeptoMail domain verification (both take days).
- **AI readiness:** append-only ledgers, fixed reason-code lists and document photos linked to their records follow NFR-22 from this sprint, so the Phase 2 and 3 AI features need no data migration. No extra Phase 1 scope.
- **Entitlements:** the entitlement guard and seeded Starter, Growth and Enterprise plans (BIL-08, BIL-12) are built here, so every later feature is checked from day one. The admin screens to edit plans come in P1.8.

### P1.2 Offline sync and station setup · 21–27 Dec · demo Thu 24 Dec

- **Goal:** a station is set up on the web and on a phone, edited offline, and syncs without loss.
- **Stories:** DEV-S1 to DEV-S4; SET-S1 to SET-S4.
- **Acceptance criteria:** DEV-01 to DEV-12; SET-01 to SET-14; BR-NUM-01 to 04 and BR-PRC-01, 02 in packages/domain.
- **Depends on:** P1.1 tenancy and auth.
- **Risks:** PowerSync self-hosting and sync rules are the hardest technical piece; Christmas shortens review time (demo moved to Thursday).
- **Demo:** register a phone by QR; set up a station with tanks, pumps, nozzles and prices; turn on airplane mode, edit, reconnect and watch it sync.
- **Obiorah actions:** answer Q6 (trading-day start time).

### P1.3 Fuel shifts · 28 Dec–3 Jan · demo Thu 31 Dec

- **Goal:** a full fuel shift opens, sells and closes with a correct variance and approval.
- **Stories:** SHF-S1 to SHF-S6; NOT-S3.
- **Acceptance criteria:** SHF-01 to SHF-17; BR-SHF-01 to 13 with the 30-example test suite; NOT-01, NOT-02, NOT-05, NOT-07.
- **Depends on:** P1.2 sync, nozzles and prices.
- **Risks:** New Year week; mid-shift price changes (BR-SHF-05) are the trickiest rule.
- **Demo:** run a test shift on a phone with cash, card and transfer sales, a pump test and a price change; close it; approve a variance from a push notification.
- **Obiorah actions:** answer Q4 (every sale rung up or totals at close) and Q5 (variance thresholds) before 28 Dec.

**Redesign first (decided 23 Dec 2026):** after P1.3, the order follows finished tasks, not dates: web redesign part A (`docs/design/web-redesign`, README section 2, steps 1 and 2), then the station app redesign (`docs/design/station-redesign`), then P1.4 and every later sprint, whose dates move back by the time the two redesigns take. No tanks page or screen is started before the station app redesign is done.

### P1.4 Wet stock and deliveries · 4–10 Jan · demo Fri 8 Jan

- **Goal:** every tank reconciles daily and every delivery is checked against its waybill.
- **Stories:** WET-S1 to WET-S4; NOT-S1.
- **Acceptance criteria:** WET-01 to WET-13; BR-WET-01 to 07; NOT-03 alerts for shifts and tanks; NOT-06.
- **Depends on:** P1.3 shift sales feed meter sales; a real calibration chart and waybill (Q7).
- **Carried from P1.3 (ADR 0007, items 10 and deferred):** the tank stock and cash ledgers built here must reverse and post again when an owner or manager reopens a shift and corrects it (BR-SHF-12, SHF-17). Photo upload from the station app lands here too: SHF-13's terminal summary photo and SHF-01's optional meter photo.
- **Risks:** first run on real station devices may expose phone or network issues; calibration charts may arrive in odd formats.
- **Demo:** a day of dips plus a delivery reconcile against meter sales on a pilot station's real device.
- **Obiorah actions:** confirm Q1 (first pilot station and trainee) and Q2 (devices); arrange a pilot manager for testing from this week.

### P1.5 Mart point of sale · 11–17 Jan · demo Fri 15 Jan

- **Goal:** a mart till sells, takes split payments, prints receipts and closes balanced.
- **Stories:** POS-S1 to POS-S6.
- **Acceptance criteria:** POS-01 to POS-14; BR-MRT-02 to 06.
- **Depends on:** SET-07 to SET-09 catalogue and import (P1.2); Bluetooth printers on hand.
- **Risks:** cheap Bluetooth printers behave differently; barcode speed on 2 GB devices. This sprint's end is the slip-rule checkpoint.
- **Demo:** a test trading day on the till with scans, quick keys, a split payment, a return and a printed receipt; till closes balanced.
- **Obiorah actions:** buy two Bluetooth thermal printers if not already done; confirm VAT treatment (A5).
- **Data note:** mart sale lines store their price source and a nullable customer reference from this sprint, and prices are keyed by item and unit, so Phase 2 trade sales (MWH-09) need no data migration. No extra Phase 1 scope.

### P1.6 Mart inventory and simple expenses · 18–24 Jan · demo Fri 22 Jan

- **Goal:** mart stock on hand matches the shelf, and station expenses reduce cash correctly.
- **Stories:** INV-S1 to INV-S6; EXP1-S1, EXP1-S2.
- **Acceptance criteria:** INV-01 to INV-13; EXP1-01 to EXP1-06; BR-MRT-01.
- **Depends on:** P1.5 sales post to the stock ledger; P1.3 shift cash.
- **Risks:** counting while selling (BR-MRT-05) needs careful testing.
- **Demo:** receive a PO, sell, count and write off; stock matches a physical count; a generator-diesel expense from shift cash changes the variance.

### P1.7 Reports and owner dashboard · 25–31 Jan · demo Fri 29 Jan

- **Goal:** the owner sees all pilot stations on one screen and every report exports.
- **Stories:** RPT-S1 to RPT-S5; NOT-S2.
- **Acceptance criteria:** RPT-01 to RPT-14; NOT-04.
- **Depends on:** data from P1.3 to P1.6.
- **Risks:** report numbers disagreeing across screens (RPT-13 reconciliation test guards this); dashboard speed with seeded data.
- **Demo:** owner dashboard with 4 seeded pilot stations; DSR, wet-stock and NMDPRA reports exported to PDF and Excel; daily summary arrives by push and email.

### P1.8 Sign-up, billing and admin · 1–7 Feb · demo Fri 5 Feb

- **Goal:** a new business signs up, sets up and pays without help; the Dip Ledger team runs tenants from a console.
- **Stories:** ONB-S1 to ONB-S4; BIL-S1 to BIL-S4; ADM-S1 to ADM-S4.
- **Acceptance criteria:** ONB-01 to ONB-08; BIL-01 to BIL-10, BIL-12 to BIL-14; ADM-01 to ADM-12; BR-SUB-01 to 11 (plan editor with versions, entitlements, limits, add-ons, overrides and plan-change rules).
- **Depends on:** Paystack live keys; ZeptoMail domain verified.
- **Risks:** Paystack approval delays; the plan editor adds about 2 days of work. First sprint to move into hypercare under the slip rule, and within it the plan editor screens (ADM-05, ADM-10, ADM-11, BIL-13, BIL-14) go first, since pilots run on seeded plans.
- **Demo:** sign up from scratch, run the wizard, pay with a test card, hit a user limit; admin creates a new plan, removes a feature from an existing plan and sees subscribers scheduled for the change after notice; admin verifies a licence and grants support access.

### P1.9 Buffer: go-live readiness · 8–14 Feb · demo Fri 12 Feb

- **Goal:** the product is secure, recoverable and in the hands of trained pilot staff.
- **Scope:** NFR-04 to NFR-13 checks; security review; backup restore drill; load test with pilot-sized data; production deploy; pilot tenant set-up on site; staff training; parallel paper run starts.
- **Depends on:** all Phase 1 sprints accepted; Q3 (paper run) answered.
- **Risks:** on-site device or network issues; training time with staff on shift.
- **Demo (done when):** pilot staff run a real shift in Dip Ledger alongside paper records.

### Release and hypercare · 15 Feb–14 Mar

- **Mon 15 Feb:** first pilot station live.
- **P1.H1 to P1.H4 (four one-week sprints):** fix pilot issues within 24 hours for blockers; finish anything moved by the slip rule; roll out to the remaining pilot stations.
- **Retro:** Fri 19 Feb, 1 hour: what worked, what to change for Phase 2.
- **Phase 1 gate review:** Fri 12 Mar. Pilot stations have run 4 consecutive weeks without paper and at least 1 tenant pays. If not met, Phase 2 start moves week by week.

## Phase 2 sprints: 15 March to 4 July 2027

Phase 2 lays the approval engine first, because expenses, payroll, credit overrides and low-margin quotes all route through it, then builds payroll before wholesale so the first live payroll can run at the end of May.

### P2.1 Approval engine and custom roles · 15–21 Mar · demo Fri 19 Mar

- **Goal:** each business sets its own approval chains, and Phase 1 approvals behave exactly as before under default rules.
- **Stories:** APR-S1 to APR-S5; ROL-S1.
- **Acceptance criteria:** APR-01 to APR-10; ROL-01 to ROL-05; BR-APR-01 to 07.
- **Depends on:** Phase 1 variance and expense approvals (migrated to rules).
- **Risks:** migrating live pilot approvals without changing behaviour; rule precedence edge cases (20-case matrix).
- **Demo:** a 3-step chain with escalation and delegation; approve from a push notification offline, then sync.

### P2.2 Full expenses and budgets · 22–28 Mar · demo Thu 25 Mar

- **Goal:** every expense is requested, approved, paid and posted to the right station against a budget.
- **Stories:** EXP2-S1 to EXP2-S4.
- **Acceptance criteria:** EXP2-01 to EXP2-08.
- **Depends on:** P2.1 engine.
- **Risks:** Good Friday (26 Mar) shortens the sprint, so the demo moves to Thursday.
- **Demo:** a month of seeded expenses with recurring rent, head-office allocation and an over-budget request; budget vs actual report.

### P2.3 Payroll foundations · 29 Mar–4 Apr · planning Tue 30 Mar, demo Fri 2 Apr

- **Goal:** staff records, attendance from shifts and commission are correct.
- **Stories:** PAY-S1 to PAY-S3.
- **Acceptance criteria:** PAY-01 to PAY-04.
- **Depends on:** closed shifts and tills from Phase 1 (attendance and commission source).
- **Risks:** Easter Monday (29 Mar); account-name verification through Paystack needs the tenant's own Paystack or a fallback to manual entry.
- **Demo:** a test month's attendance and commission match a hand calculation for 10 staff.
- **Obiorah actions:** engage a Nigerian payroll adviser to check P2.4 test cases (A6).

### P2.4 Payroll calculations · 5–11 Apr · demo Fri 9 Apr

- **Goal:** gross-to-net is right for monthly, daily-wage and commission staff, including statutory deductions and true-up.
- **Stories:** PAY-S4, PAY-S8.
- **Acceptance criteria:** PAY-05 to PAY-08; 25-case payroll test suite.
- **Depends on:** P2.3; statutory tables confirmed by the adviser.
- **Risks:** tax rule interpretation; daily-run PAYE true-up.
- **Demo:** the 25 cases pass and the adviser signs them off.

### P2.5 Pay runs and self-service · 12–18 Apr · demo Fri 16 Apr

- **Goal:** a mixed payroll is prepared, reviewed, approved, paid and remitted, and staff see their payslips.
- **Stories:** PAY-S5 to PAY-S7.
- **Acceptance criteria:** PAY-09 to PAY-16.
- **Depends on:** P2.1 approvals; P2.4 calculations; bank file layouts (Q8).
- **Risks:** bank file formats differ by bank; Paystack Transfers needs the tenant's own Paystack connection.
- **Demo:** a monthly run plus a weekly daily-wage run go draft to paid in staging; payslips in the app and by email; remittance schedules exported.
- **Obiorah actions:** answer Q8 (pilot salary banks).

### P2.6 Customer accounts and credit · 19–25 Apr · demo Fri 23 Apr

- **Goal:** wholesale customers buy fuel and mart goods on prepaid or credit terms, nobody sells over limit without a logged override, and known trade customers get their price at the till.
- **Stories:** CUS-S1 to CUS-S5; MWH-S3.
- **Acceptance criteria:** CUS-01 to CUS-11; BR-CRD-01 to 07; MWH-09 to MWH-12 (trade sales at the till); BR-MWH-01, 03, 07.
- **Depends on:** P2.1 (credit override and limit change rules); Phase 1 POS lines already store price source and a nullable customer (see P1.5).
- **Risks:** offline credit allowance at stations; balance recomputation on sync; customer price lists must reach devices for offline trade sales.
- **Demo:** an account goes on hold when overdue and an owner overrides one order; an offline account sale over allowance needs a manager PIN; a mechanic's QR is scanned at the till, carton prices apply and the sale goes on account with an invoice created.

### P2.7 Quotes and station-tank orders · 26 Apr–2 May · demo Fri 30 Apr

- **Goal:** fuel and mart quotes become orders; fuel orders filled from a station tank still reconcile.
- **Stories:** QPR-S1 to QPR-S3; ORD-S1, ORD-S2, ORD-S4; MWH-S1.
- **Acceptance criteria:** QPR-01 to QPR-07; ORD-01 to ORD-04; ORD-08; BR-PRC-03; MWH-01 to MWH-04; BR-MWH-02, 05, 06.
- **Depends on:** P2.6 accounts and customer groups; Phase 1 wet stock and mart catalogue units.
- **Risks:** bulk loadings must not count as pump sales in any shift; mart price lists by unit and tier add test volume.
- **Demo:** quote, accept, load from a tank, and see the litres as bulk sales in that day's wet-stock reconciliation; a customer-collect order filled at the pump; a mart price list imported from Excel and a mixed fuel-and-mart quote showing line margins.

### P2.8 Depot-direct, order documents and invoices · 3–9 May · demo Fri 7 May

- **Goal:** depot-direct fuel orders show true margin; mart orders are reserved, picked and issued from stock; customers get confirmations, pro-formas and delivery notes; delivered orders are invoiced.
- **Stories:** ORD-S3; INVC-S1, INVC-S4; MWH-S2, MWH-S4, MWH-S5.
- **Acceptance criteria:** ORD-05 to ORD-07; ORD-09 to ORD-14; INVC-01 to INVC-04; MWH-05 to MWH-08; MWH-13; BR-MWH-04.
- **Depends on:** P2.7 order flow and mart price lists; Phase 1 stock ledger.
- **Risks:** the heaviest sprint of Phase 2. Partial loads, short picks and proof-of-delivery capture on low-end phones. If it slips, MWH-08 (returns) and MWH-13 (reports) move to P2.H1.
- **Demo:** a depot-direct order in two loads with signed delivery notes, transit loss and correct margin; a mart order for 50 cartons and 20 drums reserves stock, a retail sale into reserved stock needs a PIN, the order is picked short, backordered, delivered, invoiced with VAT and partly returned for a credit note.

### P2.9 Customer payments, accounting exports and compliance · 10–16 May · demo Fri 14 May

- **Goal:** customers pay the business directly by bank transfer, or by link and virtual account where the business has connected its own Paystack; books export cleanly.
- **Stories:** INVC-S2, INVC-S3; ACC-S1, ACC-S2.
- **Acceptance criteria:** INVC-05 to INVC-11; BR-COL-01 to 04; ACC-01 to ACC-05 (including mart wholesale revenue and cost mapping).
- **Moved out:** CMP-01 to CMP-06 (compliance registers) move to P2.H1 to make room for mart wholesale; they don't block go-live.
- **Depends on:** P2.8 invoices; a test tenant with its own Paystack test keys; trial accounts in Zoho Books, QuickBooks and Sage (Q9).
- **Risks:** if P2.8 spills over, its carry-over takes priority here and ACC-03 import verification for one package can move to P2.H1.
- **Demo:** a bank transfer with proof is matched from a statement import; a tenant with its own Paystack receives a virtual-account transfer that posts automatically; a month's journal, including mart trade sales, imports into all three accounting trials.
- **Obiorah actions:** answer Q9 (accounting package).

### P2.10 Buffer: go-live readiness · 17–23 May · planning Tue 18 May, demo Fri 21 May

- **Goal:** Phase 2 is secure and pilot accountants and HR can run it unaided.
- **Scope:** security review (encrypted staff fields, tenant Paystack keys); restore drill; production deploy; training for accountant, HR and sales officer.
- **Risks:** Eid al-Adha (around 16 to 17 May, date to be confirmed).
- **Demo (done when):** the pilot accountant runs a test payroll and a credit sale without help.

### Release and hypercare · 24 May–4 Jul

- **Mon 24 May:** Phase 2 live for pilots. The date is unchanged by the AI work.
- **P2.H1:** compliance registers (CMP-01 to CMP-06) and any mart wholesale carry-over from P2.8.
- **P2.H2 to P2.H4:** build the AI2 add-on (below) alongside pilot support. Pilot blockers always come first; if they take more than 2 days in a week, AI2 work slides by a week and its release moves with it.
- **P2.H5 and P2.H6:** support the end-of-June payroll and the first month of fuel and mart wholesale credit; AI2 fixes.
- **Retro:** Fri 28 May.
- **Phase 2 gate review:** Fri 2 Jul. Two tenants have run a full monthly payroll and a month of wholesale credit sales in Dip Ledger.

### P2.H2 AI foundation and document reading · 31 May–6 Jun · demo Fri 4 Jun

- **Goal:** AI runs safely through one server gateway, with metering and caps, and documents photographed at the station fill forms.
- **Stories:** AI2-S1, AI2-S2, AI2-S6.
- **Acceptance criteria:** AI2-01 to AI2-06; BR-AI-01 to 08; NFR-23, NFR-24; BIL-11.
- **Depends on:** document photos captured since Phase 1 (NFR-22) for the evaluation set; Anthropic API account and key; AI add-on price confirmed.
- **Risks:** extraction accuracy on crumpled or handwritten waybills; evaluation set must be collected during P2.10 and P2.H1.
- **Demo:** a supplier invoice and a waybill photographed on a phone pre-fill their forms; usage shows on the AI settings page; hitting the cap pauses AI and nothing else.
- **Obiorah actions:** create the Anthropic API account; collect 200 sample documents from pilots (at least 40 per type).

### P2.H3 Bank-match suggestions · 7–13 Jun · demo Fri 11 Jun

- **Goal:** the accountant gets suggested matches for unmatched bank statement lines.
- **Stories:** AI2-S3.
- **Acceptance criteria:** AI2-07; AI2-12.
- **Depends on:** INVC-10 statement import; a month of pilot bank statements for evaluation.
- **Risks:** narration text varies by bank; Democracy Day (Sat 12 Jun) doesn't affect the demo.
- **Demo:** a real month's statement shows at least 85% of top suggestions correct.

### P2.H4 Anomaly alerts and approvals assistant · 14–20 Jun · demo Fri 18 Jun

- **Goal:** owners get a nightly digest of suspicious patterns with evidence, and approvers see a summary and warning signs on each request.
- **Stories:** AI2-S4, AI2-S5.
- **Acceptance criteria:** AI2-08 to AI2-11.
- **Depends on:** about 4 months of pilot history since 15 February; APR requests.
- **Risks:** too many false alarms; thresholds start conservative and are tuned from feedback.
- **Demo:** the nightly digest on pilot data flags seeded test patterns (repeated small shortages, split expenses) with evidence links; an approval request shows its summary and a duplicate warning.
- **Release:** AI2 add-on on Mon 21 Jun.

## Phase 3 sprints: 5 July to 26 September 2027

Phase 3 builds logistics first (fleet, then trips, then fleet cards), then opens Dip Ledger to customers and partners, and finishes with scale and recovery work before general availability.

### P3.1 Truck fleet · 5–11 Jul · demo Fri 9 Jul

- **Goal:** every truck that moves product, owned or hired, is on record with documents, compartments and costs.
- **Stories:** FLT-S1 to FLT-S3.
- **Acceptance criteria:** FLT-01 to FLT-07.
- **Depends on:** PAY-01 staff records (drivers); EXP2 (maintenance as expenses).
- **Risks:** haulier rate structures vary (per trip, per litre, per km).
- **Demo:** an owned truck with an expiring document blocks dispatch; a haulier with a rate card; truck cost report.

### P3.2 Trips and loading · 12–18 Jul · demo Fri 16 Jul

- **Goal:** delivery trips are planned on a board and loaded by compartment.
- **Stories:** DSP-S1.
- **Acceptance criteria:** DSP-01 to DSP-03.
- **Depends on:** P3.1 trucks; ORD orders and ORD-13 loading permission.
- **Risks:** multi-order, multi-compartment allocation rules.
- **Demo:** two orders allocated to one truck's compartments, loaded from a depot ticket and from a station tank (wet stock updates).

### P3.3 Driver app and proof of delivery · 19–25 Jul · demo Fri 23 Jul

- **Goal:** drivers deliver with signatures and photos offline, and transit loss is measured on every trip.
- **Stories:** DSP-S2 to DSP-S4.
- **Acceptance criteria:** DSP-04 to DSP-10 (DSP-10: mart goods carried as dry cargo on trips).
- **Depends on:** P3.2; ORD-14 delivery note (extended, not replaced, for loads off-trip).
- **Risks:** drivers' own phones vary widely; GPS only at trip events (A8).
- **Demo:** a trip delivered offline on a driver's phone syncs with signature, photos and transit loss; freight cost flows into order margin.
- **Obiorah actions:** confirm the GPS assumption (A8) before the sprint.

### P3.4 Fleet cards and vouchers · 26 Jul–1 Aug · demo Fri 30 Jul

- **Goal:** a customer's drivers fill up at any station with a QR card, within limits.
- **Stories:** FCD-S1, FCD-S2.
- **Acceptance criteria:** FCD-01 to FCD-06.
- **Depends on:** CUS accounts and BR-CRD offline allowance; SHF payment methods.
- **Risks:** limit breaches across several offline stations.
- **Demo:** a card sale within limits; a blocked card rejected; two offline stations exceed a limit and the breach is flagged on sync.

### P3.5 Customer portal · 2–8 Aug · demo Fri 6 Aug

- **Goal:** wholesale customers order, track, see statements and pay without phoning the business.
- **Stories:** PRT-S1 to PRT-S3.
- **Acceptance criteria:** PRT-01 to PRT-06 (PRT-06: mart items in portal orders).
- **Depends on:** ORD, INVC (bank details and optional own Paystack), FCD.
- **Risks:** portal users must never see another customer's data (extend the cross-tenant suite to cross-customer).
- **Demo:** a portal buyer places an order, sees its status and uploads transfer proof; a portal admin blocks a fleet card.

### P3.6 Open API and webhooks · 9–15 Aug · demo Fri 13 Aug

- **Goal:** partners integrate through a documented, versioned API.
- **Stories:** none in the PRD (enterprise platform capability).
- **Acceptance criteria:** API-01 to API-05.
- **Depends on:** stable domain services from Phases 1 and 2.
- **Risks:** exposing data beyond a key's scope; webhook retry storms.
- **Demo:** a test partner reads sales with a scoped key, creates an order, and receives signed webhooks with retries visible in the log.

### P3.7 Custom and scheduled reports · 16–22 Aug · demo Fri 20 Aug

- **Goal:** owners build, save, share and schedule their own reports.
- **Acceptance criteria:** CRP-01 to CRP-04.
- **Depends on:** reporting datasets; read replica helps performance (pulled forward from SCL-01 if needed).
- **Risks:** slow queries over a year of data.
- **Demo:** an owner builds a 12-month margin report for 20 stations, saves it for accountants and schedules it weekly.

### P3.8 E-invoicing and tank gauges · 23–29 Aug · demo Fri 27 Aug

- **Goal:** invoices go through an NRS-approved provider when required, and tank gauges post dips automatically.
- **Acceptance criteria:** EINV-01 to EINV-03; ATG-01 to ATG-03.
- **Depends on:** INVC-07 invoice structure; choice of provider (Q10); a gauge sample feed.
- **Risks:** provider sandbox access and approval timelines.
- **Demo:** test invoices accepted in the provider sandbox with QR printed; gauge readings post as dips and alert on difference from manual dips.
- **Obiorah actions:** choose the e-invoicing provider (Q10) by the start of P3.6.

### P3.9 Languages and scale · 30 Aug–5 Sep · demo Fri 3 Sep

- **Goal:** the station app runs in five languages and the platform carries 2,000 stations.
- **Acceptance criteria:** L10N-01 to L10N-03; SCL-01 to SCL-03.
- **Depends on:** translations (Pidgin, Yoruba, Igbo, Hausa) reviewed by native speakers; a second server for Postgres.
- **Risks:** translation quality; database move needs a short maintenance window.
- **Demo:** the app switched through all 5 languages; load test passes at 2,000 stations with p95 under 500 ms.
- **Obiorah actions:** arrange translation reviewers; approve the second server cost.

### P3.10 Buffer: general availability readiness · 6–12 Sep · demo Fri 10 Sep

- **Goal:** the platform is recoverable, secure and ready for any business to sign up.
- **Acceptance criteria:** SCL-04, SCL-05; NFR security review.
- **Demo (done when):** disaster-recovery drill restores to a new server within RPO 5 minutes and RTO 4 hours.

### Release · 13 Sep

- **Mon 13 Sep:** general availability.
- **Retro:** Fri 17 Sep, covering the whole build and the plan for post-GA sprints.

### P3.11 Ask your business and briefing explanations · 13–19 Sep · demo Fri 17 Sep

- **Goal:** owners ask questions of their own data and get answers with charts, and the daily summary explains why numbers moved.
- **Stories:** AI3-S1, AI3-S2.
- **Acceptance criteria:** AI3-01 to AI3-06.
- **Depends on:** CRP-01 curated datasets (P3.7); AI2 gateway; 50 evaluation questions with known answers from pilot owners.
- **Risks:** wrong answers to ambiguous questions; the assistant must say what data it used and when it can't answer.
- **Demo:** an owner asks 20 evaluation questions and at least 18 answers are correct, with sources shown; the next morning's summary carries "why it moved" notes.

### P3.12 Forecasting and pricing suggestions · 20–26 Sep · demo Fri 24 Sep

- **Goal:** managers see when tanks will run low and what to order, and sales officers and owners get price suggestions they can accept or ignore.
- **Stories:** AI3-S3 to AI3-S5.
- **Acceptance criteria:** AI3-07 to AI3-12.
- **Depends on:** 7+ months of pilot history; QPR and MWH price lists.
- **Risks:** forecasts must beat the simple 7-day average before release; holiday calendar must be maintained.
- **Demo:** tank run-out dates and order quantities for a pilot station; a quote with suggested prices and reasons; forecast error shown for the last 30 days.
- **Release:** AI3 add-on on Mon 27 Sep. General availability on 13 September does not wait for it.
