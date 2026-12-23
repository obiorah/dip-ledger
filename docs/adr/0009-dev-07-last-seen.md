# 0009: The device keeps "last seen" up to date, so setting the clock back cannot stretch 72 hours

- Status: accepted (P1.3, DEV-07; CTO, 23 December 2026, after the P1.3 demo)
- Date: 23 December 2026
- Builds on: [0006](0006-offline-pin-sign-in.md), decision 3

## Context

ADR 0006 limits offline sign-in to 72 hours after the device last reached the server, measured on the device's
own clock. To stop a clock set back from stretching that, the device keeps `seenAt`, the latest time its clock
has shown, and refuses an offline sign-in when the clock is more than five minutes behind it.

Until now `seenAt` moved only when a PIN was checked offline, and every call the server accepted set it back to
the device's time. So if nobody signed in for N hours and the clock was then set back by up to N hours, nothing
noticed, and the 72 hours stretched by up to N. A clock that ran ahead also had no clean way back.

## Decision

1. **`seenAt` moves only forward.** It moves on every PIN check, every call the server accepts, when the app
   comes to the foreground or goes to the background, and every 5 minutes while the app runs
   (`useLastSeen` in `apps/station/src/last-seen.ts`).
2. **Only an online sign-in resets it, to the server's time.** `POST /device/sign-in` and the invite sign-in
   now send `serverTime`, the moment the session was made. On an accepted sign-in the device sets both
   `reachedAt` and `seenAt` to the server's time, but never later than its own clock:
   - **A clock that was ahead and is put right** works offline again after one online sign-in.
   - **A clock that is slow** is not taken for one that was set back.
   - **An older server** sends no `serverTime`, so the device uses its own time.

   Other accepted calls still restart the 72 hours, but they do not move `seenAt` back.

3. **No `elapsedRealtime`.** Android's time since boot restarts with the phone, so it would not close the gap
   below, and it would add a native module.
4. **All changes to the contact go one at a time.** Each one uses the time when it was asked for, so a late
   5-minute tick cannot undo a sign-in's reset.

## The gap that remains

Nothing runs while the app is closed or the phone is off. If the clock is set back during that time, by no more
than how long it lasted, it is not noticed, and the 72 hours stretch by up to that much. For example: the app is
closed for 30 hours, then the clock is set back 20 hours. Offline sign-in then works for 92 hours after the last
contact instead of 72.

A clock set back further than the time the app was closed is still caught. So is any change made while the app
runs. The comment above `advanceSeen` in `apps/station/src/offline-sign-in.ts` says the same, and the test
`DEV-07 the gap (ADR 0009)` pins this behaviour down.

## Consequences

- If the clock is corrected backwards by more than five minutes while online, offline sign-in needs a
  connection until the next online sign-in. Every shift starts with one, so this is rare and safe.
- Tests:
  - the running-app case;
  - the gap case;
  - the clock-ahead case: blocked offline, not reset by a sync call, reset by a sign-in;
  - the server-time reset;
  - the slow-clock cap;
  - the hook (start, foreground, background, every 5 minutes, forward only);
  - the API sending `serverTime`.
