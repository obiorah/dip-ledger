import type { BillLine, BillTerms } from '@dip-ledger/db';
import { open, seal } from './secret-box.js';

// BIL-02, NFR-11: what was paid for goes to Paystack with each payment, and comes back with it. So a payment made after
// the moment a backup was put back to can still be booked, although the database no longer knows it. Encrypted
// with the tenant's id: Paystack cannot read it, and nobody else can write one that we would take for ours.

export interface ChargeNote {
  /** The payment it was made for: it counts for no other. */
  reference: string;
  method: 'checkout' | 'authorization';
  bill: {
    id: string;
    kind: string;
    terms: BillTerms;
    lines: BillLine[];
    netKobo: string;
    vatRateBp: number;
    vatKobo: string;
    totalKobo: string;
    dueAt: string;
  };
}

export const sealNote = (note: ChargeNote, tenantId: string): string =>
  seal(JSON.stringify(note), tenantId);

/** Null for one that is not ours, or that belongs to another payment or business. */
export function openNote(
  sealed: string | null,
  reference: string,
  tenantId: string,
): ChargeNote | null {
  if (!sealed) return null;
  try {
    const note = JSON.parse(open(sealed, tenantId)) as ChargeNote;
    return note.reference === reference ? note : null;
  } catch {
    return null;
  }
}
