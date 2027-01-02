import { DAY_MS, lagosDate } from './billing.js';

/** NFR-08: what a person can ask about their personal data, and the days in which Dip Ledger answers. */
export const PRIVACY_REQUEST_KINDS = {
  copy: 'A copy of their data',
  correct: 'Correct their data',
  erase: 'Remove their data',
  stop: 'Stop a use of their data',
  complaint: 'A complaint',
  other: 'Something else',
} as const;
export type PrivacyRequestKind = keyof typeof PRIVACY_REQUEST_KINDS;

export const PRIVACY_REQUEST_DAYS = 30;

/** The last day to answer a request that came in on this day; both as YYYY-MM-DD. */
export const privacyRequestDue = (receivedOn: string): string =>
  new Date(Date.parse(receivedOn) + PRIVACY_REQUEST_DAYS * DAY_MS).toISOString().slice(0, 10);

/** Days until it is due, counted in Lagos: 0 is today, below 0 is late. */
export const privacyRequestDaysLeft = (dueOn: string, now: Date): number =>
  (Date.parse(dueOn) - Date.parse(lagosDate(now))) / DAY_MS;
