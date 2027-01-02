import { expect, it } from 'vitest';
import { privacyRequestDaysLeft, privacyRequestDue } from './privacy-requests.js';

it('NFR-08 a request about personal data is due 30 days after it came in', () => {
  expect(privacyRequestDue('2027-01-02')).toBe('2027-02-01');
  expect(privacyRequestDue('2028-01-31')).toBe('2028-03-01');
});

it('NFR-08 counts the days that are left by the day in Lagos', () => {
  expect(privacyRequestDaysLeft('2027-02-01', new Date('2027-01-31T22:59:00Z'))).toBe(1);
  expect(privacyRequestDaysLeft('2027-02-01', new Date('2027-01-31T23:00:00Z'))).toBe(0);
  expect(privacyRequestDaysLeft('2027-02-01', new Date('2027-02-02T10:00:00Z'))).toBe(-1);
});
