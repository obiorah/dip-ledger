# 0010: The phone keeps uploading while nobody is signed in, with its device credential

- Status: proposed (P1.3, DEV-06; CTO instruction of 23 December 2026). Not to be built until the CTO accepts it.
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
   `uploadQueue` as today and the same `POST /sync/upload`, sending the `x-device-credential` header and no
   session. It starts when the last person signs out or the session ends. While the app runs and something is queued, it
   retries every minute and right away when the connection returns. It stops as soon as someone signs in, and their session's sync takes over. There is
   only one uploader at a time. A change that reaches the server twice is still applied once (DEV-05).
2. **Uploads only.** With only the credential, the phone may call `POST /sync/upload` and nothing else:
   - no sync token, so no PowerSync connection and no download;
   - no `/sync/decisions`;
   - no other read.

   The server enforces this. The route gets a guard mode that accepts a live device's credential, and no other
   route accepts it. When the answer marks a change as already uploaded, its outcome is asked for at the next
   signed-in sync, as happens today after a lost answer.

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
6. **Bookkeeping as for any upload.** The upload moves `devices.last_synced_at` (DEV-S3). It moves the phone's own
   last-synced time (DEV-04), and so restarts the 72-hour offline sign-in window (DEV-07). It records the DEV-10
   status: app version, battery, and what is left. No screen changes: the next person sees the smaller pending
   count on the home screen indicator.
7. **Nothing else uses the credential this way.** It still cannot sign anyone in, read data, or approve anything.
   A stolen credential, for example from a rooted phone, could only upload records in the names of people who
   have used that device. The server checks those people's permissions as above. Revoking the device (DEV-02)
   ends this, the same as for its last upload today.

## Consequences

- The API:
  - `POST /sync/upload` accepts a live device's credential with no session;
  - `fromDevice` takes an uploader with no `userId`;
  - the cross-tenant and permission suites cover the new mode. Examples: a credential from another tenant; a
    record whose creator never used the device; any other route called with only a credential.
- The station runs a small upload loop while signed out, and stops it on sign-in or a wipe.
- No migration and no new secret.
- The PRD text does not change. This is how DEV-06's "syncs automatically" holds while nobody is signed in.
- Tests (when built), each named with its ID:
  - DEV-06 uploads while signed out;
  - DEV-03 refuses a creator who never used the device;
  - DEV-02 a revoked device still gets the held path;
  - DEV-12 an old build is refused;
  - DEV-06 no read works with only the credential.
