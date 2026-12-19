import { z } from 'zod';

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

const pin = z.string().regex(/^\d{4,6}$/, 'A PIN is 4 to 6 digits');

/** PLT-04: an email invitation sends a link; without an email the response carries an 8-character code. */
export const createInvitationInput = z.object({
  email: z.email().max(254).optional(),
  name: z.string().trim().min(1).max(120),
  roles: z.array(roleAssignmentInput).min(1).max(20),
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
