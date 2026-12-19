# 0006: Staff sign in with their PIN while the device is offline

- Status: proposed (P1.2, DEV-07), for the CTO's review
- Date: 19 December 2026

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
2. **Only people who have signed in on that device online can sign in on it offline.** At each accepted online
   sign-in the app keeps a PBKDF2-SHA256 hash of the PIN (random salt, 1,000 rounds) with the person's name and
   id, in Android's keystore-backed secure storage next to the device credential. The PIN is never stored, and
   hashes are never sent from the server to devices.
3. **Five wrong PINs lock the person offline too.** Each try is counted in secure storage before the PIN is
   checked, so closing the app gives no extra tries. The next sign-in request carries the count as
   `failedOffline`, and the server adds it to `pin_lockouts`, so the manager's unlock works as before. Someone
   locked offline needs a connection and a manager's unlock.
4. **An offline sign-in has no server session.** Records are saved as always. The app holds the PIN in memory
   only and repeats the sign-in every 15 seconds; sync starts when the server accepts it. If it is refused (PIN reset,
   deactivated, locked, no role) the person is signed out with the reason and can no longer sign in offline. What
   they recorded stays queued and uploads with the next person, in their name (ADR 0004).
5. **A 401 to a sync call reaches the app.** A session the server ended early signs the person out and forgets
   their offline PIN (PLT-10). A session that ran out (12 hours) only locks the screen. `DEVICE_REVOKED` wipes the
   device at once, kept PINs included (DEV-02).
6. **`@noble/hashes`** (MIT, plain JavaScript, already in the lockfile through Better Auth) does the hashing, so
   no native module is added.

## Consequences

- A PIN has at most a million values, so the hash alone would not resist someone who could read it. The keystore
  is the protection; the hash and salt are a second layer. 1,000 rounds take about half a second on the test phone
  (development build); 10,000 took 4.7 seconds, too long for a screen that locks every few minutes.
- A deactivated person, or an old PIN, works on a device until that device next reaches the server. PLT-10 accepts
  this. There is no limit on how long that can be; a limit needs a product decision.
- Someone who has never signed in on a device needs a connection the first time.
- Offline sign-ins are not in the audit log; the confirmed sign-in is, once the connection returns. Every record
  still names its creator and the time it was made.
