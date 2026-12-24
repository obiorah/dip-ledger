# 0010: The phone keeps uploading while nobody is signed in, with its device credential

- Status: accepted (P1.3, DEV-06). The CTO approved it on 24 December 2026 with four changes, made below:
  lost answers (decision 2), the 72 hours (decision 6), a change with no recorded creator (decision 8) and the
  limit of running only while Android keeps the app running (decision 9).
- Date: 24 December 2026
- Builds on: [0003](0003-powersync-replication-and-sync-tokens.md), [0004](0004-queued-record-identity-and-entitlement-hand-overs.md), [0006](0006-offline-pin-sign-in.md)

## Context

DEV-06 says the app syncs by itself whenever a connection is available. Today sync runs only while someone is
signed in (ARCHITECTURE.md, DEV-06). Signing out stops it. Anything still queued waits on the phone until the
next person signs in, and then it uploads under their session.

Take an attendant who closes a shift offline and signs out. Their closing reaches nobody while the phone sits
signed out on the forecourt, even after the connection comes back. Managers cannot see it or approve its
variance.

The phone already has what it needs. Its **device credential** (`tenant.device.secret`, kept in the keystore
since registration) already authenticates `POST /sync/upload` for a removed device. `wipe()` in
`apps/station/src/sync/powersync.ts` uses it for one last upload (DEV-02). No new credential or secret is needed.

## Decision

1. **While nobody is signed in, the phone uploads its queue with the device credential.** It uses the same
   `uploadQueue` (now in `apps/station/src/sync/uploads.ts`) and the same `POST /sync/upload`, sending the `x-device-credential` header and no
   session. It starts when the last person signs out or the session ends. While the app runs, it
   tries at once and then every minute, so at most a minute after the connection returns (the app has no
   connectivity signal to react to). It stops as soon as someone signs in, and their session's sync takes over. There is
   only one uploader at a time: a signed-in upload waits for a signed-out one under way, and the next batch is
   read only after the last one was marked done. A change that reaches the server twice is still applied once (DEV-05).
2. **Uploads only.** With only the credential, the phone may call `POST /sync/upload` and nothing else:
   - no sync token, so no PowerSync connection and no download;
   - no `/sync/decisions`;
   - no other read.

   The server enforces this. The route is marked `@AllowsDeviceCredential()` (formerly `@AllowsRevokedDevice()`),
   which accepts a revoked or a live device's credential, and no other route accepts it.

   **Lost answers.** If the answer to a signed-out upload is lost, the retry finds the changes already on the
   server. A signed-in upload hears `duplicate` and asks `/sync/decisions` for the first outcome. A signed-out
   upload cannot ask, so the server puts the first outcome of this device's own change (applied, rejected or
   held, with its code and reason) in the upload answer instead of `duplicate`. That answers a write; it is not
   a new read, and it covers only changes this device sent. A refused or held change therefore still reaches
   “needs attention” on the phone (DEV-09) and never vanishes.

3. **Each record is still checked against the person who made it (DEV-03).** The upload has no signed-in uploader,
   so there is no "self" shortcut. Every record's `createdBy` must be:
   - a member of the tenant;
   - someone who has signed in on this device (their sign-in or invitation is in the audit log);
   - someone who held the permission for that table at this device's station when the record was made.

   As today, a record refused then is refused. A record allowed then whose maker has since been deactivated or
   lost the role is held for a manager. Audit entries name the creator, in the same transaction. Entitlements
   (BR-SUB-09) and the DEV-04 server-corrected `createdAt` apply as for any upload.

4. **A revoked device keeps today's DEV-02 behaviour.** A credential whose device is revoked still goes to
   `fromRevokedDevice`: records made before removal are held and flagged "from revoked device", later ones are
   refused, and the phone wipes itself. Nothing in this ADR changes that path.
5. **The DEV-12 version check still applies.** A build older than the minimum, or one that sends no
   `x-app-version`, gets 426 `APP_UPDATE_REQUIRED` before anything is journaled. The queue stays on the phone.
   Only the revoked-device upload is exempt, as today.
6. **Bookkeeping as for any upload.** The upload moves `devices.last_synced_at` (DEV-S3). It moves the
   last-synced times shown to people: the phone keeps the time of its last accepted signed-out upload, and shows
   the later of that and the last download. It does **not** restart the 72-hour offline sign-in window (DEV-07):
   the phone receives no new staff list with it, so someone deactivated meanwhile could otherwise keep signing
   in offline. Only contact made by a signed-in session restarts the window. It records the DEV-10
   status: app version, battery, and what is left. No screen changes: the next person sees the smaller pending
   count on the home screen indicator.
7. **Nothing else uses the credential this way.** It still cannot sign anyone in, read data, or approve anything.
   A stolen credential, for example from a rooted phone, could only upload records in the names of people who
   have used that device. The server checks those people's permissions as above. Revoking the device (DEV-02)
   ends this, the same as for its last upload today.
8. **A change with no recorded creator waits for the next sign-in.** A change whose metadata names no staff
   member cannot be checked against its maker, and the contract refuses the whole batch for it. While signed
   out, the phone uploads only the changes before the first such change, and leaves it and everything after it
   (order is kept) for the next signed-in sync, which sends it as that person's. The DEV-02 last upload of a
   removed device stops at the same place, and the rest is cleared with the wipe.
9. **Only while Android keeps the app running.** The loop runs in the app. If the app is closed or suspended,
   uploads resume when it is opened again. There is no background service.

## Consequences

- The API:
  - `POST /sync/upload` accepts a live device's credential with no session;
  - `fromDevice` takes an uploader with no `userId`;
  - the cross-tenant and permission suites cover the new mode. Examples: a credential from another tenant; a
    record whose creator never used the device; any other route called with only a credential.
- The station runs a small upload loop while signed out (`createUploads` in `apps/station/src/sync/uploads.ts`),
  and stops it on sign-in or a wipe. A local-only table, `signed_out_upload`, keeps the time of the last one.
- No migration and no new secret.
- The PRD gains one line under DEV-07: an upload made while nobody is signed in does not restart the 72 hours.
- Tests, each named with its ID:
  - API (`apps/api/test/sync/sync.test.ts`): DEV-06 a live device uploads with only its credential; DEV-06 the
    credential opens only the upload; DEV-06 DEV-03 refuses a creator who never signed in on the device;
    DEV-06 DEV-09 a lost answer is given again, for a refused and for a held change; DEV-05 a signed-in device
    still hears `duplicate`. The DEV-02 test that expected a live credential alone to get 401 now expects
    it only for a wrong secret.
  - API (`notifications.test.ts`): DEV-06 NOT-01 the variance alert reaches the manager after a signed-out
    upload. The cross-tenant suite covers another tenant's credential and another tenant's creator.
  - Station (`uploads.test.ts`, `offline.test.tsx`, `offline-sign-in.test.ts`): uploads with the credential
    and retries each minute; stops before a change with no creator; lost answers for refused and held changes;
    signing in during a signed-out upload (one uploader, nothing lost or sent twice); DEV-02 removal; DEV-12;
    the sign-in screen starts and stops the loop; DEV-07 the 72 hours are not restarted.
