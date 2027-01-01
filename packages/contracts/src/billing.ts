import { z } from 'zod';

// BIL-02 to BIL-07: the owner's plan and payments. Kobo travel as digits (BR-NUM-01).

export const billingInterval = z.enum(['monthly', 'quarterly', 'annual']);
export const payMethod = z.enum(['card', 'direct_debit', 'saved']);

export const choosePlanInput = z.object({
  planKey: z.string().trim().min(1).max(50),
  interval: billingInterval,
  method: payMethod.default('card'),
});
export type ChoosePlanInput = z.input<typeof choosePlanInput>;

export const payBillInput = z.object({ method: payMethod.default('card') });
export const cancelPlanInput = z.object({ cancelled: z.boolean() });

/** The code a refused write answers with while a business is read-only (BR-SUB-03). */
export const SUBSCRIPTION_READ_ONLY = 'SUBSCRIPTION_READ_ONLY';

export interface BillingPlan {
  key: string;
  name: string;
  version: number;
  pricePerStationKobo: string;
}

export interface BillingOverview {
  /** False until the platform can take payments. */
  ready: boolean;
  status: string;
  readOnly: boolean;
  readOnlyAt: string | null;
  graceDaysLeft: number | null;
  trialEndsAt: string | null;
  plan: BillingPlan;
  interval: z.infer<typeof billingInterval> | null;
  stations: number;
  paidStations: number | null;
  periodStartedAt: string | null;
  periodEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  /** BR-SUB-05: what changes at the next renewal. */
  next: { plan: BillingPlan; interval: z.infer<typeof billingInterval> } | null;
  vatRateBp: number;
  paymentMethod: {
    channel: string;
    brand: string | null;
    last4: string | null;
    bank: string | null;
    expires: string | null;
  } | null;
  toPay: {
    id: string;
    kind: string;
    lines: { label: string; amountKobo: string }[];
    netKobo: string;
    vatKobo: string;
    totalKobo: string;
    dueAt: string;
    processing: boolean;
    lastFailure: string | null;
  }[];
  invoices: {
    id: string;
    number: string;
    totalKobo: string;
    vatKobo: string;
    paidAt: string;
    label: string;
  }[];
}

/** What to do after choosing a plan or pressing Pay. */
export type PayOutcome =
  | { next: 'paid' }
  | { next: 'redirect'; url: string }
  | { next: 'processing' }
  | { next: 'failed'; reason: string }
  | { next: 'at_renewal'; at: string };
