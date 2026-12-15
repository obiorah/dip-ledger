import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { hashPin, sha256, verifyPin } from '@dip-ledger/db';
import { INVITE_CODE_ALPHABET, INVITE_CODE_LENGTH, normaliseInviteCode } from '@dip-ledger/domain';

// Secrets the API hands out: invitation tokens and codes, device secrets and session tokens.
// Only hashes are stored. PIN and sha256 hashing live in @dip-ledger/db, shared with the seed.

export { hashPin, sha256, verifyPin };

/** A random URL-safe token, for invitation links and session tokens. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** An 8-character invite code (PLT-04) from the unambiguous alphabet. */
export function randomInviteCode(): string {
  let code = '';
  for (let i = 0; i < INVITE_CODE_LENGTH; i++) {
    code += INVITE_CODE_ALPHABET[randomInt(INVITE_CODE_ALPHABET.length)];
  }
  return code;
}

export function hashInviteCode(code: string): string {
  return sha256(normaliseInviteCode(code));
}

/** Constant-time comparison of two hex digests. */
export function sameDigest(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}
