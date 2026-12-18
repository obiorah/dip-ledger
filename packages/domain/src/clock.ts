// DEV-04: a device's clock checked against server time.

/** DEV-04: beyond this offset from server time the app warns, five minutes. */
export const CLOCK_WARNING_MS = 5 * 60 * 1000;

/**
 * DEV-04: the device clock's offset from server time, in whole milliseconds: server time minus device
 * time, positive when the device is behind. The device asked at `sentAt` and had its answer at
 * `receivedAt` (both by its own clock); the server's `serverTime` is taken to fall halfway between.
 */
export function clockOffsetMs(sentAt: number, receivedAt: number, serverTime: number): number {
  const midpoint = sentAt + Math.floor((receivedAt - sentAt) / 2);
  return serverTime - midpoint;
}

/** DEV-04: whether an offset is big enough to warn about (more than five minutes either way). */
export function clockOffsetExceeds(offsetMs: number | null | undefined): boolean {
  return offsetMs != null && Math.abs(offsetMs) > CLOCK_WARNING_MS;
}

/**
 * DEV-04: server-corrected time, for price changes and time-based rules (BR-PRC-02): the device clock
 * plus its last known offset. With no offset known yet, the device clock as it is.
 */
export function correctedTime(deviceNow: number, offsetMs: number | null | undefined): number {
  return deviceNow + (offsetMs ?? 0);
}
