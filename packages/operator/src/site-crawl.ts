import { cspAllowsBeacon } from './seo-connector-health';
import { navigationVerdict, type NavigationVerdict } from './ssrf-guard';
import { pinnedFetch } from './pinned-fetch';

/**
 * CVL-92 / SEO S4 seam 2 — the site pull the technical audit reads.
 *
 * tools/robots_match.py is deterministic and reads a file; this is the half
 * that touches the network. Splitting them that way is not tidiness: the
 * matcher's verdicts are the thing an owner is shown, and a verdict that
 * cannot be reproduced from a recorded document cannot be defended when they
 * ask why. So the network side records what it saw, and the decision side
 * only ever reads the recording.
 *
 * THE TRUST BOUNDARY IS HERE. The address is owner-typed and the host doing
 * the fetching holds the estate's database credentials, so every hop — the
 * first one and every redirect target — goes through lib/ssrf-guard, the same
 * rule the screenshot cron follows. A redirect is a new address chosen by
 * someone else.
 *
 * It never throws. A site that cannot be read comes back with no `robots`
 * block and a plain-words `unreachable`, which is the matcher's exit-2
 * "could not measure" path. An owner is told what we could not see; they are
 * never shown a clean audit we did not earn.
 */

/**
 * Googlebot Smartphone. Mobile-first is the index — a desktop fetch can
 * return different HTML, different headers and a different robots.txt behind
 * a CDN rule, and a finding derived from bytes Google never sees is a false
 * positive with a confident fix attached.
 */
export const GOOGLEBOT_SMARTPHONE_UA =
  'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/141.0.7390.54 Mobile Safari/537.36 ' +
  '(compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

/** Google reads this much of a robots.txt and no more (RFC 9309 §2.5). */
export const ROBOTS_MAX_BYTES = 500 * 1024;

/**
 * How much of a page's HTML is kept. Twice the ~2 MB window Google indexes,
 * deliberately: page_audit's BYT-01 answers "which head elements fall past the
 * cut", and storing exactly the window would make that check vacuous — it
 * could never see an element on the far side of its own boundary. Twice the
 * window leaves it something to find, and `bytes` carries the true length
 * regardless, so the size thresholds never read a capped number.
 */
export const PAGE_MAX_BYTES = 4 * 1024 * 1024;

/** One page must not be able to hold the nightly run open indefinitely. */
const FETCH_TIMEOUT_MS = 15_000;

/**
 * How many times the root is re-fetched when it carries a CSP. A nonce is
 * minted per response and has to match the nonce in that same response's HTML;
 * an edge cache serving yesterday's HTML with today's header breaks every
 * nonce'd script, and it breaks it INTERMITTENTLY — one fetch can land on a
 * consistent pair and miss it entirely. A site with no CSP is not sampled at
 * all: there is nothing there to fall out of step.
 */
export const CSP_SAMPLES = 5;

/** The sample size the robots verdict is validated against in GSC. */
export const CRAWL_URL_SAMPLE = 20;

/** Google follows five robots.txt redirects, then treats the file as absent. */
const ROBOTS_MAX_HOPS = 5;

/**
 * And about ten for a page (facts.md §1, RDR-01). The two are different
 * numbers and using the robots one for pages made RDR-01's own thresholds
 * unreachable: `>5 High` and `>=10 Critical` can never be emitted if the
 * crawler gives up at five, and the worst chains on a site were silently
 * downgraded to "could not be fetched".
 */
const PAGE_MAX_HOPS = 10;

export interface CrawlReply {
  status: number;
  body: string;
  headers: Record<string, string>;
}

export type CrawlFetch = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<CrawlReply>;

/** One fetched page, as page_audit.py and hreflang_graph.py read it. */
export interface CrawledPage {
  url: string;
  /** The final status after redirects. 0 when the address could not be read. */
  status: number;
  hops: number;
  /** The document's true length, even when `html` below is capped. */
  bytes: number;
  headers: Record<string, string>;
  html: string;
  /** Set when `html` is only the first PAGE_MAX_BYTES of a larger document. */
  truncated?: boolean;
  /** Set instead of a response when the address could not be read. */
  unreachable?: string;
  /**
   * The CVL pixel, when this page carries one, and whether the page's own
   * enforced CSP admits its ingest beacon. `allowed` is computed here rather
   * than in the audit script because lib/seo-connector-health already owns
   * that match and a second copy of it in Python would drift; the raw policy
   * is recorded beside it so the verdict stays reproducible from the document.
   */
  beacon?: { origin: string; allowed: boolean };
}

/**
 * One reading of a URL's content-security policy. Enforced and Report-Only are
 * kept apart because they are not the same thing: Report-Only blocks nothing,
 * and reporting it as a block is a false positive.
 */
export interface CspSample {
  csp: string | null;
  report_only: string | null;
  /** The nonce values this response's HTML actually uses. */
  nonces: string[];
}

export interface SiteCrawlDoc {
  meta: { pulled_at: string; evidence: 'measured'; site_url: string | null };
  robots?: { status: number; body: string; truncated: boolean };
  urls: string[];
  /**
   * Absent — never an empty array — when nothing was fetched. An empty list
   * would run the per-page checks over nothing and hand an owner a clean bill
   * of health; absent is the scripts' could-not-measure path.
   */
  pages?: CrawledPage[];
  /**
   * Repeat readings of the root, present only when the root carries a policy
   * at all. The URL they were taken from is `urls[0]`.
   */
  csp_samples?: CspSample[];
  /**
   * Why the sample is the size it is. A one-page audit reported without saying
   * it was one page reads like a whole-site verdict.
   */
  sample?: { size: number; source: 'sitemap' | 'root only' };
  /** Present only when there is no robots block, and says why in plain words. */
  unreachable?: string;
}

export interface SiteCrawlDeps {
  fetch: CrawlFetch;
  verdict: (url: string) => Promise<NavigationVerdict>;
  now: () => string;
}

const liveFetch: CrawlFetch = async (url, init) => {
  // SEC-03: pinnedFetch re-judges the address the socket connects to.
  const response = await pinnedFetch(url, {
    headers: init?.headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return { status: response.status, body: await response.text(), headers };
};

const defaults: SiteCrawlDeps = {
  fetch: liveFetch,
  verdict: (url) => navigationVerdict(url),
  now: () => new Date().toISOString(),
};

/** One guarded GET, following redirects and re-judging each target. */
async function guardedGet(
  url: string,
  deps: SiteCrawlDeps,
  maxHops: number = ROBOTS_MAX_HOPS,
): Promise<{ ok: true; reply: CrawlReply; hops: number } | { ok: false; reason: string }> {
  let current = url;
  for (let hop = 0; hop <= maxHops; hop++) {
    const allowed = await deps.verdict(current);
    if (!allowed.allow) return { ok: false, reason: allowed.reason };
    let reply: CrawlReply;
    try {
      reply = await deps.fetch(current, { headers: { 'user-agent': GOOGLEBOT_SMARTPHONE_UA } });
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    const redirecting = reply.status >= 300 && reply.status < 400;
    const location = redirecting ? reply.headers.location : undefined;
    // A 3xx with no Location is not a document. Returning it as `ok` handed
    // the matcher a redirect page's body to parse as rules, which produced a
    // blanket-block Critical out of an HTML stub.
    if (redirecting && !location) {
      return { ok: false, reason: `redirect status ${reply.status} with no Location header` };
    }
    if (!location) return { ok: true, reply, hops: hop };
    try {
      current = new URL(location, current).toString();
    } catch {
      return { ok: false, reason: `redirect to an address we cannot parse: ${location.slice(0, 120)}` };
    }
  }
  return { ok: false, reason: `more than ${maxHops} redirects — Google gives up around here too` };
}

/** `Sitemap:` lines, which are file-level and belong to no user-agent group. */
function sitemapsIn(body: string): string[] {
  return body
    .split('\n')
    .map((line) => line.split('#', 1)[0]!.trim())
    .filter((line) => /^sitemap\s*:/i.test(line))
    .map((line) => line.slice(line.indexOf(':') + 1).trim())
    .filter(Boolean);
}

// ponytail: a regex, not an XML parser. A sitemap's <loc> is a flat text node
// by schema, the only shape that matters is which element encloses it, and
// adding an XML dependency to read one tag would be the larger risk.
function locsIn(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]!);
}

function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * pixel's page list on purpose: the audit's question is what GOOGLE can reach,
 * and the sitemap is the site's own claim about that. Pages people visited
 * answer a different question.
 */
async function sampleUrls(robotsBody: string, origin: string, deps: SiteCrawlDeps): Promise<string[]> {
  const declared = sitemapsIn(robotsBody).find((url) => sameOrigin(url, origin));
  if (!declared) return [];
  const first = await guardedGet(declared, deps, PAGE_MAX_HOPS);
  if (!first.ok || first.reply.status >= 400) return [];
  let locs = locsIn(first.reply.body);
  // A sitemap index holds sitemaps, not pages. One level down is enough to
  // get a real sample; walking the whole index would be a crawl, not a sample.
  if (/<sitemapindex/i.test(first.reply.body)) {
    const child = locs.find((url) => sameOrigin(url, origin));
    if (!child) return [];
    const second = await guardedGet(child, deps, PAGE_MAX_HOPS);
    if (!second.ok || second.reply.status >= 400) return [];
    locs = locsIn(second.reply.body);
  }
  return locs.filter((url) => sameOrigin(url, origin));
}

/**
 * A page's enforced policy. A CSP can arrive in a `<meta http-equiv>` as well
 * as a header — common on static hosts with no server to set one — and the
 * spec ignores Report-Only there, so a meta only ever supplies the enforced
 * half.
 */
function cspOf(headers: Record<string, string>, html: string): CspSample {
  const header = headers['content-security-policy'] ?? null;
  let meta: string | null = null;
  if (!header) {
    const tag = html.match(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/i);
    // The delimiter has to be captured: a policy is full of single quotes
    // (`'self'`, `'nonce-…'`), so a character class that excludes both quote
    // marks stops at the first source token.
    const content = tag?.[0].match(/\scontent=(["'])([\s\S]*?)\1/i);
    meta = content ? content[2]! : null;
  }
  return {
    csp: header ?? meta,
    report_only: headers['content-security-policy-report-only'] ?? null,
    nonces: [...new Set([...html.matchAll(/\bnonce=["']([^"']+)["']/gi)].map((m) => m[1]!))],
  };
}

/**
 * The CVL pixel's ingest origin, read from the page rather than assumed. The
 * rule is the tracker's own — see the two `data-endpoint` reads in
 * packages/tracker/src/tracker.ts, cited by name because that file moves and a
 * line number in a comment is a claim that quietly stops being true: the
 * endpoint is `data-endpoint` when set, otherwise the origin of the script
 * that loaded it.
 */
function beaconOriginOf(html: string, pageUrl: string): string | null {
  const tag = html.match(/<script[^>]*\bdata-workspace-key\b[^>]*>/i);
  if (!tag) return null;
  const explicit = tag[0].match(/\sdata-endpoint=["']([^"']+)["']/i);
  const src = tag[0].match(/\ssrc=["']([^"']+)["']/i);
  const address = explicit?.[1] ?? src?.[1];
  if (!address) return null;
  try {
    return new URL(address, pageUrl).origin;
  } catch {
    return null;
  }
}

/**
 * Whether the page's own enforced policy admits the pixel's beacon.
 *
 * cspAllowsBeacon returns false for a bare `'self'` unless it is told the
 * page's own origin, because CVL's ingest is third-party to a tenant's page. A
 * first-party install — `data-endpoint="/api/ingest"`, which the tracker
 * supports — resolves to the page's own origin, and `connect-src 'self'`
 * admits it perfectly.
 *
 * The page origin is PASSED IN, never used to skip the parse. Returning true
 * for any same-origin endpoint would report `connect-src 'none'` as allowed,
 * which is a false negative on the check whose whole job is "can the pixel
 * report at all".
 */
function beaconAllowed(
  origin: string,
  pageUrl: string,
  headers: Record<string, string>,
  html: string,
): boolean {
  let pageOrigin: string | undefined;
  try {
    pageOrigin = new URL(pageUrl).origin;
  } catch {
    /* an unparseable page URL asks the plain cross-origin question */
  }
  return cspAllowsBeacon(cspOf(headers, html).csp, origin, pageOrigin);
}

/**
 * Fetch the sample. Sequential on purpose: this runs against a tenant's own
 * server, and twenty parallel requests from a crawler is a load spike they did
 * not ask for. A page that cannot be read is recorded as unreachable rather
 * than dropped, because a missing row and a page that answers nothing look
 * identical downstream and only one of them is a defect.
 */
async function crawlPages(urls: string[], deps: SiteCrawlDeps): Promise<CrawledPage[]> {
  const pages: CrawledPage[] = [];
  for (const url of urls) {
    const got = await guardedGet(url, deps, PAGE_MAX_HOPS);
    if (!got.ok) {
      pages.push({ url, status: 0, hops: 0, bytes: 0, headers: {}, html: '', unreachable: got.reason });
      continue;
    }
    const raw = Buffer.from(got.reply.body, 'utf8');
    const truncated = raw.byteLength > PAGE_MAX_BYTES;
    const html = truncated ? raw.subarray(0, PAGE_MAX_BYTES).toString('utf8') : got.reply.body;
    const origin = beaconOriginOf(html, url);
    pages.push({
      url,
      status: got.reply.status,
      hops: got.hops,
      bytes: raw.byteLength,
      headers: got.reply.headers,
      html,
      ...(truncated ? { truncated: true } : {}),
      ...(origin ? { beacon: { origin, allowed: beaconAllowed(origin, url, got.reply.headers, html) } } : {}),
    });
  }
  return pages;
}

/**
 * Re-read the root for its policy. The first sample is the fetch crawlPages
 * already made — re-fetching it would be a request for nothing — and the rest
 * are taken only when there is a policy to compare.
 */
async function cspSamples(root: CrawledPage | undefined, deps: SiteCrawlDeps): Promise<CspSample[] | undefined> {
  if (!root || root.unreachable) return undefined;
  const first = cspOf(root.headers, root.html);
  if (!first.csp && !first.report_only) return undefined;
  const samples = [first];
  for (let i = 1; i < CSP_SAMPLES; i++) {
    const got = await guardedGet(root.url, deps, PAGE_MAX_HOPS);
    if (!got.ok) break;
    samples.push(cspOf(got.reply.headers, got.reply.body));
  }
  return samples;
}

export async function siteCrawlPull(
  siteUrl: string | null,
  overrides: Partial<SiteCrawlDeps> = {},
): Promise<SiteCrawlDoc> {
  const deps = { ...defaults, ...overrides };
  const meta = { pulled_at: deps.now(), evidence: 'measured' as const, site_url: siteUrl };

  if (!siteUrl) {
    return {
      meta,
      urls: [],
      unreachable: 'this workspace has no site address, so there is nothing to crawl',
    };
  }

  // normalizeSiteUrl guards the API write path, but seed.ts and migration 0022
  // also write this column, and "it never throws" has to survive whatever is
  // actually in the row — an exception here escapes into the worker's
  // doc-materialisation and kills the run.
  let origin: string;
  try {
    origin = new URL(siteUrl).origin;
  } catch {
    return {
      meta,
      urls: [],
      unreachable: `the site address on this workspace is not a URL we can fetch: ${siteUrl.slice(0, 120)}`,
    };
  }
  const root = `${origin}/`;
  const fetched = await guardedGet(`${origin}/robots.txt`, deps);
  if (!fetched.ok) return { meta, urls: [root], unreachable: fetched.reason };

  // ONE definition of the 500 KiB cut, and it lands on a line boundary. The
  // python side re-truncates anything still over the limit, so a cut that
  // leaves a partial line — or that grows past the limit by re-encoding a
  // multi-byte character as U+FFFD — meant two different ideas of what Google
  // reads, and a half-line parsed as a live rule.
  const raw = Buffer.from(fetched.reply.body, 'utf8');
  const truncated = raw.byteLength > ROBOTS_MAX_BYTES;
  let body = fetched.reply.body;
  if (truncated) {
    const cut = raw.subarray(0, ROBOTS_MAX_BYTES).toString('utf8');
    const lastNewline = cut.lastIndexOf('\n');
    body = lastNewline >= 0 ? cut.slice(0, lastNewline + 1) : '';
  }

  const sampled = await sampleUrls(body, origin, deps);
  // The root is always in the sample: it is the one URL whose blocking is
  // never ambiguous and never absent from a sitemap by accident.
  const urls = [root, ...sampled.filter((url) => url !== root)].slice(0, CRAWL_URL_SAMPLE);
  const pages = await crawlPages(urls, deps);
  const samples = await cspSamples(pages[0], deps);
  return {
    meta,
    robots: { status: fetched.reply.status, body, truncated },
    urls,
    pages,
    sample: { size: urls.length, source: sampled.length ? 'sitemap' : 'root only' },
    ...(samples ? { csp_samples: samples } : {}),
  };
}
