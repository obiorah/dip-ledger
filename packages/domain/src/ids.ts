// DEV-05: ids for records created on a device. Every such record has a UUIDv7 made on the device
// (RFC 9562): 48 bits of Unix milliseconds, then random bits. The time prefix keeps ids roughly in
// creation order, which keeps the server's indexes compact; the random bits keep two devices that
// create a record in the same millisecond apart.

/** Random bytes a UUIDv7 needs after its timestamp. */
export const UUIDV7_RANDOM_BYTES = 10;

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Builds a UUIDv7 from a time (Unix ms, 0 to 2^48 - 1) and 10 random bytes. Pure: the caller
 * supplies the clock and the randomness, so the station app, the web and tests share one formula.
 */
export function uuidv7(unixMs: number, random: Uint8Array): string {
  if (!Number.isSafeInteger(unixMs) || unixMs < 0 || unixMs >= 2 ** 48) {
    throw new RangeError(`uuidv7: time out of range: ${unixMs}`);
  }
  if (random.length < UUIDV7_RANDOM_BYTES) {
    throw new RangeError(`uuidv7: needs ${UUIDV7_RANDOM_BYTES} random bytes`);
  }
  const bytes = new Uint8Array(16);
  let time = unixMs;
  for (let i = 5; i >= 0; i -= 1) {
    bytes[i] = time % 256;
    time = Math.floor(time / 256);
  }
  bytes[6] = 0x70 | (random[0]! & 0x0f); // version 7
  bytes[7] = random[1]!;
  bytes[8] = 0x80 | (random[2]! & 0x3f); // variant 10
  for (let i = 9; i < 16; i += 1) bytes[i] = random[i - 6]!;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** True for a lower-case UUIDv7 as `uuidv7` writes it. */
export function isUuidV7(value: string): boolean {
  return UUIDV7.test(value);
}

/** The creation time (Unix ms) a UUIDv7 carries. */
export function uuidv7Time(id: string): number {
  if (!isUuidV7(id)) throw new RangeError(`not a UUIDv7: ${id}`);
  return parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
}
