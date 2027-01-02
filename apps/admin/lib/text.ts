import { formatNaira, VERIFICATION_NAMES } from '@dip-ledger/domain';
import type { PlatformLogEntry } from '@dip-ledger/contracts';

const day = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  hour: '2-digit',
  minute: '2-digit',
});
export const dayText = (iso: string | null) => (iso ? day.format(new Date(iso)) : '–');
export const timeText = (iso: string) => `${dayText(iso)}, ${clock.format(new Date(iso))}`;
/** Something that ends at midnight still works on the day before. */
export const lastDayText = (iso: string | null) =>
  iso ? day.format(new Date(Date.parse(iso) - 1)) : 'No end';
export const naira = (kobo: string) => `₦${formatNaira(BigInt(kobo))}`;
/** "2027-01" as January 2027. */
export const monthText = (month: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
/** 750 is 7.5%. */
export const percent = (bp: number) => `${Math.floor(bp / 100)}${decimals(bp % 100)}%`;
const decimals = (rest: number) =>
  rest === 0 ? '' : `.${String(rest).padStart(2, '0').replace(/0$/, '')}`;
/** "7.5" as 750; null when it is no rate. */
export function basisPoints(text: string): number | null {
  const [, whole, part = ''] = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim()) ?? [];
  return whole === undefined ? null : Number(whole) * 100 + Number(part.padEnd(2, '0'));
}

const STATUS: Record<string, { name: string; look: string }> = {
  trialing: { name: 'On trial', look: 'open' },
  active: { name: 'Active', look: 'closed' },
  past_due: { name: 'Payment missed', look: 'wait' },
  read_only: { name: 'Read-only', look: 'back' },
  cancelled: { name: 'Cancelled', look: '' },
  suspended: { name: 'Suspended', look: 'back' },
};
export const STATUSES = Object.entries(STATUS).map(([key, { name }]) => ({ key, name }));
export const statusOf = (key: string) => STATUS[key] ?? { name: key, look: '' };
export const verificationOf = (key: keyof typeof VERIFICATION_NAMES) => ({
  name: VERIFICATION_NAMES[key],
  look: { unverified: '', pending: 'wait', verified: 'closed', rejected: 'back' }[key],
});

const ACTIONS: Record<string, string> = {
  'admin.sign_in': 'Signed in',
  'admin.sign_in_with_recovery_code': 'Signed in with a recovery code',
  'admin.new_recovery_codes': 'Made new recovery codes',
  'admin.password_changed': 'Changed their password',
  'admin.add': 'Admin added on the server',
  'admin.reset': 'Admin reset on the server',
  'admin.remove': 'Admin removed on the server',
  'tenant.trial_extended': 'Extended the trial',
  'tenant.coupon_applied': 'Applied a coupon',
  'tenant.transfer_received': 'Noted a bank transfer',
  'tenant.suspended': 'Suspended the business',
  'tenant.reactivated': 'Ended the suspension',
  'tenant.licence_opened': 'Opened a licence',
  'tenant.licence_verified': 'Verified a licence',
  'tenant.licence_rejected': 'Rejected a licence',
  'tenant.support_entered': 'Went into the back office',
  'tenant.override_added': 'Added an override',
  'tenant.override_ended': 'Ended an override',
  'contacts.exported': 'Made a file of contacts',
  'plan.created': 'Added a plan',
  'plan.updated': 'Changed a plan',
  'plan.reordered': 'Changed the order of the plans',
  'plan.version': 'Made a new version of a plan',
  'plan.moved': 'Moved businesses to another plan',
  'addon.created': 'Added an add-on',
  'addon.updated': 'Changed an add-on',
  'addon.reordered': 'Changed the order of the add-ons',
  'addon.version': 'Made a new version of an add-on',
  'ai_cap.changed': 'Changed the platform’s AI cap',
  'announcement.published': 'Published an announcement',
  'announcement.stopped': 'Stopped an announcement',
  'privacy_request.added': 'Wrote down a request about personal data',
  'privacy_request.answered': 'Answered a request about personal data',
  'coupon.created': 'Added a coupon',
  'coupon.ended': 'Ended a coupon',
  'settings.trial_days': 'Changed the length of the trial',
  'settings.company': 'Changed the company details',
  'settings.paystack': 'Changed the payment settings',
  'settings.paystack_back': 'Went back to the payment settings before',
  'settings.email': 'Changed the email settings',
  'settings.email_back': 'Went back to the email settings before',
  'settings.vat_rate': 'Added a VAT rate',
  'settings.min_app_version': 'Set the lowest app version',
};
export const actionText = (entry: Pick<PlatformLogEntry, 'action'>) =>
  ACTIONS[entry.action] ?? entry.action;
/** What an entry says it changed to, in a few words. */
export function changeText({ after }: Pick<PlatformLogEntry, 'after'>): string {
  if (!after || typeof after !== 'object') return '';
  return Object.entries(after)
    .filter(([, value]) => value !== null && value !== '')
    .map(([key, value]) => {
      const name = key.replaceAll('_', ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
      const shown = typeof value === 'object' ? JSON.stringify(value) : String(value);
      if (key === 'rateBp') return `rate: ${percent(Number(value))}`;
      if (key.endsWith('Kobo')) return `amount: ${naira(shown)}`;
      if (/^\d{4}-\d\d-\d\dT/.test(shown)) return `${name.toLowerCase()}: ${timeText(shown)}`;
      return `${name.toLowerCase()}: ${shown}`;
    })
    .join('; ');
}

/** ONB-02: shown on a trial, for a person to judge. */
export const trialsBefore = (count: number): string =>
  `This owner had ${count} ${count === 1 ? 'trial' : 'trials'} before`;
