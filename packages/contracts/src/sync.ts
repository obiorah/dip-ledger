import { z } from 'zod';
import { tillDeviceInfo } from './mart.js';

// DEV-02 offline sync (docs/ARCHITECTURE.md "Offline and sync rules"; ADR 0003).

/** The error code the API answers a removed device with, on any device call. The app then wipes itself. */
export const DEVICE_REVOKED = 'DEVICE_REVOKED';

/** DEV-12: the header with the station app's version (major.minor.patch), sent on every call. */
export const APP_VERSION_HEADER = 'x-app-version';

/**
 * DEV-12: the code an upload from a too old app build is refused with (426), as a whole: nothing in it
 * is recorded or lost. The device keeps its changes and uploads them after the update. The body also
 * carries `minimumAppVersion`.
 */
export const APP_UPDATE_REQUIRED = 'APP_UPDATE_REQUIRED';

/**
 * ROLE-05, PLT-06, PLT-10: one person who has signed in on this device, as they stand on the server now. The app puts it
 * beside its own copy for the offline PIN sign-in (DEV-07).
 */
export const devicePerson = z.object({
  userId: z.uuid(),
  staffNumber: z.string().nullable(),
  name: z.string(),
  /** False for somebody deactivated, or with no role at this device's station: the app drops its offline copy. */
  maySignIn: z.boolean(),
  /** What they may do at this device's station, as POST /device/sign-in gives it. Empty when they may not sign in. */
  permissions: z.array(z.string()),
  /** PLT-06: a manager reset their PIN, so the one the device knows is no longer theirs. */
  mustChangePin: z.boolean(),
  /** When their PIN was last set; null for somebody without one. */
  pinSetAt: z.iso.datetime().nullable(),
});
export type DevicePerson = z.infer<typeof devicePerson>;

/** What the station app gets to connect to PowerSync. */
export const syncToken = z.object({
  /**
   * A short-lived JWT for the PowerSync service. DEV-12: empty for an app older than `minimumAppVersion`, which gets no
   * new data until it is updated; the rest of the answer still says how things stand.
   */
  token: z.string(),
  expiresAt: z.iso.datetime(),
  /** The PowerSync service URL (SYNC_URL). */
  endpoint: z.string(),
  /**
   * BIL-08: the tenant's feature switches now. The device keeps them to show only what the plan
   * includes; the server records each change it hands over (BR-SUB-09).
   */
  features: z.record(z.string(), z.boolean()),
  /**
   * BR-SUB-03: the subscription has ended. No new shift or till; open ones close. Missing from older servers.
   */
  readOnly: z.boolean().optional(),
  /**
   * DEV-04: server time when the token was issued. The device works out its clock offset from it
   * (see clockOffsetMs in @dip-ledger/domain).
   */
  serverTime: z.iso.datetime(),
  /** DEV-12: the oldest app version that may sync; null when there is no minimum. */
  minimumAppVersion: z.string().nullable(),
  /** DEV-12: this app is older than that: what to tell the person. Missing when the app is new enough. */
  updateRequired: z
    .object({ code: z.literal(APP_UPDATE_REQUIRED), message: z.string(), version: z.string() })
    .optional(),
  /**
   * ROLE-05: everybody who has signed in on this device, as of `serverTime`. Somebody missing from it may not sign in.
   * Missing from older servers.
   */
  people: z.array(devicePerson).optional(),
  /** POS-08: the device's till numbering; missing from older servers and before a code is set. */
  mart: tillDeviceInfo.optional(),
  /** BR-MRT-03: the drum items that can be opened, and what each turns into. Missing from older servers. */
  drums: z
    .array(z.object({ productId: z.uuid(), intoProductId: z.uuid(), litresMilli: z.string() }))
    .optional(),
  /**
   * PRD-GAPS No. 10 (ADR 0038): what the synced terminal totals leave out, for those that replaced another. Missing
   * from older servers.
   */
  terminalNotes: z
    .array(
      z.object({
        id: z.uuid(),
        byName: z.string().nullable(),
        reason: z.string().nullable(),
        late: z.boolean(),
      }),
    )
    .optional(),
  /**
   * PRD-GAPS No. 112 (ADR 0038): the closed shop tills still on the phones, with their card sales and terminal totals, for
   * the day's card check. Missing from older servers.
   */
  shopTills: z
    .array(
      z.object({
        tillId: z.uuid(),
        tradingDay: z.string(),
        cardKobo: z.string(),
        terminals: z.array(
          z.object({ label: z.string(), totalKobo: z.string(), enteredAt: z.string() }),
        ),
      }),
    )
    .optional(),
});
export type SyncToken = z.infer<typeof syncToken>;

/**
 * DEV-10: how the device is doing, sent with every sync call for the Devices page. Optional there for
 * older app builds.
 */
export const deviceStatus = z.object({
  appVersion: z.string().trim().min(1).max(50),
  /** Whole percent; null when the device cannot tell. */
  batteryPercent: z.number().int().min(0).max(100).nullable(),
  /** Changes still on the device and not uploaded: on an upload, those left after this batch. */
  pendingUploads: z.number().int().min(0).max(2_147_483_647),
});
export type DeviceStatus = z.infer<typeof deviceStatus>;

/**
 * DEV-04: what the device sends with POST /sync/token: its own clock when it asked, so the server can
 * record the device's offset and show it to the manager (DEV-S3). Optional for older app builds.
 */
export const syncTokenInput = z
  .object({
    deviceTime: z.iso.datetime({ offset: true }).optional(),
    status: deviceStatus.optional(),
    /** BR-SUB-03: what this app build acts on. Without 'read_only' the device is not counted as told. */
    understands: z.array(z.string().max(50)).max(20).default([]),
    /**
     * BR-SUB-03, BR-SUB-09: what the device has kept of the last answer it got. An answer can be lost on the way, so only
     * from here does the server count the device as told of something that was taken away. Left out by an older build.
     */
    stored: z
      .object({
        readOnly: z.boolean(),
        features: z.record(z.string().max(100), z.boolean()).default({}),
        /**
         * ROLE-05: the `serverTime` of the answer whose `people` the device has kept. What somebody records after a right
         * was taken away, and before the device knew, is kept for a manager and never refused.
         */
        peopleAt: z.iso.datetime().optional(),
      })
      .optional(),
  })
  .default({ understands: [] });
export type SyncTokenInput = z.infer<typeof syncTokenInput>;
export type StoredAnswer = NonNullable<SyncTokenInput['stored']>;

/** One local change, as the PowerSync upload queue hands it over. */
export const syncUploadEntry = z.object({
  /**
   * Stable across retries of the same change, unique on the device: a re-upload of the same opId is
   * a no-op (docs/ARCHITECTURE.md offline rule 3).
   */
  opId: z.string().trim().min(1).max(200),
  op: z.enum(['PUT', 'PATCH', 'DELETE']),
  table: z.string().trim().min(1).max(100),
  /**
   * The row's id. DEV-05: a record created on a device (PUT) has a lower-case UUIDv7 made on the
   * device; any other id is refused per change (INVALID_RECORD_ID), not by the schema, so the
   * refusal is journaled and reaches "needs attention". The server applies a record once, however
   * often and under however many opIds it is re-uploaded.
   */
  id: z.string().trim().min(1).max(200),
  data: z.record(z.string(), z.unknown()).default({}),
  /**
   * When the change was made, by the device clock corrected with its last known offset from server
   * time (DEV-04). Decides whether a revoked device's record is accepted (DEV-02) and which roles
   * the creator is checked against (DEV-03).
   */
  createdAt: z.iso.datetime({ offset: true }),
  /**
   * DEV-03: the user id of the staff member signed in on the device when the change was made. The
   * audit entry names them as the actor, with the uploader and the device beside them.
   */
  createdBy: z.uuid(),
});
export type SyncUploadEntry = z.infer<typeof syncUploadEntry>;

export const syncUploadInput = z.object({
  entries: z.array(syncUploadEntry).min(1).max(500),
  status: deviceStatus.optional(),
});
export type SyncUploadInput = z.infer<typeof syncUploadInput>;

/**
 * BR-SUB-09: the code on an applied change for a feature the plan no longer includes, made before the
 * device was shown the removal.
 */
export const FEATURE_NOT_IN_PLAN = 'FEATURE_NOT_IN_PLAN';

/** DEV-02: the code on a held change a removed device made before its removal. */
export const FROM_REVOKED_DEVICE = 'FROM_REVOKED_DEVICE';

/**
 * DEV-03: the code on a held change whose creator was allowed to make it when it was made, but has
 * since been deactivated or lost the role. A manager approves or refuses it.
 */
export const CREATOR_CHANGED = 'CREATOR_CHANGED';

/**
 * DEV-09: the code on a held change a manager looked at and refused. The reason is the manager's.
 */
export const REFUSED_BY_MANAGER = 'REFUSED_BY_MANAGER';

/** DEV-05: the code on a refused new record whose id is not a UUIDv7 made on the device. */
export const INVALID_RECORD_ID = 'INVALID_RECORD_ID';

/**
 * What became of one uploaded change.
 * - applied: written through the domain service. A code, when present, is a flag on an applied
 *   change (FEATURE_NOT_IN_PLAN), not a refusal.
 * - duplicate: this opId was uploaded before, or (DEV-05) this record was already created by an
 *   earlier upload that was applied or held; nothing was done again.
 * - held: accepted and kept for a manager to review, not applied: from a revoked device and made
 *   before it was revoked (FROM_REVOKED_DEVICE, DEV-02), or made by someone who has since been
 *   deactivated or lost the role (CREATOR_CHANGED, DEV-03).
 * - rejected: refused with a reason; the device keeps it in "needs attention" (DEV-09).
 */
export const syncUploadResult = z.object({
  opId: z.string(),
  status: z.enum(['applied', 'duplicate', 'held', 'rejected']),
  code: z.string().optional(),
  reason: z.string().optional(),
});
export type SyncUploadResult = z.infer<typeof syncUploadResult>;

export const syncUploadResponse = z.object({
  results: z.array(syncUploadResult),
  /** DEV-02: the device has been removed; after this upload it must wipe its tenant data. */
  deviceRevoked: z.boolean(),
});
export type SyncUploadResponse = z.infer<typeof syncUploadResponse>;

/**
 * DEV-04, DEV-09 (CTO, 2 Jan 2027): the code of an applied record whose time is more than five minutes after the
 * server's, or before its shift or till opened. One open line for each shift and phone.
 */
export const RECORD_TIME = 'RECORD_TIME';

/** SHF-03 (ADR 0007 item 4): the code of a sale applied at the price in force, not the device's. */
export const PRICE_CORRECTED = 'PRICE_CORRECTED';

/**
 * DEV-09 (CTO decision, 18 Dec 2026): an uploaded change the server held or refused, listed under
 * "Needs attention" on the web back office for the station's managers. Fed by the upload journal.
 */
export const syncAttentionItem = z.object({
  id: z.uuid(),
  deviceId: z.uuid(),
  deviceName: z.string(),
  stationId: z.uuid(),
  stationName: z.string(),
  table: z.string(),
  recordId: z.string(),
  /**
   * Held or refused, or applied with a note managers should see: SHF-03 "price corrected" (ADR 0007
   * item 4), a sale made at another price than the one in force at its time.
   */
  status: z.enum(['held', 'rejected', 'applied']),
  code: z.string().nullable(),
  reason: z.string().nullable(),
  /** Who made it on the device, and their name when they are a member. */
  createdBy: z.uuid().nullable(),
  createdByName: z.string().nullable(),
  /** When it was made (device time, corrected per DEV-04) and when the server received it. */
  createdAt: z.iso.datetime(),
  receivedAt: z.iso.datetime(),
  fromRevokedDevice: z.boolean(),
  /** What the record says, so a manager can judge a held one before deciding. */
  data: z.record(z.string(), z.unknown()),
  /** DEV-09 (CTO, 28 Dec 2026): who marked it dealt with, when, and their note; null while open. */
  dealtWith: z
    .object({
      byName: z.string().nullable(),
      at: z.iso.datetime(),
      note: z.string().nullable(),
    })
    .nullable(),
});
export type SyncAttentionItem = z.infer<typeof syncAttentionItem>;

/** How many entries one page of GET /sync/attention lists (the open ones count, held first). */
export const ATTENTION_LIMIT = 200;

/** DEV-09: GET /sync/attention?view=dealt lists the entries already dealt with, newest first. */
export const syncAttentionQuery = z.object({
  view: z.enum(['open', 'dealt']).default('open'),
});

/** DEV-09: GET /sync/attention/summary: how many open entries there are, so the page says so past the limit. */
export const syncAttentionSummary = z.object({ open: z.number().int().nonnegative() });
export type SyncAttentionSummary = z.infer<typeof syncAttentionSummary>;

/**
 * DEV-09 (CTO, 28 Dec 2026): POST /sync/attention/dealt marks one entry or several dealt with, each
 * refused or applied and flagged; a held one still needs approve or refuse.
 * TODO(PRD-GAP): DEV-09 is silent on clearing refused entries; this is the CTO's default.
 */
export const syncDealtInput = z.object({
  ids: z.array(z.uuid()).min(1).max(ATTENTION_LIMIT),
  note: z.string().trim().max(500).optional(),
});
export type SyncDealtInput = z.infer<typeof syncDealtInput>;

/** DEV-09: POST /sync/attention/:id/approve. The held change is applied, with an optional note. */
export const syncApproveInput = z
  .object({ reason: z.string().trim().max(500).optional() })
  .default({});

/** DEV-09: POST /sync/attention/:id/refuse. The reason reaches the device and the audit log. */
export const syncRefuseInput = z.object({
  reason: z.string().trim().min(3, 'Give a reason').max(500),
});

/** DEV-09: POST /sync/decisions: a device asks what became of the changes it was told are held. */
export const syncDecisionsInput = z.object({
  opIds: z.array(z.string().trim().min(1).max(200)).min(1).max(500),
});

/** Only this device's own changes are answered; one that is still held says so. */
export const syncDecisions = z.object({
  decisions: z.array(
    z.object({
      opId: z.string(),
      status: z.enum(['applied', 'held', 'rejected']),
      code: z.string().optional(),
      reason: z.string().optional(),
      /** DEV-09: a manager marked it dealt with, so it leaves the device's list too. */
      dealtWith: z.boolean().optional(),
    }),
  ),
});
export type SyncDecisions = z.infer<typeof syncDecisions>;
