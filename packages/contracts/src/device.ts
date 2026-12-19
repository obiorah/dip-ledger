import { z } from 'zod';

// DEV-01 device registration and DEV-S4 revocation.

/** DEV-01: a manager makes a one-time code on the web for one station. */
export const createDeviceRegistrationInput = z.object({
  stationId: z.uuid(),
  name: z.string().trim().min(1).max(80),
});
export type CreateDeviceRegistrationInput = z.infer<typeof createDeviceRegistrationInput>;

/** DEV-01: the code the manager shows, as the web gets it once. */
export const deviceRegistrationCode = z.object({
  id: z.uuid(),
  /** 8 characters from the unambiguous alphabet. Shown once; only its hash is kept. */
  code: z.string(),
  /** What the QR code encodes. The app also accepts the bare code. */
  qrPayload: z.string(),
  stationId: z.uuid(),
  name: z.string(),
  expiresAt: z.iso.datetime(),
});
export type DeviceRegistrationCode = z.infer<typeof deviceRegistrationCode>;

/** DEV-01: the app redeems the code, scanned or typed. */
export const registerDeviceInput = z.object({
  code: z.string().trim().min(8).max(200),
});
export type RegisterDeviceInput = z.infer<typeof registerDeviceInput>;

/** DEV-01: what the app keeps (credential in secure storage) after registering. */
export const registeredDevice = z.object({
  tenantId: z.uuid(),
  tenantName: z.string(),
  deviceId: z.uuid(),
  deviceName: z.string(),
  stationId: z.uuid(),
  stationName: z.string(),
  /** `<tenant id>.<device id>.<secret>`, sent as the x-device-credential header. Shown once. */
  credential: z.string(),
});
export type RegisteredDevice = z.infer<typeof registeredDevice>;

/** The QR code's text: a prefix, so the app can tell a Dip Ledger code from any other QR code. */
export const DEVICE_QR_PREFIX = 'dipledger:device:';

/** The registration code in a scanned QR payload or a typed code. */
export function registrationCodeFrom(scannedOrTyped: string): string {
  const text = scannedOrTyped.trim();
  return text.startsWith(DEVICE_QR_PREFIX) ? text.slice(DEVICE_QR_PREFIX.length) : text;
}

/** DEV-S4: a device as the back office lists it. */
export const deviceSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  stationId: z.uuid(),
  stationName: z.string(),
  createdAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().nullable(),
  /** DEV-S3: when the device last synced; null if it never has. */
  lastSyncedAt: z.iso.datetime().nullable(),
  /** DEV-04: server time minus device time at its last sync, in ms; null until known. */
  clockOffsetMs: z.number().int().nullable(),
  /** DEV-10: what the device reported at its last contact; null until an app that reports it syncs. */
  pendingUploads: z.number().int().nullable(),
  appVersion: z.string().nullable(),
  batteryPercent: z.number().int().nullable(),
});
export type DeviceSummary = z.infer<typeof deviceSummary>;
