// WHAT THE STORED COUNTS SAY, READ AGAINST THE LATEST CRAWL (SEO S29).
//
// The upload stored counts of Google's requests and nothing else. Crawl waste
// and "orphans Google still hits" need a second fact — what the site itself
// links to and which of its pages can rank — and that is the crawl's. It is
// read HERE, when the room asks, from the crawl the room already stores
// (`seo_audit_runs`, the native-1 contract), so the answer always uses the
// newest crawl of the site rather than whichever one existed on upload day,
// and no crawl page is copied anywhere to make it.
//
// ONLY VERIFIED GOOGLEBOT feeds waste, orphans and the status mix. A request
// Google's own method could not confirm is not Google's, and an unverified one
// is not known to be: counting either as "what Google sees" would be reporting
// a scraper's experience of the site as Google's.
//
// Pure: rows in, one plain object out. `seo-logs.mjs` does the reading.

import { BOTS } from './seo-logs-bots.mjs';
import { requestPath } from './seo-logs-parse.mjs';

/** How many URLs a list in the room carries. The totals are always exact. */
const LIST_LIMIT = 50;

/**
 * Files Google fetches by design and nobody links to: robots.txt, sitemaps
 * and feeds, the stylesheets, scripts, images and fonts a page loads. They are
 * not pages, so a request for one is never an "orphan".
 */
const NOT_A_PAGE = /\.(?:txt|xml|gz|json|webmanifest|css|m?js|map|ico|png|jpe?g|gif|webp|avif|svg|woff2?|ttf|otf|eot|mp4|webm|mp3)$/i;

function bareHost(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

function barePath(path) {
  const q = path.indexOf('?');
  return q === -1 ? path : path.slice(0, q);
}

function pathKey(href, base) {
  try {
    const absolute = new URL(href, base);
    return { host: absolute.hostname.toLowerCase().replace(/^www\./, ''), path: requestPath(absolute.href) };
  } catch {
    return { host: null, path: null };
  }
}

/**
 * The crawl, as the three sets this view needs: what it fetched (with each
 * page's indexability), what it found a link to, and whether it can support
 * an orphan claim at all. Only this site's rows count — a crawl of the
 * workspace's previous address is not evidence about this one.
 */
function crawlFacts(crawl, site) {
  if (!crawl) return { usable: false, why: 'There is no finished crawl of this site to compare against yet.' };
  // S50 — the crawl's rows live on the crawler, and this read of them did not
  // come back. Our weather: said as such, never as a fact about the crawl.
  if (crawl.unread === true) {
    return { usable: false, why: 'The latest crawl’s pages could not be read from the crawler just now, so nothing here is compared against it.' };
  }
  const rows = (Array.isArray(crawl.rows) ? crawl.rows : []).filter((r) => bareHost(r?.url) === site);
  if (rows.length === 0) {
    return { usable: false, why: 'The latest crawl is of a different address than this site’s, so it says nothing about these requests.' };
  }
  const fetched = new Map();
  const linked = new Set();
  for (const r of rows) {
    const path = requestPath(r.url);
    if (!path) continue;
    const checks = r.checks ?? {};
    fetched.set(path, {
      // `=== true`, never truthy: a check the crawl could not answer is null,
      // and null is not a finding.
      nonIndexable: checks.blocked_by_meta_robots === true || checks.canonicalised === true || r.blockedByRobots === true,
      // CVL-461 S48: the crawl got the page itself (2xx); an unknown status is not that.
      ok: Number(r.statusCode) >= 200 && Number(r.statusCode) < 300,
    });
    if (r.depth === 0) linked.add(path);
    for (const href of Array.isArray(r.links) ? r.links : []) {
      const target = pathKey(href, r.url);
      if (target.host === site && target.path) linked.add(target.path);
    }
  }
  // A page reached through a redirect the site links to is linked: the link
  // is how Google got there too.
  for (const r of rows) {
    if (!linked.has(requestPath(r.url))) continue;
    for (const hop of [...(Array.isArray(r.redirectChain) ? r.redirectChain : []), r.finalUrl]) {
      const target = typeof hop === 'string' ? pathKey(hop, r.url) : null;
      if (target?.host === site && target.path) linked.add(target.path);
    }
  }
  // The orphan question is asked of a PAGE, and a page is its path: the
  // query strings Google adds or inherits are variants of it, and those are
  // already counted under crawl waste as parameters.
  const linkedPages = new Set([...linked].map(barePath));
  // "NOTHING LINKS TO IT" NEEDS A CRAWL THAT SAW EVERYTHING. Two claims make
  // it — the orphan list and the parameter bucket — and both stand or fall on
  // the crawl's own evidence verdict (S37's `orphanEvidence`), and on the room
  // having stored every row it crawled (`truncated` is the poll's flag for a
  // crawl cut at MAX_STORED_ROWS). Non-indexable reads only pages the crawl
  // DID fetch, so it needs neither.
  const evidence = crawl.links?.orphanEvidence ?? null;
  const linkWhy = crawl.truncated === true
    ? 'The room stored only part of its pages from the latest crawl, so it cannot say what nothing links to.'
    : !evidence
      ? 'The latest crawl did not record whether it reached the whole site, so it cannot say what nothing links to.'
      : evidence.complete === true
        ? null
        : `The latest crawl cannot say what nothing links to${evidence.reason ? `: ${evidence.reason}` : ''}.`;
  return { usable: true, fetched, linked, linkedPages, linkWhy };
}

/**
 * CRAWL WASTE, PRECISELY. A verified Googlebot request is waste when it
 * fetched something that cannot rank. First match wins, so the buckets add up:
 *
 *   error          Google was answered 4xx or 5xx — the LOG's status, because
 *                  that is what Google was actually served
 *   redirect       Google was answered 3xx, except 304: "not modified" is a
 *                  cheap revalidation of a page that is fine
 *   non-indexable  answered 2xx or 304, and the latest crawl holds this exact
 *                  URL and says it is noindex (tag or header), canonicalised
 *                  to another URL, or disallowed by robots.txt
 *   parameter      answered 2xx or 304, the URL carries a query string, and
 *                  the latest crawl neither fetched it nor found a link to it:
 *                  a parameter variant only Google is asking for
 *
 * The last two need a crawl, and `parameter` needs one that reached the whole
 * site. Without that they answer `null` — not measured — and never zero.
 */
function wasteBucket(status, path, facts) {
  if (status >= 400) return 'error';
  if (status >= 300 && status !== 304) return 'redirect';
  if (!facts.usable) return null;
  if (facts.fetched.get(path)?.nonIndexable) return 'non-indexable';
  if (path.includes('?') && !facts.fetched.has(path) && !facts.linked.has(path)) return 'parameter';
  return null;
}

/** Why a bucket could not be worked out, or null when it was. */
function bucketWhy(key, facts) {
  if (key === 'error' || key === 'redirect') return null;
  if (!facts.usable) return facts.why;
  return key === 'parameter' ? facts.linkWhy : null;
}

function topUrls(byUrl) {
  return [...byUrl.entries()]
    .map(([url, hits]) => ({ url, hits }))
    .sort((a, b) => b.hits - a.hits || a.url.localeCompare(b.url))
    .slice(0, LIST_LIMIT);
}

const add = (map, key, n) => map.set(key, (map.get(key) ?? 0) + n);

/**
 * @param {{ site: string, days: string[], hits: Array<{day,agent_family,verification,status,url,hits}>,
 *           crawl: null | { runId, finishedAt, links, rows, truncated } }} input
 */
/**
 * CVL-461 S48 (seo_log_bots) — EVERY CRAWLER IN THE LOG, AND THE PAGES NO SEARCH ENGINE ASKED FOR.
 *
 * Per crawler: its requests by answer, and from its VERIFIED requests only (the rest are not known to be it) the
 * distinct addresses, the status mix, the requests per covered day, and the pages it was served that the latest
 * crawl neither reached nor found a link to (needs a crawl that reached the whole site, as orphans do).
 * Of the pages the latest crawl got (2xx, indexable, not a file), only what the uploaded logs prove, and only for the two
 * engines checked (Googlebot, Bingbot), from verified requests: `neverHit` — no such request asked for the page;
 * `noPageServed` — asked for, and every answer was an error or a redirect (with the codes). Read only when at least
 * one such request was verified, else "can't say".
 */
function botsView(hits, facts, days) {
  const by = new Map();
  const served = new Set();
  const asked = new Map(); // page -> Set(status) of verified Googlebot / Bingbot answers
  let searchVerified = 0;
  for (const h of hits ?? []) {
    const bot = BOTS[h.agent_family];
    if (!bot) continue;
    const n = Number(h.hits) || 0;
    let e = by.get(h.agent_family);
    if (!e) by.set(h.agent_family, (e = { verified: 0, unverified: 0, fake: 0, urls: new Set(), status: new Map(), days: new Map(), unfound: new Set() }));
    if (h.verification in e) e[h.verification] += n;
    if (h.verification !== 'verified') continue;
    const status = Number(h.status);
    const ok = (status >= 200 && status < 300) || status === 304;
    e.urls.add(h.url);
    add(e.status, status, n);
    add(e.days, h.day, n);
    const page = barePath(h.url);
    if (ok && !NOT_A_PAGE.test(page) && facts.usable && !facts.linkWhy && !facts.fetched.has(h.url) && !facts.linkedPages.has(page)) e.unfound.add(page);
    if (!bot.search) continue;
    searchVerified += n;
    if (ok) served.add(page);
    if (!asked.has(page)) asked.set(page, new Set());
    asked.get(page).add(status);
  }
  const unfoundWhy = facts.usable ? facts.linkWhy : facts.why;
  const bots = Object.keys(BOTS).filter((f) => by.has(f)).map((family) => {
    const e = by.get(family);
    return {
      family, label: BOTS[family].label, verified: e.verified, unverified: e.unverified, fake: e.fake,
      urls: e.urls.size,
      statusMix: [...e.status.entries()].sort((a, b) => a[0] - b[0]).map(([status, n]) => ({ status, hits: n })),
      days: days.map((day) => ({ day, hits: e.days.get(day) ?? 0 })),
      notInCrawl: unfoundWhy === null ? { assessed: true, count: e.unfound.size } : { assessed: false, why: unfoundWhy },
    };
  });
  const why = !facts.usable ? facts.why
    : searchVerified === 0 ? 'No request in these days was verified as Googlebot or Bingbot, so there is nothing to compare.' : null;
  const crawled = why === null
    ? [...new Set([...facts.fetched].filter(([path, f]) => f.ok && !f.nonIndexable && !NOT_A_PAGE.test(barePath(path))).map(([path]) => barePath(path)))].sort()
    : [];
  const unasked = crawled.filter((page) => !asked.has(page));
  const unserved = crawled.filter((page) => asked.has(page) && !served.has(page));
  const list = (pages, shape) => (why === null
    ? { assessed: true, why: null, count: pages.length, urls: pages.slice(0, LIST_LIMIT).map(shape) }
    : { assessed: false, why, count: null, urls: [] });
  return {
    bots,
    neverHit: list(unasked, (page) => page),
    noPageServed: list(unserved, (page) => ({ url: page, statuses: [...asked.get(page)].sort((a, b) => a - b) })),
  };
}

export function logsView({ site, days, hits, crawl, bots = false }) {
  const sortedDays = [...(days ?? [])].sort();
  const facts = crawlFacts(crawl, site);

  const requests = {
    googlebot: { verified: 0, unverified: 0, fake: 0 },
    'google-other': { verified: 0, unverified: 0, fake: 0 },
  };
  // Verified Googlebot, collapsed over days: url -> status -> hits.
  const byStatus = new Map();
  const byUrlStatus = new Map();
  let total = 0;
  for (const h of hits ?? []) {
    const n = Number(h.hits) || 0;
    const family = requests[h.agent_family];
    if (family && h.verification in family) family[h.verification] += n;
    if (h.agent_family !== 'googlebot' || h.verification !== 'verified') continue;
    total += n;
    add(byStatus, Number(h.status), n);
    add(byUrlStatus, `${h.status} ${h.url}`, n);
  }

  const buckets = new Map(['error', 'redirect', 'non-indexable', 'parameter'].map((k) => [k, new Map()]));
  const orphanUrls = new Map();
  let pagesServed = 0;
  for (const [key, n] of byUrlStatus) {
    const space = key.indexOf(' ');
    const status = Number(key.slice(0, space));
    const path = key.slice(space + 1);
    const bucket = wasteBucket(status, path, facts);
    if (bucket) add(buckets.get(bucket), path, n);
    // ORPHANS GOOGLE STILL HITS: a page (not a file) Google was served, that
    // is not the crawl's start page and that no crawled page links to — on a
    // crawl that itself says it reached the whole site. Counted per page, so
    // two spellings of one page are one orphan with both counts.
    const served = (status >= 200 && status < 300) || status === 304;
    const page = barePath(path);
    if (!served || NOT_A_PAGE.test(page)) continue;
    pagesServed += n;
    if (facts.usable && !facts.linkWhy && !facts.linkedPages.has(page)) add(orphanUrls, page, n);
  }

  const wasteBuckets = [...buckets.entries()].map(([key, byUrl]) => {
    const why = bucketWhy(key, facts);
    const assessed = why === null;
    const sum = [...byUrl.values()].reduce((a, b) => a + b, 0);
    return {
      key,
      assessed,
      why,
      hits: assessed ? sum : null,
      share: assessed && total > 0 ? sum / total : null,
      // Every address in the bucket; `urls` is the most-requested of them.
      count: assessed ? byUrl.size : null,
      urls: assessed ? topUrls(byUrl) : [],
    };
  });
  const wasteHits = wasteBuckets.reduce((a, b) => a + (b.hits ?? 0), 0);

  // NO PAGE SERVED, NO ORPHAN ANSWER. "Every page Google was served is
  // linked" over zero verified requests — or over requests that were all for
  // files, redirects and errors — is a clean bill nobody measured.
  const orphanWhy = !facts.usable
    ? facts.why
    : facts.linkWhy ?? (total === 0
      ? 'No request in these days was verified as Googlebot, so there is nothing to compare.'
      : pagesServed === 0
        ? 'Google was not served a page in these days, only files, redirects or errors, so there is nothing to compare.'
        : null);
  const orphansAssessed = orphanWhy === null;
  return {
    site,
    coverage: sortedDays.length > 0
      ? { from: sortedDays[0], to: sortedDays[sortedDays.length - 1], days: sortedDays.length }
      : null,
    requests,
    statusMix: [...byStatus.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([status, n]) => ({ status, hits: n, share: total > 0 ? n / total : 0 })),
    waste: {
      total,
      hits: wasteHits,
      share: total > 0 ? wasteHits / total : null,
      buckets: wasteBuckets,
      notAssessed: facts.usable ? null : facts.why,
    },
    orphans: {
      assessed: orphansAssessed,
      why: orphanWhy,
      count: orphansAssessed ? orphanUrls.size : null,
      hits: orphansAssessed ? [...orphanUrls.values()].reduce((a, b) => a + b, 0) : null,
      urls: orphansAssessed ? topUrls(orphanUrls) : [],
    },
    crawl: crawl ? { runId: crawl.runId ?? null, finishedAt: crawl.finishedAt ?? null } : null,
    ...(bots ? botsView(hits, facts, sortedDays) : {}),
  };
}
