import { z } from 'zod';

// SHF-06, POS-06, POS-08, POS-09 (CTO, 2 Jan 2027): what a manager approved with their PIN on a station's phone.

export const PIN_APPROVAL_KINDS = [
  'fuel_void',
  'shop_void',
  'shop_return',
  'shop_discount',
] as const;
export type PinApprovalKind = (typeof PIN_APPROVAL_KINDS)[number];

/** The flag of a record that names an approver who does not fit; it is applied all the same. */
export const APPROVER_TO_CHECK = 'APPROVER_TO_CHECK';
/** The flag of a record whose approver says it was not them. */
export const APPROVAL_DENIED = 'APPROVAL_DENIED';

/** GET /sync/pin-approvals: the newest of the caller's own. */
export const PIN_APPROVALS_LISTED = 200;

export interface PinApprovalItem {
  id: string;
  kind: PinApprovalKind;
  /** Such as "Receipt KJ-01-000123". */
  about: string;
  amountKobo: string;
  /** Who was signed in on the phone. */
  askedByName: string | null;
  stationName: string;
  deviceName: string;
  /** By the phone's clock. */
  approvedAt: string;
  receivedAt: string;
  /** Set once the manager said "This was not me". */
  notMe: { at: string; note: string | null } | null;
}

/** POST /sync/pin-approvals/:id/not-me. */
export const notMeInput = z.object({ note: z.string().trim().max(500).optional() });
export type NotMeInput = z.infer<typeof notMeInput>;
