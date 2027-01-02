# 0006: Staff sign in with their PIN while the device is offline

- Status: accepted (P1.2, DEV-07; CTO decisions of 19 December 2026 on the 72-hour limit, the hash rounds and the
  list of deactivated staff)
- Date: 19 December 2026
- Updated by: [0009](0009-dev-07-last-seen.md) (how the device keeps "last seen")

## Context

DEV-07 wants 72 hours offline with no loss of function except new device registration, new staff invites and
credit checks. Until now every PIN was checked by the server. A shared device locks after 5 idle minutes
(PLT-07), so a station that lost its connection could not be used a few minutes later, and nobody could take
over a shift. PLT-05 says five wrong PINs lock a person on a device, PLT-06 that a reset PIN must be changed, and
PLT-10 that deactivation takes effect "on devices at next sync". None says how a PIN is checked offline.

## Decision

1. **The server decides whenever it can be reached.** The device checks a PIN itself only when the call got no
   answer (offline, or 20 seconds passed) or a gateway answered 502 to 504. A refusal from the API is never
   overridden.
2. **A person's first sign-in on a device needs a connection.** At each accepted online
   sign-in the app keeps a PBKDF2-SHA256 hash of the PIN (random salt, 1,000 rounds) with the person's name and
   id, in Android's keystore-backed secure storage next to the device credential. The PIN is never stored, and
   hashes are never sent from the server to devices.
3. **Offline sign-in and unlocking work for up to 72 hours after the device last reached the server.** After that
   they need a connection. The app writes the time of every call the API accepted (sign-in, sync token, upload) to
   secure storage, so the limit holds across restarts and counts for the device, not the person. Refused calls do
   not count. The time is the device's own clock at both ends, so a wrong clock still measures 72 hours; a clock set
   back by more than five minutes since it was last seen needs a connection too. Someone already signed in can go on
   working until the screen locks, and nothing recorded is lost: it uploads when the connection returns.
4. **Five wrong PINs lock the person offline too.** Each try is counted in secure storage before the PIN is
   checked, so closing the app gives no extra tries. The next sign-in request carries the count as
   `failedOffline`, and the server adds it to `pin_lockouts`, so the manager's unlock works as before. Someone
   locked offline needs a connection and a manager's unlock.
5. **An offline sign-in has no server session.** Records are saved as always. The app holds the PIN in memory
   only and repeats the sign-in every 15 seconds, or at once on "Sync now"; sync starts when the server accepts it. If it is refused (PIN reset,
   deactivated, locked, no role) the person is signed out with the reason and can no longer sign in offline. What
   they recorded stays queued and uploads with the next person, in their name (ADR 0004).
6. **A 401 to a sync call reaches the app.** A session the server ended early signs the person out and forgets
   their offline PIN (PLT-10). A session that ran out (12 hours) only locks the screen. `DEVICE_REVOKED` wipes the
   device at once, kept PINs included (DEV-02).
7. **`@noble/hashes`** (MIT, plain JavaScript, already in the lockfile through Better Auth) does the hashing, so
   no native module is added.
8. **Each station's devices download the list of deactivated staff (PLT-10), and refuse an offline sign-in or unlock
   by anyone on it**, as well as keeping the 72-hour limit. The list is the whole business's and holds ids only
   (`deactivated_staff` in `sync-config.yaml`). The server still decides when it can be reached, so a reactivated
   person signs in with a connection.
9. **Switching user is two taps and the PIN (PLT-07, 2 Jan 2027).** The sign-in screen lists by name whoever has a
   kept record here and is not deactivated. Tapping a name asks only for the PIN. The record also holds how many digits the
   PIN has, so the last digit signs in without a button; after one wrong PIN the button is needed. The five tries and the
   lock are as before. Whoever holds the phone sees the names of the people who use it, and no more.

## Consequences

- **1,000 hash rounds are accepted (CTO, 19 December 2026), because Android secure storage and the five-try lockout
  are the main protection.** A PIN has at most a million values, so no number of rounds would protect a hash someone
  could read; secure storage keeps it from being read, and the lockout stops guessing on the screen. The salted hash
  is a second layer. 1,000 rounds take about half a second on the test phone (development build); 10,000 took 4.7
  seconds, too long for a screen that locks every few minutes.
- A deactivated person can still sign in on a device that has not synced since, for at most 72 hours after it last
  reached the server. What they record is held for a manager at upload (ADR 0004).
- The list covers deactivation only. A PIN that was reset, or a role that was removed, is found out when that person
  signs in online; until then the old PIN works offline, and the 72 hours start again whenever others sync the device.
- A station with no connection for more than 72 hours cannot unlock its devices until one reaches the server.
- Offline sign-ins are not in the audit log; the confirmed sign-in is, once the connection returns. Every record
  still names its creator and the time it was made.
