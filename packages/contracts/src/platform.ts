import { z } from 'zod';
import { couponCode, type PlanOffer } from './billing.js';

// ADM-01 to ADM-04, ADM-09, ADM-11, ONB-06: the platform console and a station's licence. Kobo and limits travel as
// digits (BR-NUM-01); days are Lagos days.

const reason = z.string().trim().min(3, 'Say why, in a few words').max(500);
const day = z.iso.date('Choose a day');
const digits = z.string().regex(/^\d{1,15}$/, 'Enter a whole number');

// ---- ONB-06

export const licenceUploadInput = z.object({
  contentType: z.enum(['application/pdf', 'image/jpeg', 'image/png'], {
    error: 'Choose a PDF, a JPEG or a PNG file',
  }),
  sizeBytes: z
    .number()
    .int()
    .positive()
    .max(10 * 1024 * 1024, 'The file is larger than 10 MB'),
});
export type LicenceUploadInput = z.infer<typeof licenceUploadInput>;
export const licenceStoredInput = licenceUploadInput.extend({ id: z.uuid() });
export type LicenceStoredInput = z.infer<typeof licenceStoredInput>;

export interface LicenceUpload {
  id: string;
  uploadUrl: string;
  headers: Record<string, string>;
}
export interface StationLicence {
  status: 'unverified' | 'pending' | 'verified' | 'rejected';
  /** Why it was rejected. */
  reason: string | null;
  uploadedAt: string | null;
  decidedAt: string | null;
  mayUpload: boolean;
}

// ---- The console

/** ADM-02: each column can be filtered. Numbers and days are inclusive. */
export const tenantListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  plan: z.string().max(50).optional(),
  status: z
    .enum(['trialing', 'active', 'past_due', 'read_only', 'cancelled', 'suspended'])
    .optional(),
  verification: z.enum(['unverified', 'pending', 'verified', 'rejected']).optional(),
  stationsMin: z.coerce.number().int().min(0).optional(),
  stationsMax: z.coerce.number().int().min(0).optional(),
  usersMin: z.coerce.number().int().min(0).optional(),
  usersMax: z.coerce.number().int().min(0).optional(),
  createdFrom: day.optional(),
  createdTo: day.optional(),
  activeFrom: day.optional(),
  activeTo: day.optional(),
  trialEndsFrom: day.optional(),
  trialEndsTo: day.optional(),
  page: z.coerce.number().int().min(1).default(1),
});
export type TenantListQuery = z.infer<typeof tenantListQuery>;
export type TenantListFilters = Partial<Record<keyof z.input<typeof tenantListQuery>, string>>;

export interface PlatformTenant {
  id: string;
  name: string;
  plan: string;
  planVersion: number;
  /** As it is now; suspended comes before all others. */
  status: string;
  stations: number;
  users: number;
  createdAt: string;
  lastActivityAt: string | null;
  trialEndsAt: string | null;
  verification: 'unverified' | 'pending' | 'verified' | 'rejected';
  /** ONB-02: trials its owner had before, in other businesses. */
  trialsBefore: number;
}
export interface PlatformTenantList {
  tenants: PlatformTenant[];
  total: number;
  page: number;
  pageSize: number;
  plans: { key: string; name: string }[];
}

/** ADM-02: the owners and station managers Dip Ledger may reach, one line for a person in a business. */
const contactFilters = {
  q: z.string().trim().max(120).optional(),
  role: z.enum(['owner', 'station_manager']).optional(),
  plan: z.string().max(40).optional(),
  pays: z.enum(['trial', 'paying']).optional(),
  offers: z.enum(['yes', 'no', 'unanswered']).optional(),
};
export const contactListQuery = z.object({
  ...contactFilters,
  page: z.coerce.number().int().min(1).default(1),
});
export type ContactListQuery = z.infer<typeof contactListQuery>;
export type ContactFilters = Partial<Record<keyof typeof contactFilters, string>>;

/** NFR-08: a file made for marketing holds only the people who said yes. */
export const contactExportInput = z.object({
  ...contactFilters,
  purpose: z.enum(['support', 'marketing'], 'Say what the file is for'),
  format: z.enum(['xlsx', 'csv']),
});
export type ContactExportInput = z.infer<typeof contactExportInput>;

export interface PlatformContact {
  tenantId: string;
  tenantName: string;
  plan: string;
  /** As the business stands now. */
  status: string;
  userId: string;
  name: string;
  email: string | null;
  roles: ('owner' | 'station_manager')[];
  /** Where they manage. */
  stations: string[];
  /** As the person gave them; nobody has checked them. */
  phone: string | null;
  whatsapp: string | null;
  offers: 'yes' | 'no' | 'unanswered';
  offersAt: string | null;
}
export interface PlatformContactList {
  contacts: PlatformContact[];
  total: number;
  page: number;
  pageSize: number;
  plans: { key: string; name: string }[];
}

export interface PlatformLicence {
  id: string;
  tenantId: string;
  tenantName: string;
  stationName: string;
  stationAddress: string;
  licenceNo: string | null;
  contentType: string;
  status: string;
  reason: string | null;
  uploadedAt: string;
}

export interface PlatformLogEntry {
  seq: string;
  at: string;
  admin: string | null;
  action: string;
  tenantId: string | null;
  entityType: string;
  before: unknown;
  after: unknown;
  reason: string | null;
}

export interface PlatformTenantDetail extends PlatformTenant {
  rcNumber: string | null;
  plannedStations: number | null;
  suspended: { at: string; reason: string } | null;
  /** ONB-05: since when its owner has sample data. The sample itself is nowhere in the console. */
  sampleSince: string | null;
  interval: string | null;
  paidStations: number | null;
  periodEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  /** The owners, and the managers by station. */
  contacts: PlatformContact[];
  usage: { shifts: number; sales: number; devices: number };
  stationList: {
    id: string;
    name: string;
    place: string;
    archived: boolean;
    verification: PlatformTenant['verification'];
  }[];
  licences: PlatformLicence[];
  bills: {
    id: string;
    kind: string;
    label: string;
    totalKobo: string;
    dueAt: string;
    /** BIL-03: what the owner was told to write on the transfer; null when it is not paid by transfer. */
    transferReference: string | null;
  }[];
  invoices: { id: string; number: string; label: string; totalKobo: string; paidAt: string }[];
  payments: {
    id: string;
    amountKobo: string;
    method: string;
    status: string;
    failure: string | null;
    surplus: boolean;
    startedAt: string;
  }[];
  coupon: { code: string; monthsLeft: number } | null;
  /** ADM-06: until when the owner lets support look, and change things. */
  support: { read: string | null; write: string | null };
  overrides: {
    id: string;
    text: string;
    reason: string;
    expiresAt: string | null;
    createdAt: string;
  }[];
  log: PlatformLogEntry[];
}

export const licenceDecisionInput = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('verified') }),
  z.object({ decision: z.literal('rejected'), reason }),
]);
export type LicenceDecisionInput = z.input<typeof licenceDecisionInput>;

export const extendTrialInput = z.object({ lastDay: day, reason });
export const applyCouponInput = z.object({ code: couponCode, reason });
export const transferReceivedInput = z.object({
  amountKobo: digits,
  bankReference: z.string().trim().min(3, 'Enter the bank’s reference').max(100),
});
export const suspensionInput = z.object({ suspended: z.boolean(), reason });

export const addOverrideInput = z
  .object({
    key: z.string().min(1).max(60),
    /** For a limit: digits, or null for unlimited. Left out for a feature. */
    value: digits.nullable().optional(),
    /** The last day it works; left out for no end. */
    lastDay: day.optional(),
    reason,
  })
  .strict();
export type AddOverrideInput = z.input<typeof addOverrideInput>;
export const endOverrideInput = z.object({ reason });

// ---- ADM-09

const line = (max: number) => z.string().trim().max(max);
/** Dip Ledger's own details. Empty means not set, and invoices wait for the first three. */
export const companySettingsInput = z.object({
  legal_name: line(200),
  legal_address: line(400),
  tin: line(50),
  billing_email: z.union([z.literal(''), z.email('Enter an email address')]),
  /** Shown to owners on invoices and the Billing page. Numbers as people type them. */
  support_phone: line(40),
  support_whatsapp: line(40),
  support_email: z.union([z.literal(''), z.email('Enter an email address')]),
  bank_name: line(100),
  bank_account_name: line(200),
  bank_account_number: z.union([
    z.literal(''),
    z.string().regex(/^\d{10}$/, 'An account number has 10 digits'),
  ]),
});
export type CompanySettings = z.infer<typeof companySettingsInput>;

/** ADR 0032: asked again for every change of a key or a provider's details. */
const confirm = z.object({
  password: z.string().min(1, 'Enter your password').max(200),
  code: z.string().regex(/^\d{6}$/, 'Enter the 6 digits from your code app'),
});
const secret = z.string().trim().max(300);
const noSecret = '';
export const paystackSettingsInput = z.object({
  publicKey: z
    .string()
    .trim()
    .regex(/^pk_(test|live)_\w{1,200}$/, 'The public key starts with pk_test_ or pk_live_'),
  /** Empty: the one in use stays. */
  secretKey: z.union([
    z.literal(noSecret),
    secret.regex(/^sk_(test|live)_\w+$/, 'The secret key starts with sk_test_ or sk_live_'),
  ]),
  /** Empty: the one in use stays, unless the mode changes. */
  signingSecret: z.union([
    z.literal(noSecret),
    secret.regex(/^\S{8,}$/, 'The webhook signing secret is not complete'),
  ]),
  /** LIVE, before payments become real. */
  word: z.string().max(20).optional(),
  confirm,
});
export type PaystackSettingsInput = z.infer<typeof paystackSettingsInput>;

/** ZeptoMail's own servers. Only what its documentation names: docs/adr/0032-provider-keys-in-the-console.md. */
export const ZEPTOMAIL_HOSTS = ['smtp.zeptomail.com'] as const;
export const ZEPTOMAIL_PORTS = [587, 465] as const;
const senderLine = (max: number) => line(max).regex(/^[^\p{Cc}<>]*$/u, 'Leave out < and >');
export const emailSettingsInput = z.object({
  host: z.enum(ZEPTOMAIL_HOSTS, 'Choose one of ZeptoMail’s servers'),
  port: z.union([z.literal(587), z.literal(465)]),
  user: senderLine(200).min(1, 'Enter the user name'),
  /** Empty: the one in use stays. */
  password: secret,
  senderName: senderLine(100).min(1, 'Enter the sender’s name'),
  senderAddress: z.email('Enter the sender’s email address'),
  replyTo: z.union([z.literal(''), z.email('Enter the email address for replies')]),
  confirm,
});
export type EmailSettingsInput = z.infer<typeof emailSettingsInput>;
export const providerBackInput = z.object({ word: z.string().max(20).optional(), confirm });
export type ProviderBackInput = z.infer<typeof providerBackInput>;

/** Who set what is in use, and when. Null where it comes from the server's environment. */
export interface ProviderSetBy {
  at: string;
  by: string;
  secretLast4: string | null;
}
interface ProviderInUse {
  source: 'console' | 'environment' | 'none';
  set: ProviderSetBy | null;
  /** What can be gone back to, and until when. */
  before: { source: 'console' | 'environment'; text: string; until: string } | null;
}
export interface ProviderSettings {
  /** False where this server has no encryption key or no role to read the settings with. */
  changeable: boolean;
  paystack: ProviderInUse & {
    mode: 'test' | 'live' | null;
    publicKey: string | null;
    signingLast4: string | null;
    webhookUrl: string;
    lastWebhookAt: string | null;
  };
  email: ProviderInUse & {
    host: string | null;
    port: number | null;
    user: string | null;
    senderName: string | null;
    senderAddress: string | null;
    replyTo: string | null;
    lastSentAt: string | null;
    lastFailure: { at: string; text: string } | null;
  };
}

export const addVatRateInput = z.object({
  /** In basis points: 750 is 7.5%. */
  rateBp: z.number().int().min(0).max(10_000),
  /** The first day it counts; tomorrow or later, as no sale already made may change. */
  from: day,
  reason,
});
export const addMinAppVersionInput = z.object({
  /** null = every version may upload. */
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/, 'Enter a version such as 1.4.0')
    .nullable(),
  /** Left out: from now on. */
  from: day.optional(),
  reason,
});

/** ADM-05: for businesses that sign up from now on. */
export const trialDaysInput = z.object({
  days: z
    .number()
    .int()
    .min(1, 'A trial has at least 1 day')
    .max(365, 'A trial has at most 365 days'),
});

/** ONB-01: the sign-up codes that may go out in an hour, over all sign-ups. */
export const signUpEmailsInput = z.object({
  perHour: z
    .number()
    .int()
    .min(10, 'Allow at least 10 an hour')
    .max(10_000, 'Allow at most 10,000 an hour'),
});

export interface PlatformSettings {
  trialDays: number;
  signUpEmailsPerHour: number;
  company: CompanySettings;
  vatRates: { rateBp: number; from: string; reason: string; current: boolean }[];
  minAppVersions: { version: string | null; from: string; reason: string; current: boolean }[];
}

export interface PlatformMe {
  id: string;
  name: string;
  email: string;
  /** False until the code app is set up; until then every other page answers 403. */
  ready: boolean;
}

// ---- ADM-06

export const supportGrantInput = z.object({
  access: z.enum(['read', 'write']),
  hours: z.union([z.literal(1), z.literal(4), z.literal(24)], { error: 'Choose 1, 4 or 24 hours' }),
});
export type SupportGrantInput = z.infer<typeof supportGrantInput>;
/** A page of the back office: its path, without what follows a question mark. */
export const supportPageInput = z.object({
  page: z
    .string()
    .max(200)
    .regex(/^\/[\w\-/]*$/, 'Not a page'),
});
export interface SupportOverview {
  /** Until when, for each that is open now. */
  read: string | null;
  write: string | null;
  grants: {
    id: string;
    access: 'read' | 'write';
    grantedAt: string;
    expiresAt: string;
    endedAt: string | null;
  }[];
}

// ---- ADM-05, ADM-10, BR-SUB-06 to BR-SUB-10: plans, their versions and coupons

/** All of a plan's terms. A key that is left out is off, or gives nothing; a limit of null is unlimited. */
export const planTermsInput = z
  .object({
    pricePerStationKobo: digits,
    features: z.array(z.string().max(60)).max(200),
    limits: z.record(z.string().max(60), digits.nullable()),
  })
  .strict();
export type PlanTermsInput = z.infer<typeof planTermsInput>;
const planName = z.string().trim().min(2, 'Enter a name').max(60);

export const createPlanInput = z.object({ name: planName, terms: planTermsInput });
export const updatePlanInput = z
  .object({ name: planName, status: z.enum(['active', 'retired']) })
  .partial()
  .refine((input) => Object.keys(input).length > 0, 'Nothing to change');
export type UpdatePlanInput = z.infer<typeof updatePlanInput>;
/** Every plan, in the order people see them. */
export const planOrderInput = z.object({ ids: z.array(z.uuid()).min(1).max(100) });
export const planVersionPreviewInput = z.object({
  /** The version the change was made from; refused when there is a newer one. */
  basedOn: z.number().int().min(0),
  terms: planTermsInput,
  /** BR-SUB-08: when a change takes value away. */
  mode: z.enum(['renewal', 'grandfather']).default('renewal'),
});
export const planVersionInput = planVersionPreviewInput.extend({ reason });
export type PlanVersionInput = z.input<typeof planVersionInput>;
export type PlanVersionChange = z.output<typeof planVersionPreviewInput>;
export const planMovePreviewInput = z.object({ fromVersionId: z.uuid(), toVersionId: z.uuid() });
export const planMoveInput = planMovePreviewInput.extend({ reason });

// ---- BIL-13, ADM-05, ADM-12: add-ons, and the AI cap they can follow

/** What an add-on gives on each plan it goes on. 'platform': the AI cap follows the platform-wide one. */
export const addonTermsInput = z
  .object({
    pricePerStationKobo: digits,
    plans: z
      .array(
        z
          .object({
            planId: z.uuid(),
            features: z.array(z.string().max(60)).max(200),
            limits: z.record(
              z.string().max(60),
              z.union([digits, z.literal('platform')]).nullable(),
            ),
          })
          .strict(),
      )
      .min(1, 'Choose at least one plan it goes on')
      .max(100),
  })
  .strict();
export type AddonTermsInput = z.infer<typeof addonTermsInput>;
export const createAddonInput = z.object({ name: planName, terms: addonTermsInput });
export const addonVersionPreviewInput = planVersionPreviewInput.extend({ terms: addonTermsInput });
export const addonVersionInput = addonVersionPreviewInput.extend({ reason });
export type AddonVersionInput = z.input<typeof addonVersionInput>;
export type AddonVersionChange = z.output<typeof addonVersionPreviewInput>;
export const aiCapPreviewInput = z.object({
  valueKobo: digits,
  /** BR-SUB-08: when it is lower than now. */
  mode: z.enum(['renewal', 'grandfather']).default('renewal'),
});
export const aiCapInput = aiCapPreviewInput.extend({ reason });
export type AiCapInput = z.input<typeof aiCapInput>;
export type AiCapChange = z.output<typeof aiCapPreviewInput>;

export interface PlatformAddon {
  id: string;
  name: string;
  status: 'draft' | 'active' | 'retired';
  /** Newest first. */
  versions: {
    id: string;
    version: number;
    createdAt: string;
    terms: AddonTermsInput;
    /** Businesses that have it. */
    subscribers: number;
  }[];
}
export interface PlatformAddons {
  addons: PlatformAddon[];
  plans: { id: string; name: string }[];
  /** Newest first. */
  aiCaps: {
    id: string;
    valueKobo: string;
    grandfather: boolean;
    reason: string | null;
    createdAt: string;
  }[];
}

export interface RolloutPreview {
  /** Against the version before it, or the one that is moved. */
  gains: string[];
  losses: string[];
  /** How many get it at once, at a renewal after 30 days' notice, and never. */
  now: number;
  renewal: number;
  stays: number;
  businesses: {
    tenantId: string;
    name: string;
    plan: string;
    version: number;
    outcome: 'now' | 'renewal' | 'stays';
    /** For `renewal`: the day it applies. */
    at: string | null;
    gains: string[];
    losses: string[];
  }[];
}

export interface PlatformPlan {
  id: string;
  key: string;
  name: string;
  status: 'draft' | 'active' | 'retired';
  /** Newest first. */
  versions: (Pick<PlanOffer, 'version' | 'pricePerStationKobo' | 'features' | 'limits'> & {
    id: string;
    createdAt: string;
    /** Businesses that pay for it, and the others on it, on trial or not paying now. */
    paying: number;
    others: number;
  })[];
}
export interface PlatformPlans {
  plans: PlatformPlan[];
  /** Newest first. */
  changes: {
    seq: string;
    mode: 'renewal' | 'grandfather' | 'move';
    from: string | null;
    to: string;
    reason: string;
    createdAt: string;
    /** Told and waiting for their renewal; and already on it. */
    waiting: number;
    applied: number;
  }[];
  coupons: {
    id: string;
    code: string;
    kind: 'percent' | 'fixed';
    percentBp: number | null;
    amountKobo: string | null;
    months: number;
    maxRedemptions: number | null;
    redemptions: number;
    endsAt: string | null;
    active: boolean;
  }[];
}

export const createCouponInput = z
  .object({
    code: couponCode.pipe(z.string().regex(/^[A-Z0-9-]+$/, 'Use letters, digits and dashes')),
    /** One of the two. */
    percentBp: z.number().int().min(1).max(10_000).optional(),
    amountKobo: digits.optional(),
    months: z.number().int().min(1).max(60),
    maxRedemptions: z.number().int().min(1).max(1_000_000).nullable().default(null),
    /** The last day it can be taken. */
    lastDay: day.optional(),
  })
  .refine((input) => (input.percentBp === undefined) !== (input.amountKobo === undefined), {
    error: 'Enter a percentage or an amount',
  });
export type CreateCouponInput = z.input<typeof createCouponInput>;
export type NewCoupon = z.output<typeof createCouponInput>;

// ---- ADM-07

/** One month of MonthMetrics in packages/domain. Kobo as digits; rates in basis points, null without anything to count. */
export interface PlatformMetricsMonth {
  month: string;
  running: boolean;
  mrrKobo: string;
  payingBusinesses: number;
  activeBusinesses: number;
  activeStations: number;
  trialsEnded: number;
  trialsConverted: number;
  conversionBp: number | null;
  lostBusinesses: number;
  logoChurnBp: number | null;
  lostKobo: string;
  revenueChurnBp: number | null;
}
/** Newest first. */
export interface PlatformMetrics {
  months: PlatformMetricsMonth[];
}

// ---- ADM-08

export const announcementInput = z
  .object({
    kind: z.enum(['banner', 'release_note'], { error: 'Choose a banner or a release note' }),
    title: z.string().trim().min(3, 'Give it a title').max(120),
    body: z.string().trim().min(3, 'Write what it says').max(2000),
    /** null = every business. */
    planId: z.uuid().nullable(),
    firstDay: day,
    lastDay: day,
  })
  .refine((input) => input.lastDay >= input.firstDay, {
    path: ['lastDay'],
    error: 'The last day comes before the first',
  });
export type AnnouncementInput = z.infer<typeof announcementInput>;

/** What a business sees. Plain text. */
export interface Announcement {
  id: string;
  kind: 'banner' | 'release_note';
  title: string;
  body: string;
  /** The phones keep it offline, and stop showing it then. */
  endsAt: string;
}
export interface PlatformAnnouncement extends Announcement {
  /** null = every business. */
  plan: string | null;
  startsAt: string;
  state: 'waiting' | 'shown' | 'ended' | 'stopped';
}
export interface PlatformAnnouncements {
  announcements: PlatformAnnouncement[];
  plans: { id: string; name: string }[];
}

// ---- NFR-08: requests about personal data

export const privacyRequestInput = z.object({
  /** The names are in PRIVACY_REQUEST_KINDS of packages/domain. */
  kind: z.enum(['copy', 'correct', 'erase', 'stop', 'complaint', 'other'], 'Choose what they ask'),
  personName: z.string().trim().min(2, 'Write who asked').max(120),
  contact: z.string().trim().min(5, 'Write how to answer them').max(254),
  business: z.string().trim().min(1).max(160).nullable(),
  details: z.string().trim().min(1).max(2000).nullable(),
  receivedOn: day,
});
export type PrivacyRequestInput = z.infer<typeof privacyRequestInput>;

export const privacyAnswerInput = z.object({
  answer: z.string().trim().min(3, 'Write what you did and answered').max(2000),
});
export type PrivacyAnswerInput = z.infer<typeof privacyAnswerInput>;

export interface PlatformPrivacyRequest extends PrivacyRequestInput {
  id: string;
  dueOn: string;
  /** Below 0 is late; null once it is answered. */
  daysLeft: number | null;
  addedBy: string;
  answeredAt: string | null;
  answeredBy: string | null;
  answer: string | null;
}
export interface PlatformPrivacyRequests {
  /** The first to answer on top. */
  open: PlatformPrivacyRequest[];
  /** The last 200, newest first. */
  answered: PlatformPrivacyRequest[];
}
