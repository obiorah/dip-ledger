import { z } from 'zod';

// BIL-02 to BIL-07: the owner's plan and payments. Kobo travel as digits (BR-NUM-01).

export const billingInterval = z.enum(['monthly', 'quarterly', 'annual']);
export const payMethod = z.enum(['card', 'direct_debit', 'saved', 'transfer']);

/** A coupon as people type it: spaces and small letters do not matter. */
export const couponCode = z
  .string()
  .transform((code) => code.replace(/\s+/g, '').toUpperCase())
  .pipe(z.string().min(3, 'Enter the coupon code').max(40));

export const choosePlanInput = z.object({
  planKey: z.string().trim().min(1).max(50),
  interval: billingInterval,
  method: payMethod.default('card'),
  /** BIL-09. */
  coupon: couponCode.optional(),
});
export type ChoosePlanInput = z.input<typeof choosePlanInput>;

/** BIL-14: what a choice would cost, before anything is made. */
export const quotePlanInput = choosePlanInput.omit({ method: true });

export type QuotePlanInput = z.input<typeof quotePlanInput>;

export const payBillInput = z.object({ method: payMethod.default('card') });
export const cancelPlanInput = z.object({ cancelled: z.boolean() });

/** The code a refused write answers with while a business is read-only (BR-SUB-03). */
export const SUBSCRIPTION_READ_ONLY = 'SUBSCRIPTION_READ_ONLY';

/** BIL-13, BR-SUB-05: an add-on, added now or stopped at the next renewal. */
export const quoteAddonInput = z.object({ addonId: z.uuid() });
export const buyAddonInput = quoteAddonInput.extend({ method: payMethod.default('card') });
export const cancelAddonInput = quoteAddonInput.extend({ cancelled: z.boolean() });
export type BuyAddonInput = z.input<typeof buyAddonInput>;

export interface BillAmounts {
  lines: { label: string; amountKobo: string }[];
  netKobo: string;
  vatRateBp: number;
  vatKobo: string;
  totalKobo: string;
}

export interface BillingQuote extends BillAmounts {
  /** now: paid at once. renewal: nothing now; this is the next period's price (BR-SUB-05). */
  when: 'now' | 'renewal';
  periodStartsAt: string;
  periodEndsAt: string;
}

/** BIL-14: what a plan includes. Limits as digits; null = unlimited. */
export interface PlanOffer extends BillingPlan {
  features: Record<string, boolean>;
  limits: Record<string, string | null>;
}

/** BIL-03: where to send a transfer, and the words that tell whose it is. */
export interface TransferDetails {
  bankName: string;
  accountName: string;
  accountNumber: string;
  reference: string;
}

export interface BillingPlan {
  key: string;
  name: string;
  version: number;
  pricePerStationKobo: string;
}

export interface BillingOverview {
  /** ADM-09: where to reach Dip Ledger; null for what is not set. */
  support: { phone: string | null; whatsapp: string | null; email: string | null };
  /** False until the platform can take payments. */
  ready: boolean;
  status: string;
  readOnly: boolean;
  readOnlyAt: string | null;
  /** ADM-04. */
  suspended: { reason: string } | null;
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
  /** BR-SUB-08, ADM-10: what Dip Ledger changes at a renewal; the owner had at least 30 days' notice. */
  change: { at: string; plan: BillingPlan; gains: string[]; losses: string[] } | null;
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
    interval: z.infer<typeof billingInterval>;
    processing: boolean;
    /** BIL-03: set once the owner chose to pay it by transfer. */
    transfer: TransferDetails | null;
    lastFailure: string | null;
  }[];
  /** BIL-03: the platform's bank details are set. */
  transferReady: boolean;
  coupon: {
    code: string;
    kind: 'percent' | 'fixed';
    percentBp: number | null;
    amountKobo: string | null;
    monthsLeft: number;
  } | null;
  /** The next renewal, as things stand now; null when there is none. */
  nextPayment: (BillAmounts & { at: string }) | null;
  /** BIL-14: what the business may use now, from its plan, add-ons and overrides together. */
  features: Record<string, boolean>;
  /** BR-SUB-09: features the plan no longer has, whose records can still be seen. */
  viewOnly: string[];
  /** BIL-14: the bytes of every photo kept, for the plan's storage_gb, which is counted in GB. */
  storageBytes: string;
  limits: { key: string; allowed: string | null; used: string | null }[];
  /** ADM-11: what Dip Ledger gave on top of the plan. */
  overrides: { text: string; reason: string; expiresAt: string | null }[];
  addons: {
    id: string;
    name: string;
    version: number;
    pricePerStationKobo: string;
    /** What it gives on the plan the business is on. */
    gives: string[];
    /** The owner stopped it: it works until then. */
    endsAt: string | null;
    /** BR-SUB-08, ADM-12: what Dip Ledger changes at a renewal; the owner had at least 30 days' notice. */
    change: { at: string; gains: string[]; losses: string[] } | null;
  }[];
  /** BIL-13: the others that go on this plan. */
  addonOffers: { id: string; name: string; pricePerStationKobo: string; gives: string[] }[];
  /** The plans that can be chosen. */
  plans: PlanOffer[];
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
  | { next: 'transfer'; totalKobo: string; details: TransferDetails }
  | { next: 'failed'; reason: string }
  | { next: 'at_renewal'; at: string };
