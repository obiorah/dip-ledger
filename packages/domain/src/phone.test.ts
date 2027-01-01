import { describe, expect, it } from 'vitest';
import { callLink, readPhone, showPhone, whatsAppLink } from './phone.js';

describe('ONB-01 phone numbers', () => {
  it('ONB-01 reads a Nigerian number however it is typed', () => {
    for (const typed of [
      '08031234567',
      '0803 123 4567',
      '0803-123-4567',
      '+2348031234567',
      '+234 803 123 4567',
      '+234 (0) 803 123 4567',
      '+234 0803 123 4567',
      '00234 803 123 4567',
      '234 803 123 4567',
    ])
      expect([typed, readPhone(typed)]).toEqual([typed, '+2348031234567']);
    expect(readPhone('0911 234 5678')).toBe('+2349112345678');
    expect(readPhone('01 234 5678')).toBe('+23412345678');
  });

  it('ONB-01 reads another country’s number when it has its +', () => {
    expect(readPhone('+44 7911 123456')).toBe('+447911123456');
    expect(readPhone('+1 (415) 555-0100')).toBe('+14155550100');
  });

  it('ONB-01 does not guess', () => {
    for (const typed of [
      '',
      'call me',
      '0803 123 456',
      '0803 123 45678',
      '803 123 4567',
      '7911 123456',
      '+234 803 123 456',
      '+0 803 123 4567',
      '+44 12',
      '0803 123 4567 or 0805 123 4567',
      '0803 123 4567 / 8',
    ])
      expect([typed, readPhone(typed)]).toEqual([typed, null]);
  });

  it('ONB-01 shows it as people write it, and an unread one as typed', () => {
    expect(showPhone('+2348031234567')).toBe('0803 123 4567');
    expect(showPhone('+23412345678')).toBe('012345678');
    expect(showPhone('+447911123456')).toBe('+447911123456');
    expect(showPhone('0803 123')).toBe('0803 123');
  });

  it('ONB-01 what it shows can be read again', () => {
    for (const stored of ['+2348031234567', '+23412345678', '+447911123456'])
      expect(readPhone(showPhone(stored))).toBe(stored);
  });

  it('ADM-03 gives the links a Dip Ledger person presses', () => {
    expect(callLink('+2348031234567')).toBe('tel:+2348031234567');
    expect(whatsAppLink('+2348031234567')).toBe('https://wa.me/2348031234567');
  });
});
