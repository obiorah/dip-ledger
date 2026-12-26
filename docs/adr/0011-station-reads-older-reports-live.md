# 0011: The station app reads older days of Shift reports from the server, live

- Status: accepted (26 December 2026, by the CTO in the prompt for the review fixes, station details and
  shift sales). Proposed in P1.3 station redesign, PR 6 (SHF-13, SHF-15).
- Date: 26 December 2026
- Builds on: [0003](0003-powersync-replication-and-sync-tokens.md), [0007](0007-p1.3-prd-gap-decisions.md), [0009](0009-dev-07-last-seen.md)

## Context

Shift reports on the phone showed only the days PowerSync keeps on it: today and yesterday, the window
`leaveDevices` and the sync rules allow. The redesign adds **Pick a day**, so a manager can read any earlier
trading day on the phone, as the web does. Syncing every past day to every phone would grow the local
database without end and send figures to phones that need them only now and then.

## Decision

1. **Today and yesterday still come from the phone**, offline too. The sync rules and `leaveDevices` do not
   change.
2. **An older day is read live** from `GET /shifts/reports?stationId&tradingDay`, the same endpoint and the same
   `ShiftReportsService.day()` the web uses. So the figures, the card difference included, are the web's to the
   kobo, and no formula is repeated on the phone.
3. **The person's own sign-in is used**, as a bearer token, never the device credential. The server checks
   `reports.station.view`, the `forecourt.shifts` entitlement, and the station of the person's role
   (`effectiveGrant`), inside `withTenant`. A person of another station, or without the permission, gets a
   refusal; this is tested on the server (`close.test.ts`, "SHF-15 the station app reads an older day…").
   Without the permission the Reports item is not shown at all, but the server check is the control.
4. **The answer is parsed with its schema** (`shiftDay` in `packages/contracts`; the types now come from the
   schemas). An answer that does not match is refused with "something went wrong", never shown in part.
   The call has the usual 20-second limit (DEV-07).
5. **Nothing is written to the phone's database.** The last five days read are kept in memory and forgotten
   when the app locks or another person signs in.
6. **An older day is for reading**: shifts, meters, money, approvals, card terminals and Share as PDF.
   Entering a terminal total stays on today and yesterday, where it syncs as before.
7. **Offline**, an older day says it needs the internet. If the phone still holds that day (synced earlier and
   not yet removed), the phone's copy is shown for reading, with a note saying so. Signed in offline (no
   server session yet, ADR 0009), an older day counts as offline.

## Consequences

- One more read endpoint is used by the phone. The `attendantRole` field is added to the report, so the
  phone can show the worker's role as it does for its own days.
- An older day needs a connection. The PRD does not say how far back a phone may read
  (`TODO(PRD-GAP)` in `DayPicker.tsx`). Until it does, any past day may be read, one at a time, with internet.
- A closed shift's single sales (SHF-15, added 26 December 2026) follow the same rule: an open or waiting
  shift's sales are on the phone and work offline; a closed shift's sales are read live from
  `GET /shifts/:shiftId/sales` with the person's own sign-in, which checks `reports.station.view`, the
  `forecourt.shifts` entitlement and the station as `OverviewService.shift()` does. The sync rules do not
  widen. Offline, a closed shift's sales say they need the internet. The list is for reading: no void on a
  shift that is not open.
