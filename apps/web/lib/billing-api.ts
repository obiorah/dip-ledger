// BIL-02 to BIL-14: the back office's calls for the business's own plan. createApi (api.ts) gives them its `json`.
import type {
  Announcement,
  BillingOverview,
  BillingQuote,
  BuyAddonInput,
  ChoosePlanInput,
  PayOutcome,
  QuotePlanInput,
} from '@dip-ledger/contracts';

type Json = <T>(method: string, path: string, body?: unknown) => Promise<T>;
type Call = (method: string, path: string, body?: unknown) => Promise<Response>;

/** BIL-08: what the business may use, for everyone signed in. Limits as digits; null = unlimited. */
export interface Entitlements {
  plan: { key: string; name: string; version: number } | null;
  status: string | null;
  readOnly: boolean;
  /** ADM-04: read-only because Dip Ledger suspended the business. */
  suspended?: boolean;
  readOnlyAt: string | null;
  features: Record<string, boolean>;
  limits: Record<string, string | null>;
  /** BR-SUB-09: what is above a lowered limit, and features whose records can only be looked at. */
  over?: { key: string; used: string; allowed: string }[];
  viewOnly?: string[];
  /** ONB-05: in sample data, the features of its plan that the owner's own plan lacks. */
  sample?: { lacks: string[] };
}

export type PayMethod = NonNullable<ChoosePlanInput['method']>;

export function billingApi(json: Json, call: Call) {
  return {
    announcements: () => json<Announcement[]>('GET', '/announcements'),
    entitlements: () => json<Entitlements>('GET', '/entitlements'),
    overview: () => json<BillingOverview>('GET', '/billing'),
    quote: (input: QuotePlanInput) => json<BillingQuote>('POST', '/billing/quote', input),
    choose: (input: ChoosePlanInput) => json<PayOutcome>('POST', '/billing/plan', input),
    quoteAddon: (addonId: string) =>
      json<BillingQuote>('POST', '/billing/addons/quote', { addonId }),
    buyAddon: (input: BuyAddonInput) => json<PayOutcome>('POST', '/billing/addons', input),
    setAddonCancelled: (addonId: string, cancelled: boolean) =>
      json<BillingOverview>('POST', '/billing/addons/cancel', { addonId, cancelled }),
    pay: (method: PayMethod) => json<PayOutcome>('POST', '/billing/pay', { method }),
    /** Back from Paystack's page: the API asks Paystack what became of it. */
    returned: () => json<{ paid: boolean }>('POST', '/billing/returned', {}),
    setCancelled: (cancelled: boolean) =>
      json<BillingOverview>('POST', '/billing/cancel', { cancelled }),
    removeAuthorization: () => json<BillingOverview>('DELETE', '/billing/authorization'),
    invoicePdf: async (id: string) => (await call('GET', `/billing/invoices/${id}/pdf`)).blob(),
  };
}
