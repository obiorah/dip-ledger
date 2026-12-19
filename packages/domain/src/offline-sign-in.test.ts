import { describe, expect, it } from 'vitest';
import { offlineSignInState } from './offline-sign-in.js';

const HOUR = 3_600_000;
const reachedAt = Date.UTC(2026, 11, 19, 8);
const contact = { reachedAt, seenAt: reachedAt };

describe('DEV-07 how long a device may check PINs itself', () => {
  it('DEV-07 allows 72 hours after the last contact, to the millisecond', () => {
    expect(offlineSignInState(contact, reachedAt)).toBe('allowed');
    expect(offlineSignInState(contact, reachedAt + 72 * HOUR)).toBe('allowed');
    expect(offlineSignInState(contact, reachedAt + 72 * HOUR + 1)).toBe('connection-needed');
  });

  it('DEV-07 needs a connection when no contact is known', () => {
    expect(offlineSignInState(null, reachedAt)).toBe('connection-needed');
  });

  it('DEV-07 a clock set back does not stretch the limit, a small correction is fine', () => {
    const seen = { reachedAt, seenAt: reachedAt + 70 * HOUR };
    expect(offlineSignInState(seen, reachedAt + 10 * HOUR)).toBe('clock-set-back');
    expect(offlineSignInState(seen, reachedAt + 70 * HOUR - 5 * 60_000)).toBe('allowed');
    expect(offlineSignInState(contact, reachedAt - HOUR)).toBe('clock-set-back');
  });
});
