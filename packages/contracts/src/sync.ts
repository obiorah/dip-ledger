import { z } from 'zod';

// DEV-02 offline sync (docs/ARCHITECTURE.md "Offline and sync rules"; ADR 0003).

/** The error code the API answers a removed device with, on any device call. The app then wipes itself. */
export const DEVICE_REVOKED = 'DEVICE_REVOKED';

/** What the station app gets to connect to PowerSync. */
export const syncToken = z.object({
  /** A short-lived JWT for the PowerSync service. */
  token: z.string(),
  expiresAt: z.iso.datetime(),
  /** The PowerSync service URL (SYNC_URL). */
  endpoint: z.string(),
});
export type SyncToken = z.infer<typeof syncToken>;

/** One local change, as the PowerSync upload queue hands it over. */
export const syncUploadEntry = z.object({
  /**
   * Stable across retries of the same change, unique on the device: a re-upload of the same opId is
   * a no-op (docs/ARCHITECTURE.md offline rule 3).
   */
  opId: z.string().trim().min(1).max(200),
  op: z.enum(['PUT', 'PATCH', 'DELETE']),
  table: z.string().trim().min(1).max(100),
  /** The row's id, generated on the device. */
  id: z.string().trim().min(1).max(200),
  data: z.record(z.string(), z.unknown()).default({}),
  /** Device time the change was made; decides whether a revoked device's record is accepted (DEV-02). */
  createdAt: z.iso.datetime({ offset: true }),
});
export type SyncUploadEntry = z.infer<typeof syncUploadEntry>;

export const syncUploadInput = z.object({
  entries: z.array(syncUploadEntry).min(1).max(500),
});
export type SyncUploadInput = z.infer<typeof syncUploadInput>;

/**
 * What became of one uploaded change.
 * - applied: written through the domain service.
 * - duplicate: this opId was uploaded before; nothing was done again.
 * - held: from a revoked device, made before it was revoked: accepted, flagged "from revoked device"
 *   and kept for a manager to review, not applied (DEV-02).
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
