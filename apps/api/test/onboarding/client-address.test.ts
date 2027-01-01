// ONB-01: whose request it is. Only our own proxy's X-Forwarded-For counts.
import { afterEach, describe, expect, it } from 'vitest';
import { clientAddress, connectionOf, trustedProxies } from '../../src/common/client-address.js';

const before = process.env.TRUSTED_PROXIES;
afterEach(() => {
  process.env.TRUSTED_PROXIES = before;
});
const from = (remoteAddress: string, forwarded?: string, proxies = '10.0.1.0/24') => {
  process.env.TRUSTED_PROXIES = proxies;
  return clientAddress({
    socket: { remoteAddress },
    headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
  } as never);
};

describe('the address of a caller', () => {
  it('ONB-01 a header typed by the caller does not count', () => {
    expect(from('197.210.1.2', '8.8.8.8')).toBe('197.210.1.2');
    expect(from('197.210.1.2', '8.8.8.8', '')).toBe('197.210.1.2');
    // Through our proxy, which adds the real one at the end.
    expect(from('10.0.1.7', '8.8.8.8, 197.210.1.2')).toBe('197.210.1.2');
    expect(from('10.0.1.7', '10.0.1.9, 8.8.8.8, 197.210.1.2')).toBe('197.210.1.2');
  });
  it('ONB-01 takes the address our proxy gives, through more than one proxy of ours', () => {
    expect(from('::ffff:10.0.1.7', '197.210.1.2')).toBe('197.210.1.2');
    expect(from('10.0.1.7', '197.210.1.2, 10.0.1.8')).toBe('197.210.1.2');
    expect(from('10.0.1.7', '2c0f:f248::1')).toBe('2c0f:f248::1');
  });
  it('ONB-01 a header that is missing or no address leaves the one of the connection', () => {
    expect(from('10.0.1.7')).toBe('10.0.1.7');
    expect(from('10.0.1.7', 'unknown')).toBe('10.0.1.7');
  });
  it('ONB-01 an IPv6 customer is one customer, whatever address they take in their /64', () => {
    expect(connectionOf('2c0f:f248:1:2:3:4:5:6')).toBe(connectionOf('2C0F:F248:0001:2::9'));
    expect(connectionOf('2c0f:f248:1:2::1')).not.toBe(connectionOf('2c0f:f248:1:3::1'));
    expect(connectionOf('::1')).toBe('0:0:0:0::/64');
    expect(connectionOf('197.210.1.2')).toBe('197.210.1.2');
  });
  it('ONB-01 a wrong TRUSTED_PROXIES is refused, not ignored', () => {
    for (const wrong of ['traefik', '10.0.1.0/33', '10.0.1.0/', '10.0.1.0/24/1'])
      expect(() => trustedProxies(wrong)).toThrow('TRUSTED_PROXIES');
  });
});
