import { UUIDV7_RANDOM_BYTES, uuidv7 } from '@dip-ledger/domain';

// DEV-05: ids made on the device. Uniqueness is what matters, not secrecy: the time prefix and 74
// random bits keep records from two devices apart. crypto.getRandomValues is used where the
// JavaScript runtime has it; otherwise Math.random, which needs no native module (and no rebuild).

function randomBytes(count: number): Uint8Array {
  const bytes = new Uint8Array(count);
  const webCrypto = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } })
    .crypto;
  if (webCrypto?.getRandomValues) return webCrypto.getRandomValues(bytes);
  for (let i = 0; i < count; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return bytes;
}

/** A new UUIDv7 for a record or a change made on this device at `unixMs` (corrected time). */
export function newId(unixMs: number = Date.now()): string {
  return uuidv7(unixMs, randomBytes(UUIDV7_RANDOM_BYTES));
}
