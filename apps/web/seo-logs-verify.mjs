// IS IT REALLY GOOGLE? (SEO S29) — Google's own method, and three answers.
//
// Anyone can put "Googlebot" in a user agent, and plenty of scrapers do. Google
// documents how to tell (verifying-googlebot, read 2026-10-01):
//
//   1. Run a reverse DNS lookup on the accessing IP address from your logs.
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
//   3. Run a forward DNS lookup on the domain name retrieved in step 1.
//   4. Verify that it's the same as the original accessing IP address.
//
// Step 4 is the one that matters: anybody can publish a reverse record naming
// [removed when published: a note that named a real site or a private business detail]
// resolve back to it.
//
// [removed when published: a note that named a real site or a private business detail]
// the reverse domain of every Google Cloud customer's machine
// [removed when published: a note that named a real site or a private business detail]
// the whole domain would verify anyone who rents a VM. The page's own hostname
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
// whole, as the page says: nothing outside Google reverses into either.
//
// THREE ANSWERS, NEVER TWO:
//   verified    steps 1-4 passed
//   fake        DNS answered, and the answer was "not Google": no reverse name
//               at all, a name outside Google's domains, or a Google name that
//               does not resolve back to this address
//   unverified  we could not find out — a lookup that timed out or failed on
//               our side, the time budget ran out first, the per-upload cap was
//               reached, or the address was a private one (a proxy or load
//               balancer in front of the server, which says nothing about who
//               was really asking)
// "Unverified" is never quietly promoted to either of the others: both are
// claims that we found out.
//
// THE ADDRESS IS USED HERE AND NOWHERE ELSE. The verdicts live in a Map that
// belongs to one upload and is dropped with it; no address is cached across
// uploads, logged, or handed to anything that stores.
//
// DNS IS NETWORK, SO IT IS BOUNDED: at most `concurrency` addresses in flight,
// each lookup cut off at `lookupTimeoutMs`, no new address started after
// `budgetMs`, and at most `maxIps` addresses per upload. A real access log has
// a few hundred of Google's addresses in a month; the cap is there so a crafted
// file cannot turn our resolver into somebody else's problem. The whole upload
// runs inside one serverless request, whose ceiling here is 300 s (the crawl
// stream already relies on 240 s of it, `STREAM_MAX_MS`), so the budget is a
// small, stated slice of that rather than a guess about it.

import { Resolver } from 'node:dns/promises';
import net from 'node:net';

export const VERIFY_LIMITS = Object.freeze({
  concurrency: 8,
  lookupTimeoutMs: 3_000,
  budgetMs: 20_000,
  maxIps: 2_000,
});

export const GOOGLE_DOMAINS = Object.freeze(['googlebot.com', 'google.com', 'gae.googleusercontent.com']);
/** CVL-461 S48: Bing documents the same method, with its own domain ("Verifying Bingbot"). */
export const BING_DOMAINS = Object.freeze(['search.msn.com']);

/* [removed when published: a note that named a real site or a private business detail]
 *  forward lookup and the domain test both take it without the root dot. */
function hostName(name) {
  return String(name ?? '').trim().toLowerCase().replace(/\.$/, '');
}

/** Step 2: a name in one of Google's domains — a suffix match on a label
 * [removed when published: a note that named a real site or a private business detail] */
export function isGoogleHostname(name, domains = GOOGLE_DOMAINS) {
  const host = hostName(name);
  return domains.some((d) => host === d || host.endsWith(`.${d}`));
}

/** One spelling per address, so a forward answer compares with the log's. */
export function canonicalIp(raw) {
  const text = String(raw ?? '').trim().toLowerCase();
  const family = net.isIP(text);
  if (family === 4) return text;
  if (family !== 6) return null;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (mapped && net.isIPv4(mapped[1])) return mapped[1];
  try {
    return new URL(`http://[${text}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
}

const NOT_PUBLIC = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
]) NOT_PUBLIC.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) {
  NOT_PUBLIC.addSubnet(address, prefix, 'ipv6');
}

/** An address on the public internet — the only kind Google crawls from. */
export function isPublicIp(raw) {
  const ip = canonicalIp(raw);
  if (!ip) return false;
  return !NOT_PUBLIC.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');
}

/** DNS said "no such name" or "no such record": an answer, not a failure. */
function isDefinitive(err) {
  return err?.code === 'ENOTFOUND' || err?.code === 'ENODATA';
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('dns lookup timed out'), { code: 'ETIMEOUT' })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function verifyOne(raw, resolver, limits, domains) {
  const ip = canonicalIp(raw);
  if (!ip || !isPublicIp(ip)) return 'unverified';
  let names;
  try {
    names = await withTimeout(resolver.reverse(ip), limits.lookupTimeoutMs);
  } catch (err) {
    return isDefinitive(err) ? 'fake' : 'unverified';
  }
  const candidates = (Array.isArray(names) ? names : []).map(hostName).filter((n) => isGoogleHostname(n, domains));
  if (candidates.length === 0) return 'fake';
  let unsure = false;
  // A handful at most: an address with dozens of reverse names is not one of
  // Google's, and each name costs a lookup.
  for (const host of candidates.slice(0, 4)) {
    try {
      const lookup = net.isIPv6(ip) ? resolver.resolve6(host) : resolver.resolve4(host);
      const addresses = await withTimeout(lookup, limits.lookupTimeoutMs);
      if ((Array.isArray(addresses) ? addresses : []).some((a) => canonicalIp(a) === ip)) return 'verified';
    } catch (err) {
      if (!isDefinitive(err)) unsure = true;
    }
  }
  return unsure ? 'unverified' : 'fake';
}

/** The machine's resolver, with its own timeout, one try per lookup. */
export function systemResolver(timeoutMs = VERIFY_LIMITS.lookupTimeoutMs) {
  const resolver = new Resolver({ timeout: timeoutMs, tries: 1 });
  return {
    reverse: (ip) => resolver.reverse(ip),
    resolve4: (host) => resolver.resolve4(host),
    resolve6: (host) => resolver.resolve6(host),
  };
}

/**
 * Verify every address once. Answers a Map from each address AS GIVEN to
 * 'verified' | 'unverified' | 'fake'. Every address starts unverified and only
 * a completed lookup moves it.
 *
 * @param {Iterable<string>} ips
 * @param {{ resolver?: object, limits?: object, now?: () => number }} [opts]
 */
export async function verifyGoogleIps(ips, opts = {}) {
  return verifyDnsIps(ips, { ...opts, domains: GOOGLE_DOMAINS });
}

/** The same method for any vendor that documents it (Bing, S48): `opts.domains` are the vendor's reverse domains. */
export async function verifyDnsIps(ips, opts) {
  const domains = opts.domains;
  const limits = { ...VERIFY_LIMITS, ...(opts.limits ?? {}) };
  const resolver = opts.resolver ?? systemResolver(limits.lookupTimeoutMs);
  const now = opts.now ?? Date.now;
  const verdicts = new Map();
  const queue = [];
  for (const ip of ips) {
    if (verdicts.has(ip)) continue;
    verdicts.set(ip, 'unverified');
    if (queue.length < limits.maxIps) queue.push(ip);
  }
  const deadline = now() + limits.budgetMs;
  let next = 0;
  const worker = async () => {
    while (next < queue.length) {
      const ip = queue[next];
      next += 1;
      if (now() >= deadline) continue;
      verdicts.set(ip, await verifyOne(ip, resolver, limits, domains));
    }
  };
  const workers = Math.max(1, Math.min(limits.concurrency, queue.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return verdicts;
}
