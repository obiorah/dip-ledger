// Sign-in, invitation and PIN rules (PLT-03 to PLT-07). Fixed values from the PRD; tenant settings
// that change them are noted where they exist.

/** PLT-03: a sign-in code is 6 digits and valid for 10 minutes. */
export const EMAIL_CODE_LENGTH = 6;
export const EMAIL_CODE_TTL_SECONDS = 10 * 60;

/** PLT-03: five failed attempts lock the account for 15 minutes. */
export const MAX_FAILED_SIGN_INS = 5;
export const SIGN_IN_LOCK_SECONDS = 15 * 60;

/** PLT-04: invitations expire after 7 days; the code for staff without email has 8 characters. */
export const INVITATION_TTL_SECONDS = 7 * 24 * 60 * 60;
export const INVITE_CODE_LENGTH = 8;
/**
 * Characters an invite code is drawn from: capitals and digits without the ones that are easy to
 * misread on a phone screen (0/O, 1/I/L). 31 symbols, so 8 characters give about 2^39 codes.
 */
export const INVITE_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** Upper-cases and strips spaces and dashes so "abcd-2345" and "ABCD2345" match. */
export function normaliseInviteCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, '');
}

export function isInviteCode(input: string): boolean {
  const code = normaliseInviteCode(input);
  return (
    code.length === INVITE_CODE_LENGTH &&
    [...code].every((char) => INVITE_CODE_ALPHABET.includes(char))
  );
}

/** PLT-05: a PIN is 4 to 6 digits. */
export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 6;

export function isValidPin(pin: string): boolean {
  return /^\d+$/.test(pin) && pin.length >= PIN_MIN_LENGTH && pin.length <= PIN_MAX_LENGTH;
}

/**
 * PLT-05 (CTO, 2 Jan 2027): a PIN too easy to guess to be chosen: one digit over and over, a run up or down (0 stands
 * before 1 and after 9, as on the pad), a pair over and over such as 1212, or a year from 1950 to 2030. One chosen
 * before keeps working, also offline; the person is asked for another at the next sign-in with a connection.
 */
export function isSimplePin(pin: string): boolean {
  if (!isValidPin(pin)) return false;
  const digits = [...pin].map(Number);
  const steps = digits.slice(1).map((digit, i) => (digit - digits[i]! + 10) % 10);
  if ([0, 1, 9].some((step) => steps.every((each) => each === step))) return true;
  if (digits.every((digit, i) => digit === digits[i % 2])) return true;
  return pin.length === 4 && Number(pin) >= 1950 && Number(pin) <= 2030;
}

/** What to tell somebody who picks one. */
export const SIMPLE_PIN_TEXT =
  'This PIN is too easy to guess. Do not use the same digit over and over, digits in a row such as 1234, a pair such as 1212, or a year.';

/** PLT-05: 5 wrong PINs lock that staff member on that device until a manager unlocks it. */
export const MAX_FAILED_PINS = 5;

/** PLT-07: default idle time before a shared-device session ends (a tenant setting). */
export const DEFAULT_DEVICE_IDLE_MINUTES = 5;

/** ONB-01: wrong tries at one sign-up code before a new one is needed. */
export const MAX_SIGN_UP_CODE_TRIES = 5;
/** ONB-01: codes sent to one address in an hour, over all its sign-ups, and the wait between two. */
export const MAX_SIGN_UP_CODES_PER_HOUR = 5;
export const SIGN_UP_RESEND_SECONDS = 60;
/** ONB-01: sign-up codes sent in an hour over all addresses, until a platform admin sets another number. */
export const SIGN_UP_EMAILS_PER_HOUR = 200;
