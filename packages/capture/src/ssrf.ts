import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

// ARCHITECTURE §10 SSRF guard: http/https only; resolve DNS, then block private, loopback,
// link-local and cloud-metadata ranges. Applied to the page URL and to every request the
// browser makes (redirects and subresources), see browser.ts.

/** Network policy. Production code always uses STRICT_POLICY; only tests serve fixtures on loopback. */
export interface NetworkPolicy {
  readonly allowLoopback: boolean;
}

export const STRICT_POLICY: NetworkPolicy = { allowLoopback: false };

const BLOCKED_V4: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8], // "this" network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT (also Alibaba metadata 100.100.100.200)
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, incl. cloud metadata 169.254.169.254
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
];

const BLOCKED_V6: readonly (readonly [string, number])[] = [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['100::', 64], // discard
  ['2001:db8::', 32], // documentation
  ['fc00::', 7], // unique local, incl. AWS metadata fd00:ec2::254
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
];

const blocked = new BlockList();
for (const [network, prefix] of BLOCKED_V4) {
  blocked.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of BLOCKED_V6) {
  blocked.addSubnet(network, prefix, 'ipv6');
}

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

/** The IPv4 address embedded in an IPv4-mapped (::ffff:a.b.c.d) or NAT64 (64:ff9b::a.b.c.d) address. */
function embeddedIpv4(address: string): string | undefined {
  const lower = address.toLowerCase();
  const dotted = /^(?:::ffff:|64:ff9b::)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (dotted?.[1] !== undefined) {
    return dotted[1];
  }
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex?.[1] !== undefined && hex[2] !== undefined) {
    const high = parseInt(hex[1], 16);
    const low = parseInt(hex[2], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  return undefined;
}

/** True when the IP address must not be contacted under the policy. Unparseable input is blocked. */
export function isBlockedAddress(address: string, policy: NetworkPolicy = STRICT_POLICY): boolean {
  const bare = address.replace(/^\[|\]$/g, '');
  const family = isIP(bare);
  if (family === 0) {
    return true;
  }
  const embedded = family === 6 ? embeddedIpv4(bare) : undefined;
  if (embedded !== undefined) {
    return isBlockedAddress(embedded, policy);
  }
  const type = family === 4 ? 'ipv4' : 'ipv6';
  if (policy.allowLoopback && loopback.check(bare, type)) {
    return false;
  }
  return blocked.check(bare, type);
}

export type Resolver = (hostname: string) => Promise<string[]>;

export const systemResolver: Resolver = async (hostname) => {
  const results = await lookup(hostname, { all: true, verbatim: true });
  return results.map((result) => result.address);
};

export type UrlCheck =
  | { readonly ok: true; readonly url: URL; readonly addresses: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/**
 * Checks a URL before anything connects to it: http/https only, no embedded credentials, and every
 * resolved address must be public. A host that resolves to any blocked address is rejected.
 */
export async function checkUrl(
  raw: string,
  policy: NetworkPolicy = STRICT_POLICY,
  resolve: Resolver = systemResolver,
): Promise<UrlCheck> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'not a valid URL' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: `scheme ${url.protocol} is not allowed` };
  }
  if (url.username !== '' || url.password !== '') {
    return { ok: false, reason: 'URLs with credentials are not allowed' };
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  if (isIP(host) !== 0) {
    addresses = [host];
  } else {
    try {
      addresses = await resolve(host);
    } catch {
      return { ok: false, reason: `could not resolve ${host}` };
    }
  }
  if (addresses.length === 0) {
    return { ok: false, reason: `could not resolve ${host}` };
  }
  const bad = addresses.find((address) => isBlockedAddress(address, policy));
  if (bad !== undefined) {
    return { ok: false, reason: `${host} resolves to a private or reserved address (${bad})` };
  }
  return { ok: true, url, addresses };
}

/** Caches per-host results for one capture, so every subresource does not trigger a DNS lookup. */
export function createUrlGuard(
  policy: NetworkPolicy = STRICT_POLICY,
  resolve: Resolver = systemResolver,
): (raw: string) => Promise<UrlCheck> {
  const cache = new Map<string, Promise<UrlCheck>>();
  return async (raw) => {
    let key: string;
    try {
      const url = new URL(raw);
      key = `${url.protocol}//${url.host}`;
    } catch {
      return { ok: false, reason: 'not a valid URL' };
    }
    let pending = cache.get(key);
    if (pending === undefined) {
      pending = checkUrl(key, policy, resolve);
      cache.set(key, pending);
    }
    const result = await pending;
    return result.ok ? { ...result, url: new URL(raw) } : result;
  };
}
