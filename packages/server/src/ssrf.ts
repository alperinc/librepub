/**
 * Outbound HTTP for the server-side AI provider. The URL comes from the
 * operator's configuration, but the guard still refuses non-HTTP schemes,
 * credentials in URLs, redirects and — unless explicitly allowed —
 * addresses on loopback, private, link-local or metadata networks.
 *
 * Limitation: the address is checked before the request; a hostile DNS
 * server could answer differently for the connection itself (rebinding).
 * Operators should configure providers by name they control or by address.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export class BlockedAddressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockedAddressError';
  }
}

function v4ToInt(ip: string): number {
  return ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}

const V4_BLOCKS: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

/** Loopback, private, link-local, CGNAT, documentation, multicast and reserved addresses. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const n = v4ToInt(ip);
    return V4_BLOCKS.some(([base, bits]) => (n & (bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0)) >>> 0 === v4ToInt(base));
  }
  if (isIP(ip) === 6) {
    const a = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (mapped) return isPrivateAddress(mapped[1]);
    return a === '::' || a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || /^ff/.test(a);
  }
  return true; // not an address at all: refuse
}

export type Lookup = (host: string) => Promise<{ address: string }[]>;

export function guardedFetch(opts: { allowPrivate?: boolean; lookup?: Lookup; fetch?: typeof fetch } = {}): typeof fetch {
  const lookup: Lookup = opts.lookup ?? ((host) => dnsLookup(host, { all: true, verbatim: true }));
  const inner = opts.fetch ?? globalThis.fetch;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BlockedAddressError(`Refused ${url.protocol} URL`);
    if (url.username || url.password) throw new BlockedAddressError('Refused a URL with credentials');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = isIP(host) ? [{ address: host }] : await lookup(host);
    if (!addresses.length) throw new BlockedAddressError(`Could not resolve ${host}`);
    if (!opts.allowPrivate && addresses.some((a) => isPrivateAddress(a.address))) throw new BlockedAddressError(`Refused to connect to a private address for ${host}`);
    return inner(url, { ...init, redirect: 'error' });
  }) as typeof fetch;
}
