// EVERY SEARCH AND AI CRAWLER, NOT ONLY GOOGLE (CVL-461 S48, behind seo_log_bots, default off).
//
// S29 kept the requests that claimed to be one of Google's crawlers. With the flag on, an upload also keeps the
// requests that claim to be Bing's crawler or one of the AI vendors' (BOTS below), and checks each claim the way its
// vendor documents it:
//
//   dns    reverse lookup into the vendor's domain, then a forward lookup that must return the same address
// [removed when published: a note that named a real site or a private business detail]
//   list   the address is in the list the vendor publishes (OpenAI, Perplexity), read 2026-10-24
//   none   the vendor publishes nothing we can read (Anthropic's list sits behind a browser check), so the claim stays
//          'unverified', never 'verified' and never 'fake'
//
// The three answers mean what they mean in seo-logs-verify.mjs: 'fake' is a claim we found out to be false (a public
// address the vendor's list or DNS says is not theirs), 'unverified' is one we could not settle (a private address,
// a lookup that failed, a list we could not read). A front in the file (a CDN or proxy) still turns 'fake' into
// 'unverified' for every family (aggregate below).
//
// THE LISTS ARE FETCHED, NEVER PER REQUEST: once per process and list, with a timeout and a size cap, kept for a day;
// a list that could not be read is retried after 10 minutes, and its family is 'unverified' meanwhile.
// No client address is cached or stored: the lists are the vendors' addresses, not the owner's visitors'.

import net from 'node:net';
import { googleFamily } from './seo-logs-parse.mjs';
import { BING_DOMAINS, GOOGLE_DOMAINS, VERIFY_LIMITS, canonicalIp, isPublicIp, verifyDnsIps } from './seo-logs-verify.mjs';

export const LOG_BOTS_FLAG = 'seo_log_bots';

/** Each family the upload keeps: its name in the room, its user-agent token and how its claim is checked. */
export const BOTS = Object.freeze({
  googlebot: { label: 'Googlebot', search: true, dns: GOOGLE_DOMAINS },
  'google-other': { label: 'Other Google crawlers', dns: GOOGLE_DOMAINS },
  bingbot: { label: 'Bingbot', search: true, agent: /\bbingbot\b/i, dns: BING_DOMAINS },
  gptbot: { label: 'GPTBot (OpenAI)', agent: /\bGPTBot\b/i, list: 'https://openai.com/gptbot.json' },
  'oai-searchbot': { label: 'OAI-SearchBot (OpenAI)', agent: /\bOAI-SearchBot\b/i, list: 'https://openai.com/searchbot.json' },
  'chatgpt-user': { label: 'ChatGPT-User (OpenAI)', agent: /\bChatGPT-User\b/i, list: 'https://openai.com/chatgpt-user.json' },
  perplexitybot: { label: 'PerplexityBot', agent: /\bPerplexityBot\b/i, list: 'https://www.perplexity.ai/perplexitybot.json' },
  'perplexity-user': { label: 'Perplexity-User', agent: /\bPerplexity-User\b/i, list: 'https://www.perplexity.ai/perplexity-user.json' },
  claudebot: { label: 'ClaudeBot (Anthropic)', agent: /\b(?:ClaudeBot|Claude-User|Claude-SearchBot)\b/i },
});

/** Which crawler a request claims to be — a claim, checked by verifyBots. Google's own first, as S29 reads it. */
export function botFamily(agent) {
  const google = googleFamily(agent);
  if (google || typeof agent !== 'string') return google;
  for (const [family, bot] of Object.entries(BOTS)) if (bot.agent?.test(agent)) return family;
  return null;
}

export const LIST_LIMITS = Object.freeze({ timeoutMs: 5_000, maxBytes: 1_000_000, ttlMs: 86_400_000, retryMs: 600_000 });
/** The widest prefix a vendor list may name. A /0 would match every address and verify every claim, so a list
 *  entry wider than this is dropped, never widened into "everyone". */
const MIN_PREFIX = Object.freeze({ ipv4: 16, ipv6: 32 });
const lists = new Map(); // url -> { at, ttl, block: BlockList | null }
const reading = new Map(); // url -> the fetch in flight, so concurrent uploads share one

/** The body, read with the cap enforced while it streams: past maxBytes the read stops and the list is refused. */
async function cappedText(res, maxBytes) {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The vendor's published prefixes as a BlockList, or null when the list could not be read or holds none. */
async function readList(url, fetchImpl, limits) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(limits.timeoutMs), redirect: 'error' });
    if (!res.ok) return null;
    const text = await cappedText(res, limits.maxBytes);
    if (text === null) return null;
    const block = new net.BlockList();
    let n = 0;
    for (const p of JSON.parse(text)?.prefixes ?? []) {
      const m = /^([^/]+)\/(\d{1,3})$/.exec(String(p?.ipv4Prefix ?? p?.ipv6Prefix ?? ''));
      const type = m && (net.isIPv4(m[1]) ? 'ipv4' : net.isIPv6(m[1]) ? 'ipv6' : null);
      const prefix = m ? Number(m[2]) : NaN;
      if (!type || prefix < MIN_PREFIX[type] || prefix > (type === 'ipv4' ? 32 : 128)) continue;
      const address = m[1];
      block.addSubnet(address, prefix, type);
      n += 1;
    }
    return n > 0 ? block : null;
  } catch {
    return null;
  }
}

// ponytail: per-process cache; a shared one only if many instances each fetching once a day ever matters.
async function listOf(url, { fetchImpl = fetch, now = Date.now, limits = LIST_LIMITS } = {}) {
  const hit = lists.get(url);
  if (hit && now() - hit.at < hit.ttl) return hit.block;
  if (!reading.has(url)) {
    reading.set(url, readList(url, fetchImpl, limits).then((block) => {
      lists.set(url, { at: now(), ttl: block ? limits.ttlMs : limits.retryMs, block });
      reading.delete(url);
      return block;
    }));
  }
  return reading.get(url);
}

/** Test seam: forget every list read so far. */
export const forgetLists = () => { lists.clear(); reading.clear(); };

function listVerdict(raw, block) {
  const ip = canonicalIp(raw);
  if (!ip || !isPublicIp(ip) || !block) return 'unverified';
  return block.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4') ? 'verified' : 'fake';
}

/**
 * Every (address, family) claim in the upload, checked once. Answers (address, family) -> verdict.
 * `byAddress` is address -> Map("day\tfamily\tstatus\turl" -> hits), as seo-logs.mjs counts it.
 */
export async function verifyBots(byAddress, { resolver, verifyLimits, lists: listOpts } = {}) {
  const claims = new Map(); // family -> Set(address)
  // One DNS pass per vendor domain set (Google's two families share one), each under seo-logs-verify's own bounds,
  // its addresses in the upload's order, as S29 queued them.
  const byDomains = new Map();
  for (const [address, counts] of byAddress) {
    for (const key of counts.keys()) {
      const family = key.split('\t')[1];
      if (!claims.has(family)) claims.set(family, new Set());
      claims.get(family).add(address);
      const { dns } = BOTS[family];
      if (!dns) continue;
      if (!byDomains.has(dns)) byDomains.set(dns, new Set());
      byDomains.get(dns).add(address);
    }
  }
  // ONE DNS BUDGET PER UPLOAD, whatever the vendors: the sets run one after the other on what the ones before left of
  // seo-logs-verify's address cap and time budget (Google's first, as S29 queued them alone).
  const total = { ...VERIFY_LIMITS, ...(verifyLimits ?? {}) };
  const started = Date.now();
  let ipsLeft = total.maxIps;
  const dnsAnswers = new Map();
  for (const [domains, addresses] of byDomains) {
    const limits = { ...total, maxIps: ipsLeft, budgetMs: Math.max(0, total.budgetMs - (Date.now() - started)) };
    dnsAnswers.set(domains, await verifyDnsIps(addresses, { domains, resolver, limits }));
    ipsLeft = Math.max(0, ipsLeft - addresses.size);
  }
  const verdicts = new Map();
  for (const [family, addresses] of claims) {
    const bot = BOTS[family];
    const block = bot.list ? await listOf(bot.list, listOpts) : null;
    for (const a of addresses) {
      verdicts.set(`${a}\t${family}`, bot.dns ? dnsAnswers.get(bot.dns).get(a) ?? 'unverified' : bot.list ? listVerdict(a, block) : 'unverified');
    }
  }
  for (const answers of dnsAnswers.values()) answers.clear();
  return verdicts;
}

/**
 * Verify, collapse to the stored shape, and drop every address (moved here from seo-logs.mjs with S48).
 *
 * A FRONT IN THE FILE IS A FACT ABOUT THE WHOLE FILE. When any address sent both a crawler's requests and ordinary
 * ones (`shared`), something in front of the server is being logged in place of the callers — and a CDN has many
 * addresses, not all of which happened to carry an ordinary request in this file. So in such an upload a 'fake' answer
 * means only "the log's address is not the vendor's", and is stored as 'unverified': calling Google's requests through
 * a CDN "not Google" would be a finding about the CDN reported as one about Google. A confirmed request stays
 * 'verified'.
 */
export async function aggregate(byAddress, shared, opts = {}) {
  const verdicts = await verifyBots(byAddress, opts);
  const frontInFile = shared.size > 0;
  const rows = new Map();
  for (const [address, counts] of byAddress) {
    for (const [key, n] of counts) {
      const [day, family, status, url] = key.split('\t');
      const answer = verdicts.get(`${address}\t${family}`) ?? 'unverified';
      const verification = answer === 'fake' && frontInFile ? 'unverified' : answer;
      // Per-URL only for what the vendor's method confirmed (migration 0179).
      const stored = `${day}\t${family}\t${verification}\t${status}\t${verification === 'verified' ? url : '*'}`;
      rows.set(stored, (rows.get(stored) ?? 0) + n);
    }
  }
  byAddress.clear();
  verdicts.clear();
  return rows;
}
