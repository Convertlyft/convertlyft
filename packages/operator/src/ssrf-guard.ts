/**
 * The one place that decides whether an address is somewhere we are willing to
 * send a server-side fetch (CVL-25 security batch, H1).
 *
 * [removed when published: a note that named a real site or a private business detail]
 * SUPABASE_SERVICE_ROLE_KEY for every tenant, photographs whatever `site_url`
 * says, and uploads the render into that tenant's own bucket prefix — which
 * /api/reports/heatmap then signs back to them. An owner who could point
 * `site_url` at the cron host's loopback or at the cloud metadata service
 * would be reading our credentials out of their own dashboard.
 *
 * TWO CHECKS, AND BOTH ARE LOAD-BEARING:
 *  1. `isBlockedHostname` at the STORE boundary (lib/site-url), so a private
 *     literal is never written down. Address literals come in more spellings
 *     than the dotted-decimal one — octal (0177.0.0.1), hex (0x7f000001), the
 *     short forms (127.1), and the IPv6 wrappers (::ffff:127.0.0.1) all name
 *     loopback — so parsing follows inet_aton rather than a regexp.
 *  2. `navigationVerdict` at FETCH time, per navigation. `page.goto` follows
 *     redirects, so a perfectly public site_url that 302s to 127.0.0.1 defeats
 *     a write-time check on its own; and a public NAME can simply resolve to a
 *     private address. Every hop is resolved and re-judged on its own terms.
 *
 * Nothing here reaches the network by itself: the resolver is a parameter, so
 * the decision is testable without DNS.
 */

import { captureSignalThrottled } from '../../db/src/server-errors';

/**
 * Spine PR4: a fetch refused for an internal address is a security signal (5 in 15 min pages,
 * ops-alerts-checks.ts). The class only: the host is customer data and never leaves (R21).
 */
export function refusedSignal(): void {
  captureSignalThrottled('guard', 'ssrf.refused', {}, { warning: true });
}

/** The pure literal checks live in ssrf-hostname.ts (no imports, so a browser bundle can reach them); re-exported here. */
import { isBlockedHostname, parseIpv4 } from './ssrf-hostname';
export { isBlockedHostname, isBlockedIpv4, isBlockedIpv6, parseIpv4, parseIpv6 } from './ssrf-hostname';

/** `unresolved`: the name has no address right now — not a refusal, so a caller may ask again later (CVL-620). */
export type NavigationVerdict = { allow: true } | { allow: false; reason: string; unresolved?: true };

/** Resolve a hostname to its A/AAAA addresses. Injected in tests. */
export type AddressLookup = (hostname: string) => Promise<string[]>;

const systemLookup: AddressLookup = async (hostname) => {
  // Imported lazily so the pure half of this module stays free of node:dns.
  const { lookup } = await import('node:dns/promises');
  const records = await lookup(hostname, { all: true });
  return records.map((record) => record.address);
};

/**
 * The per-navigation decision the capture asks before every hop, including the
 * ones a redirect chose. Literals are judged directly; names are RESOLVED and
 * every address they answer with is judged, because one private answer is
 * enough to reach the cron host's loopback.
 */
export async function navigationVerdict(
  rawUrl: string,
  lookup: AddressLookup = systemLookup,
): Promise<NavigationVerdict> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { allow: false, reason: `not a URL: ${rawUrl.slice(0, 120)}` };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { allow: false, reason: `scheme ${url.protocol} is not fetchable` };
  }
  const host = url.hostname;
  if (isBlockedHostname(host)) {
    refusedSignal();
    return { allow: false, reason: `${host} is not a public address (loopback/private/link-local)` };
  }
  // A literal that survived the check above needs no resolution.
  if (parseIpv4(host.replace(/^\[/, '').replace(/\]$/, '')) || host.startsWith('[')) {
    return { allow: true };
  }
  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch (cause) {
    return { allow: false, reason: `${host} does not resolve (${String(cause)})`, unresolved: true };
  }
  if (addresses.length === 0) {
    return { allow: false, reason: `${host} resolves to no address`, unresolved: true };
  }
  for (const address of addresses) {
    if (isBlockedHostname(address)) {
      refusedSignal();
      return { allow: false, reason: `${host} resolves to the private address ${address}` };
    }
  }
  return { allow: true };
}
