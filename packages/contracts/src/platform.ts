import { z } from 'zod';
import { couponCode } from './billing.js';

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

export interface PlatformSettings {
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
