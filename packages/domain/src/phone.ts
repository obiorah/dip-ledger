// ONB-01, ONB-03: phone numbers for calls and WhatsApp. Stored in one international form (+2348031234567), typed the
// way people type them, and never proved: the system sends no SMS and no WhatsApp message.

/**
 * A number as typed, in its international form; null when it cannot be read for sure. Without a country code it is
 * Nigerian, and a Nigerian mobile number has exactly ten digits after the 0. 0053_contact_numbers.sql says the same
 * in SQL, and a test holds the two together.
 */
export function readPhone(typed: string): string | null {
  const text = typed.trim();
  if (!/^\+?[0-9][0-9 ().-]*$/.test(text)) return null;
  const digits = text.replace(/\D/g, '');
  const nigerian = (rest: string) => {
    const national = rest.replace(/^0/, '');
    return /^[789][01]\d{8}$/.test(national) || /^(?![789][01])[1-9]\d{7,8}$/.test(national)
      ? `+234${national}`
      : null;
  };
  const international = text.startsWith('+') ? digits : digits.replace(/^00/, '');
  if (text.startsWith('+') || digits.startsWith('00')) {
    if (international.startsWith('234')) return nigerian(international.slice(3));
    return /^[1-9]\d{7,14}$/.test(international) ? `+${international}` : null;
  }
  if (digits.startsWith('0')) return nigerian(digits);
  // 234 803 123 4567, with the + forgotten: only as a whole mobile number.
  return /^234[789][01]\d{8}$/.test(digits) ? `+${digits}` : null;
}

/** As people read it: 0803 123 4567. Another country's number keeps its +, and one that cannot be read stays as typed. */
export function showPhone(stored: string): string {
  const [, a, b, c] = /^\+234(\d{3})(\d{3})(\d{4})$/.exec(stored) ?? [];
  return a ? `0${a} ${b} ${c}` : stored.replace(/^\+234/, '0');
}

/** What a person presses in the console: nothing here sends anything. */
export const callLink = (stored: string) => `tel:${stored}`;
export const whatsAppLink = (stored: string) => `https://wa.me/${stored.replace(/\D/g, '')}`;

/** NFR-08: what stands under the numbers, and beside the box that is never ticked beforehand. */
export const NUMBERS_PURPOSE = 'We use these numbers to help you with Dip Ledger.';
export const MARKETING_WORDING = 'You may also call or WhatsApp me about offers and new features.';

/** ONB-03: for these roles Dip Ledger keeps the numbers to call, and a manager's invitation needs one. */
export const CONTACT_ROLES = ['owner', 'station_manager'] as const;
export type ContactRole = (typeof CONTACT_ROLES)[number];
