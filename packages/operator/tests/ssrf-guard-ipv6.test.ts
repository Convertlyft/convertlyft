import { describe, expect, it } from 'vitest';
import { isBlockedHostname } from '../src/ssrf-guard';

/**
 * IPv6 prefixes that carry or stand for an address a server-side fetch must
 * never reach. 6to4 embeds a v4 address in bits 16-47; Teredo, the local-use
 * NAT64 prefix, site-local and the discard prefix have no public destination
 * a crawl needs, so they are refused outright.
 */
describe('isBlockedHostname — IPv6 tunnels and leftover prefixes', () => {
  it.each([
    ['2002:7f00:0001::', '6to4 of 127.0.0.1'],
    ['[2002:a9fe:a9fe::1]', '6to4 of 169.254.169.254 (metadata)'],
    ['2002:c0a8:0101:1::1', '6to4 of 192.168.1.1'],
    ['2002:0a00:0001::', '6to4 of 10.0.0.1'],
    ['2001:0:4136:e378:8000:63bf:80ff:fffe', 'Teredo (client 127.0.0.1)'],
    ['2001:0000:4136:e378:8000:63bf:3fff:fdd2', 'Teredo (public client) — refused outright'],
    ['fec0::1', 'site-local fec0::/10'],
    ['feff:ffff::1', 'the top of fec0::/10'],
    ['64:ff9b:1::a00:1', 'local-use NAT64 64:ff9b:1::/48'],
    ['64:ff9b:1:ffff::808:808', 'local-use NAT64, any v4'],
    ['100::1', 'discard 100::/64'],
    ['100::ffff:ffff:ffff:ffff', 'the top of 100::/64'],
  ])('blocks %s (%s)', (host) => {
    expect(isBlockedHostname(host)).toBe(true);
  });

  it.each([
    ['2002:0808:0808::1', '6to4 of a public v4'],
    ['2001:db9::1', 'outside Teredo /32'],
    ['2001:4860:4860::8888', 'a public v6'],
    ['100:0:0:1::1', 'outside 100::/64'],
    ['64:ff9b::808:808', 'well-known NAT64 of a public v4'],
  ])('allows %s (%s)', (host) => {
    expect(isBlockedHostname(host)).toBe(false);
  });
});

describe('isBlockedHostname — spellings the 2026-10-15 audit named', () => {
  it.each([
    ['localhost.', 'trailing dot is the same name'],
    ['metadata.google.internal.', 'trailing dot on a blocked suffix'],
    ['::ffff:010.0.0.1', 'embedded v4 is decimal: 010 is 10, not octal 8'],
  ])('blocks %s (%s)', (host) => {
    expect(isBlockedHostname(host)).toBe(true);
  });
});
