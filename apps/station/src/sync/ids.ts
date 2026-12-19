import { UUIDV7_RANDOM_BYTES, uuidv7 } from '@dip-ledger/domain';
import { requireOptionalNativeModule } from 'expo';

// DEV-05: ids made on the device, from a secure random source only: Web Crypto where the JavaScript
// runtime has it, otherwise expo-crypto's native module. Decision (CTO, 19 Dec 2026): there is no
// Math.random fallback; without a secure source no id is made and the record is not created.

interface RandomSource {
  getRandomValues(bytes: Uint8Array): unknown;
}

/** Its message is written for the person using the app: the screen that was saving shows it. */
export class SecureRandomUnavailableError extends Error {
  constructor() {
    super(
      'This phone’s app cannot create records safely, so nothing was saved. Update Dip Ledger.',
    );
    this.name = 'SecureRandomUnavailableError';
  }
}

/** Secure random bytes; throws SecureRandomUnavailableError when the device has no secure source. */
export function randomBytes(count: number): Uint8Array {
  // The native module is looked up rather than imported from expo-crypto, whose import throws in an
  // app build that predates it.
  const source =
    (globalThis as { crypto?: Partial<RandomSource> }).crypto ??
    requireOptionalNativeModule<Partial<RandomSource>>('ExpoCrypto');
  if (!source?.getRandomValues) throw new SecureRandomUnavailableError();
  const bytes = new Uint8Array(count);
  source.getRandomValues(bytes);
  return bytes;
}

/**
 * A new UUIDv7 for a record or a change made on this device at `unixMs` (corrected time). Throws
 * SecureRandomUnavailableError when the device has no secure random source.
 */
export function newId(unixMs: number = Date.now()): string {
  return uuidv7(unixMs, randomBytes(UUIDV7_RANDOM_BYTES));
}
