import { z } from 'zod';
import { nameInEmails } from './names.js';

// Request bodies for staff, invitations, roles and PINs (PLT-04 to PLT-10, ROLE-01 to ROLE-04).
// Business checks (role scopes, limits, last owner) live in packages/domain and the API services.

const roleKey = z.enum([
  'owner',
  'station_manager',
  'pump_attendant',
  'mart_cashier',
  'storekeeper',
  'accountant',
]);

export const roleAssignmentInput = z.object({
  role: roleKey,
  /** null = company-wide. */
  stationId: z.uuid().nullable(),
});
export type RoleAssignmentInput = z.infer<typeof roleAssignmentInput>;

/**
 * ONB-01, ONB-03: a phone number as typed. The API reads it with readPhone (packages/domain) and keeps one
 * international form, or says that it cannot.
 */
const typedPhone = z.string().trim().max(40);

/** NFR-08: the answer about offers, with the words that stood beside the box. */
export const marketingAnswerInput = z.object({
  agreed: z.boolean(),
  wording: z.string().min(1).max(500),
});
export type MarketingAnswerInput = z.infer<typeof marketingAnswerInput>;

/** ONB-01, ONB-03: the numbers for calls and for WhatsApp; empty is none. */
export const contactNumbersInput = z.object({
  phone: typedPhone.nullable(),
  whatsapp: typedPhone.nullable(),
});
export type ContactNumbersInput = z.infer<typeof contactNumbersInput>;

export const ownNumbersInput = contactNumbersInput.extend({
  marketing: marketingAnswerInput.optional(),
});
export type OwnNumbersInput = z.infer<typeof ownNumbersInput>;

/** A person's own numbers and their answer about offers. */
export interface OwnNumbers {
  phone: string | null;
  whatsapp: string | null;
  /** null until they answer, and then it is a no. */
  marketing: { agreed: boolean; answeredAt: string } | null;
  /** ONB-03: what the line on Home still asks of an owner or a manager. */
  ask: 'phone' | 'whatsapp' | 'offers' | null;
}

const pin = z.string().regex(/^\d{4,6}$/, 'A PIN is 4 to 6 digits');

/** PLT-04: an email invitation sends a link; without an email the response carries an 8-character code. */
export const createInvitationInput = z.object({
  email: z.email().max(254).optional(),
  name: nameInEmails(120),
  roles: z.array(roleAssignmentInput).min(1).max(20),
  /** ONB-03: needed for a station manager. */
  phone: typedPhone.optional(),
  whatsapp: typedPhone.optional(),
});
export type CreateInvitationInput = z.infer<typeof createInvitationInput>;

/** PLT-04: accepting an email invitation; a person without an account sets a password. */
export const acceptInvitationInput = z.object({
  tenantId: z.uuid(),
  token: z.string().min(20).max(200),
  password: z.string().min(8).max(128).optional(),
});
export type AcceptInvitationInput = z.infer<typeof acceptInvitationInput>;

/** PLT-04 / PLT-05: redeeming an invite code on a registered device, choosing a PIN. */
export const redeemInviteCodeInput = z.object({
  code: z.string().min(8).max(20),
  pin,
});
export type RedeemInviteCodeInput = z.infer<typeof redeemInviteCodeInput>;

/** PLT-05: staff number and PIN on a registered shared device. */
export const deviceSignInInput = z.object({
  staffNumber: z.string().trim().min(1).max(20),
  pin,
  /**
   * DEV-07 / PLT-05: wrong PINs typed for this person on this device while it was offline, not yet
   * reported. They count towards the five that lock the person on the device.
   */
  failedOffline: z.number().int().min(0).max(100).optional(),
});
export type DeviceSignInInput = z.infer<typeof deviceSignInInput>;

/** PLT-06: choosing a new PIN. */
export const changePinInput = z.object({ currentPin: pin, newPin: pin });
export type ChangePinInput = z.infer<typeof changePinInput>;

/** PLT-06: a manager sets a temporary PIN the staff member must change at next sign-in. */
export const resetPinInput = z.object({ temporaryPin: pin });
export type ResetPinInput = z.infer<typeof resetPinInput>;

/** PLT-05: unlocking a staff member on one device. */
export const unlockPinInput = z.object({ deviceId: z.uuid() });
export type UnlockPinInput = z.infer<typeof unlockPinInput>;

/** ONB-01: what a new business tells us. The system never messages the numbers. */
/** NFR-08: which version of each text somebody said yes to. */
export const legalVersions = z.object(
  {
    privacy: z.string().min(1).max(40),
    terms: z.string().min(1).max(40),
    processing: z.string().min(1).max(40),
  },
  'Accept the terms to go on',
);
export type LegalVersions = z.infer<typeof legalVersions>;

export const signUpInput = z.object({
  name: nameInEmails(120, 'Enter your name'),
  email: z.email('Enter a valid email address').trim().toLowerCase().max(254),
  phone: typedPhone,
  whatsapp: typedPhone.nullish(),
  marketing: marketingAnswerInput.optional(),
  /** NFR-08: the versions of the texts that stood beside the box. */
  accepted: legalVersions,
  password: z.string().min(8, 'Use at least 8 characters').max(128),
  businessName: nameInEmails(120, 'Enter the name of the business'),
  stationCount: z.number().int().min(1, 'Enter at least 1 station').max(1000),
});
export type SignUpInput = z.infer<typeof signUpInput>;

/** ONB-01: a sign-up waiting for its code. The same answer whether or not the email has an account. */
export interface SignUpStarted {
  signUpId: string;
  /** When another code can be asked for. */
  resendAt: string;
}

export const signUpResendInput = z.object({ signUpId: z.uuid() });
export type SignUpResendInput = z.infer<typeof signUpResendInput>;

export const signUpVerifyInput = z.object({
  signUpId: z.uuid(),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'The code is 6 digits'),
});
export type SignUpVerifyInput = z.infer<typeof signUpVerifyInput>;

/** ONB-02: the business exists. Said only to someone who proved the email address. */
export interface SignUpDone {
  tenantId: string;
  /** The person already had a login: their usual password still applies, not the one typed now. */
  existingAccount: boolean;
}
