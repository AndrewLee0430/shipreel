import { describe, expect, it } from 'vitest';

import type { Resolver } from './ssrf.js';
import { checkUrl, createUrlGuard, isBlockedAddress } from './ssrf.js';

const fakeDns =
  (table: Record<string, string[]>): Resolver =>
  (hostname) => {
    const hit = table[hostname];
    return hit === undefined ? Promise.reject(new Error('ENOTFOUND')) : Promise.resolve(hit);
  };

describe('isBlockedAddress', () => {
  it.each([
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '127.0.0.1',
    '0.0.0.0',
    '169.254.169.254',
    '100.100.100.200',
    '100.64.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd00:ec2::254',
    'fc00::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::10.0.0.1',
    'not-an-ip',
  ])('blocks %s', (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each([
    '93.184.216.34',
    '8.8.8.8',
    '172.32.0.1',
    '2606:4700:4700::1111',
    '::ffff:93.184.216.34',
  ])('allows public %s', (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });

  it('allows loopback only under the test policy, and never other private ranges', () => {
    const test = { allowLoopback: true };
    expect(isBlockedAddress('127.0.0.1', test)).toBe(false);
    expect(isBlockedAddress('::1', test)).toBe(false);
    expect(isBlockedAddress('10.0.0.1', test)).toBe(true);
    expect(isBlockedAddress('169.254.169.254', test)).toBe(true);
  });
});

describe('checkUrl', () => {
  const dns = fakeDns({
    'acme.example': ['93.184.216.34'],
    'internal.example': ['10.0.0.5'],
    'mixed.example': ['93.184.216.34', '192.168.0.10'],
    'metadata.example': ['169.254.169.254'],
    localhost: ['127.0.0.1'],
  });

  it('accepts a public https URL', async () => {
    const result = await checkUrl('https://acme.example/pricing', undefined, dns);
    expect(result.ok).toBe(true);
  });

  it.each([
    ['file:///etc/passwd', /scheme/],
    ['ftp://acme.example/x', /scheme/],
    ['javascript:alert(1)', /scheme/],
    ['https://user:pass@acme.example/', /credentials/],
    ['http://internal.example/', /private or reserved/],
    ['http://mixed.example/', /private or reserved/],
    ['http://metadata.example/latest/meta-data', /private or reserved/],
    ['http://169.254.169.254/latest/meta-data', /private or reserved/],
    ['http://[::1]:8080/', /private or reserved/],
    ['http://localhost:3000/', /private or reserved/],
    ['http://nowhere.example/', /could not resolve/],
    ['not a url', /not a valid URL/],
  ])('rejects %s', async (url, reason) => {
    const result = await checkUrl(url, undefined, dns);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(reason);
    }
  });

  it('caches lookups per origin in a guard', async () => {
    let lookups = 0;
    const guard = createUrlGuard(undefined, (host) => {
      lookups += 1;
      return dns(host);
    });
    await guard('https://acme.example/a.css');
    await guard('https://acme.example/b.js');
    await guard('https://internal.example/x');
    expect(lookups).toBe(2);
  });
});
