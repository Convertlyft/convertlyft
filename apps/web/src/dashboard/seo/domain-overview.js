/**
 * DOMAIN OVERVIEW (SEO wave 2, P5) — what a domain ranks for, as the room
 * reads one stored lookup. Pure, so the screen, the server and the browser
 * check share one price and one reading.
 *
 * ONE PAID CALL, AND ITS PRICE IS ONE WE ALREADY USE. A lookup is a single
 * ranked-keywords request to the search-data provider for up to
 * `DOMAIN_LOOKUP_LIMIT` searches. The same request is what Discover's
 * "what you already rank for" buys, and `suggest-keywords` gates it on
 * `0.011 + 0.00011 × limit` (seo-actions-paid.mjs). That figure is the
 * "about $X" the confirm shows and the ceiling the budget gate checks — it is
 * not a new price. The domain metrics (searches it ranks for, estimated
 * traffic, the position spread) come back in the SAME reply, so they cost
 * nothing more. open-seo buys two more calls for the same screen; we do not.
 *
 * TOP PAGES ARE THE PAGES OF THE SEARCHES WE READ. The reply names the page
 * ranking for each search; grouping those is free, and it is a list of the
 * pages behind the top `DOMAIN_LOOKUP_LIMIT` searches, not of every page the
 * domain has. Every caption says so.
 *
 * EVERYTHING HERE IS THE PROVIDER'S MODEL, not a measurement of anybody's
 * site: traffic is estimated from volume and position, and a volume is an
 * estimate of a market. The screen carries the word with every figure.
 */

/** How many searches one lookup reads, best traffic first. */
export const DOMAIN_LOOKUP_LIMIT = 100;

/** The most a lookup may cost before the budget gate refuses it, in USD. */
export function domainLookupEstimate(limit = DOMAIN_LOOKUP_LIMIT) {
  return 0.011 + 0.00011 * limit;
}

/**
 * What a lookup WITH the 12-month trend can cost (the ranked-keywords read plus the history read the room
 * always asks for), in vendor dollars. The gate reserves it (CVL-448: the screen no longer quotes a price).
 */
export const DOMAIN_TREND_LOOKUP_USD = 0.14;

/** The gate's reserve for one press: the plain read, or the read plus its trend. */
export function domainReserveUsd(limit = DOMAIN_LOOKUP_LIMIT, trend = false) {
  return trend ? Math.max(domainLookupEstimate(limit), DOMAIN_TREND_LOOKUP_USD) : domainLookupEstimate(limit);
}

/** "about $0.0220" — the price line, the same figure on the button and the confirm. */
export function domainPriceLine(limit = DOMAIN_LOOKUP_LIMIT) {
  return `about $${domainLookupEstimate(limit).toFixed(4)}`;
}

/** A bare host from what the owner typed, or null. Paths, schemes and "www."
 *  are dropped: the lookup is for a domain. Never a guess at a typo. */
export function domainFromInput(text) {
  return targetFromInput(text)?.host ?? null;
}

/**
 * WAVE 4 (D): THE SCOPE AND THE DEPTH. open-seo asks for a scope beside the
 * domain box; we offer the three an owner asks about. Each new scope, and each
 * deeper read, is its own paid press behind "about $X" — never a re-read.
 */
export const DOMAIN_SCOPES = [
  { key: 'domain', label: 'Whole domain', note: 'The domain and all its subdomains, like example.com' },
  { key: 'host', label: 'One subdomain', note: 'Only the host you typed, like shop.example.com' },
  { key: 'path', label: 'Pages under a path', note: 'One path and every page under it, like example.com/blog' },
];

/** How many searches a lookup can read. 100 is what every lookup before wave 4 read. */
export const DOMAIN_DEPTHS = [100, 500, 1000];

/** A path we can hand the provider as-is: segments of URL-safe characters only. */
const PATH_RE = /^(\/[A-Za-z0-9._~-]+)+$/;

/**
 * The host and the path from what the owner typed, or null. "www." goes; a
 * query, a fragment and a trailing slash never make a scope of their own; a
 * path is '' for the root. Never a guess at a typo.
 */
export function targetFromInput(text) {
  const raw = String(text ?? '').trim();
  if (!raw || raw.length > 400) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || host.length > 253) return null;
    const path = url.pathname.replace(/\/+$/, '');
    if (path !== '' && (!PATH_RE.test(path) || path.length > 200)) return null;
    return { host, path };
  } catch {
    return null;
  }
}

/** The scope key if it is one we offer and it fits the path, else null. No scope is the whole domain. */
export function cleanScope(scope, path) {
  const key = scope == null || scope === '' ? 'domain' : scope;
  if (!DOMAIN_SCOPES.some((s) => s.key === key)) return null;
  if (key === 'path' && !PATH_RE.test(String(path ?? ''))) return null;
  return key;
}

/* [removed when published: a note that named a real site or a private business detail] */
export function scopeDisplay({ target, scope, path }) {
  if (scope === 'host') return `${target} only`;
  if (scope === 'path') return `${target}${path} and the pages under it`;
  return `${target} and its subdomains`;
}

/** A finite number, or null — never 0 for a figure the reply did not carry. */
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const sum = (...xs) => (xs.every((x) => x == null) ? null : xs.reduce((n, x) => n + (x ?? 0), 0));

/**
 * The position spread the provider reports for the domain's organic results.
 * Null where the reply carried none of the band counts.
 */
export function positionBands(organic) {
  const o = organic ?? {};
  const deeper = ['pos_21_30', 'pos_31_40', 'pos_41_50', 'pos_51_60', 'pos_61_70', 'pos_71_80', 'pos_81_90', 'pos_91_100'];
  const bands = [
    { label: '1–3', n: sum(num(o.pos_1), num(o.pos_2_3)) },
    { label: '4–10', n: num(o.pos_4_10) },
    { label: '11–20', n: num(o.pos_11_20) },
    { label: '21–100', n: sum(...deeper.map((k) => num(o[k]))) },
  ];
  return bands.every((b) => b.n == null) ? null : bands;
}

/**
 * The pages behind the searches read, most estimated traffic first. A search
 * with no page is left out rather than filed under a made-up one.
 */
export function topPages(keywords) {
  const byUrl = new Map();
  for (const row of keywords ?? []) {
    if (typeof row?.url !== 'string' || row.url === '') continue;
    const page = byUrl.get(row.url) ?? { url: row.url, traffic: null, keywords: 0 };
    page.keywords += 1;
    if (num(row.traffic) != null) page.traffic = (page.traffic ?? 0) + row.traffic;
    byUrl.set(row.url, page);
  }
  return [...byUrl.values()].sort(
    (a, b) => (b.traffic ?? -1) - (a.traffic ?? -1) || b.keywords - a.keywords || a.url.localeCompare(b.url),
  );
}

/**
 * One stored lookup as the screen shows it.
 *
 * @param {any} row one entry of the /seo/domain read's `lookups` (no rows,
 *   only how many) or its `lookup` read by id (with the rows)
 */
export function lookupView(row) {
  if (!row || typeof row.target !== 'string') return null;
  const organic = row.metrics?.organic ?? null;
  const keywords = (Array.isArray(row.keywords) ? row.keywords : []).filter((k) => typeof k?.keyword === 'string');
  const scope = cleanScope(row.scope, row.path) ?? 'domain';
  const path = scope === 'path' ? row.path : '';
  return {
    id: row.id ?? null,
    target: row.target,
    scope,
    path,
    scopeLabel: scopeDisplay({ target: row.target, scope, path }),
    depth: num(row.depth) ?? DOMAIN_LOOKUP_LIMIT,
    rows: num(row.rows) ?? keywords.length,
    locationCode: row.locationCode ?? null,
    languageCode: row.languageCode ?? null,
    takenOn: typeof row.takenOn === 'string' ? row.takenOn.slice(0, 10) : null,
    rankedFor: num(organic?.count) ?? num(row.totalCount),
    traffic: num(organic?.etv) != null ? Math.round(organic.etv) : null,
    bands: positionBands(organic),
    keywords,
    pages: topPages(keywords),
    read: keywords.length,
  };
}
