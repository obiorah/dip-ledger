import { BlockList, isIP, isIPv6 } from 'node:net';
import type { IncomingMessage } from 'node:http';

// ONB-01: whose request this is, for the limits per internet address. X-Forwarded-For counts only where our own
// proxy set it: anybody can type that header.

/** TRUSTED_PROXIES: the addresses (or ranges, as 10.0.1.0/24) our proxy calls the API from. Empty: no proxy. */
export function trustedProxies(value = process.env.TRUSTED_PROXIES ?? ''): BlockList {
  const list = new BlockList();
  for (const entry of value.split(/[\s,]+/).filter(Boolean)) {
    const [address = '', prefix, ...rest] = entry.split('/');
    const family = isIPv6(address) ? 'ipv6' : 'ipv4';
    const bits = prefix === undefined ? null : /^\d{1,3}$/.test(prefix) ? Number(prefix) : NaN;
    if (
      !isIP(address) ||
      rest.length > 0 ||
      (bits !== null && !(bits <= (family === 'ipv6' ? 128 : 32)))
    )
      throw new Error(
        `TRUSTED_PROXIES: "${entry}" is not an IP address or a range such as 10.0.1.0/24`,
      );
    if (bits === null) list.addAddress(address, family);
    else list.addSubnet(address, bits, family);
  }
  return list;
}

/** ::ffff:10.0.0.1 is how Node names an IPv4 caller on a socket that takes both. */
const plain = (address: string) => address.trim().replace(/^::ffff:(?=\d+\.)/i, '');
const within = (list: BlockList, address: string) =>
  list.check(address, isIPv6(address) ? 'ipv6' : 'ipv4');

let known: { value: string; list: BlockList } | null = null;

/** The address the request came from: the nearest one that is not our own proxy. */
export function clientAddress(request: Pick<IncomingMessage, 'socket' | 'headers'>): string {
  const value = process.env.TRUSTED_PROXIES ?? '';
  if (known?.value !== value) known = { value, list: trustedProxies(value) };
  let address = plain(request.socket.remoteAddress ?? '');
  const forwarded = [request.headers['x-forwarded-for'] ?? []].flat().join(',').split(',');
  // Each proxy adds the one that called it at the end, so what the caller typed stands further left.
  while (isIP(address) && within(known.list, address)) {
    const next = plain(forwarded.pop() ?? '');
    if (!isIP(next)) break;
    address = next;
  }
  return address;
}

/** What one customer has: an IPv6 connection gets a whole /64, and can change address within it at will. */
export function connectionOf(address: string): string {
  if (!isIPv6(address)) return address;
  const [head = '', tail] = address.toLowerCase().split('%')[0]!.split('::');
  const left = head.split(':').filter(Boolean);
  const right = (tail ?? '').split(':').filter(Boolean);
  const groups = [
    ...left,
    ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'),
    ...right,
  ];
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}
