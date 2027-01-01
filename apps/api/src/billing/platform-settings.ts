import { desc, eq, lte, platformSettings, vatRates, type TenantTx } from '@dip-ledger/db';
import type { InvoiceParty } from '@dip-ledger/db';
import { SIGN_UP_EMAILS_PER_HOUR, TRIAL_DAYS } from '@dip-ledger/domain';

// ADM-09: Dip Ledger's own details, entered by the platform admin. None has a default: an invoice never shows a
// made-up name, address or TIN.

export const PLATFORM_SETTING_KEYS = [
  'legal_name',
  'legal_address',
  'tin',
  'billing_email',
  'support_phone',
  'support_whatsapp',
  'support_email',
  'bank_name',
  'bank_account_name',
  'bank_account_number',
] as const;
export type PlatformSettingKey = (typeof PLATFORM_SETTING_KEYS)[number];

export async function readPlatformSettings(
  tx: TenantTx,
): Promise<Partial<Record<PlatformSettingKey, string>>> {
  const rows = await tx.select().from(platformSettings);
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

/** Who an invoice is from; null while a detail it must show is missing, and then nothing can be paid. */
export async function invoiceSeller(tx: TenantTx): Promise<InvoiceParty | null> {
  const settings = await readPlatformSettings(tx);
  if (!settings.legal_name || !settings.legal_address || !settings.tin) return null;
  return {
    name: settings.legal_name,
    address: settings.legal_address,
    tin: settings.tin,
    email: settings.billing_email || settings.support_email || null,
    phone: settings.support_phone || null,
  };
}

/** ADM-09: where an owner reaches Dip Ledger. Empty until a platform admin has set it. */
export async function supportContact(tx: TenantTx) {
  const settings = await readPlatformSettings(tx);
  return {
    phone: settings.support_phone || null,
    whatsapp: settings.support_whatsapp || null,
    email: settings.support_email || null,
  };
}

/** BIL-03: where a yearly plan can be paid by transfer; null until all of it is set. */
export async function transferAccount(tx: TenantTx) {
  const settings = await readPlatformSettings(tx);
  const { bank_name, bank_account_name, bank_account_number } = settings;
  if (!bank_name || !bank_account_name || !bank_account_number) return null;
  return {
    bankName: bank_name,
    accountName: bank_account_name,
    accountNumber: bank_account_number,
  };
}

/** The VAT rate in force (BIL-07, ADM-09): the platform's dated rates, the same the shops use. */
export async function vatRateNow(tx: TenantTx, now: Date): Promise<number> {
  const [row] = await tx
    .select({ rateBp: vatRates.rateBp })
    .from(vatRates)
    .where(lte(vatRates.effectiveAt, now))
    .orderBy(desc(vatRates.effectiveAt))
    .limit(1);
  if (!row) throw new Error('No VAT rate is set');
  return row.rateBp;
}

export const TRIAL_DAYS_KEY = 'trial_days';
/** ADM-05: how long a new trial runs; BR-SUB-01's 30 days until the platform admin sets another number. */
export const trialDaysOf = (rows: readonly { key: string; value: string }[]): number =>
  Number(rows.find((row) => row.key === TRIAL_DAYS_KEY)?.value ?? TRIAL_DAYS);
export const trialDays = async (tx: TenantTx): Promise<number> =>
  trialDaysOf(await tx.select().from(platformSettings));

export const SIGN_UP_EMAILS_KEY = 'sign_up_emails_per_hour';
/** ONB-01: the sign-up codes that may go out in an hour, over all sign-ups. */
export const signUpEmailsOf = (rows: readonly { key: string; value: string }[]): number =>
  Number(rows.find((row) => row.key === SIGN_UP_EMAILS_KEY)?.value ?? SIGN_UP_EMAILS_PER_HOUR);
export const signUpEmailsPerHour = async (tx: TenantTx): Promise<number> =>
  signUpEmailsOf(await tx.select().from(platformSettings));

/**
 * NFR-11: put there by infra/dokploy/restore.sh when a backup is put back: Paystack may know payments since this moment
 * that we do not. Until they are booked (AfterRestore) nobody is charged and no plan runs out. Empty when all is well.
 */
export const UNCHECKED_SINCE_KEY = 'paystack_unchecked_since';
/** null: nothing to check. `since` is null when everything must be looked through. */
export async function paymentsUnchecked(tx: TenantTx): Promise<{ since: Date | null } | null> {
  const [row] = await tx
    .select({ value: platformSettings.value })
    .from(platformSettings)
    .where(eq(platformSettings.key, UNCHECKED_SINCE_KEY));
  if (!row?.value) return null;
  const since = new Date(row.value);
  return { since: Number.isNaN(since.getTime()) ? null : since };
}
