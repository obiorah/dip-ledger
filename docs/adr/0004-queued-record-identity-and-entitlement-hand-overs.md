# 0004: Who a queued record belongs to, and what a device has been shown of the plan

- Status: proposed (P1.2, DEV-03), recording the CTO's decisions of 18 December 2026
- Date: 18 December 2026

## Context

A station device is shared. An attendant can record a change offline, sign out, and the manager who signs in
next is the one whose session uploads it. PR #6 left two open questions, which the CTO answered:

1. Who is the audit actor of a queued record? **The creator.** Also record the uploader and the device.
2. A record for a feature the plan no longer includes (BR-SUB-09, BIL-08). **If it was made before the device's
   last entitlements sync showed the removal, apply it and flag it `FEATURE_NOT_IN_PLAN`. Otherwise reject it.**

The second needs the server to know when a device was shown a removal. Nothing recorded that.

## Decision

1. **The creator travels with the change.** The station app stores `{opId, createdAt, createdBy}` in each
   change's PowerSync `_metadata`, and `POST /sync/upload` takes `createdBy` on every entry
   (`packages/contracts`).
2. **The creator is the actor.** Handlers write audit entries with `auditActorFor(context)`: `user_id` is the
   creator, `device_id` the device, and the new column `audit_log.uploaded_by` the uploader.
   `sync_uploads.created_by` journals the creator next to `user_id` (the uploader).
3. **The creator's rights are checked, not the uploader's.** A creator is accepted only if they have signed in on
   this device before (an `audit_log` row with their `user_id` and this `device_id`), so a device cannot name
   anyone in the tenant. A person deactivated since has no roles, so their queued records are refused and kept in
   "needs attention". Which roles count is a PRD gap: roles now, or roles when the record was made. Meanwhile:
   roles now (`TODO(PRD-GAP)` in `sync-upload.service.ts`).
4. **The hand-over log.** `POST /sync/token` returns the tenant's feature switches, and writes a row to
   `device_entitlement_syncs` (tenant-scoped, RLS, append-only) whenever they differ from that device's last
   row. "Shown the removal" means the first hand-over after which the feature was not on. A record made at or
   after that time is rejected `FEATURE_NOT_IN_PLAN`; one made before it is applied and flagged.
5. **Platform AI cap.** Migration 0009 seeds `platform_ai_cap_versions` with 1,000,000 kobo per station per
   month from 18 December 2026 (ADM-12).

## Consequences

- `createdAt` is the device's clock. Until DEV-04 corrects for clock offset, a device whose clock runs slow
  could get a record applied and flagged that should have been rejected. The record is still flagged and
  audited, so nothing is hidden.
- A device that never asks for a token after the removal is never "shown" it, so all its records are applied and
  flagged. That matches "before the device's last entitlements sync showed the removal".
- Migration 0008 is reversible; 0009 is one-way data (a seed row in an append-only table).

## Changed on 1 Jan 2027: told means kept

A row used to be written when the answer was sent. An answer can be lost on the way, and then an honest phone that never heard of a
removal had its records refused. Now each request for a token says what the phone has **stored**: the features it was given, and
whether it is read-only. The server writes a removal, or read-only, only when the phone says that it has kept it. Until then its
records are accepted and flagged. An app that does not send it yet is treated as before for features, and is never
counted as told that it is read-only.
