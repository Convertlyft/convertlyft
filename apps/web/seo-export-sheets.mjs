// [removed when published: a note that named a real site or a private business detail]
//
// The door (seo-audit-export.mjs) reads a crawl's rows twice, a page at a
// time: first only to learn each address's status and indexability (a small
// map, one entry per address), then to feed every sheet below. Every sheet is
// written as its rows arrive (seo-xlsx.mjs keeps them on disk), so the process
// holds one page of rows and that map — never the crawl.
//
// EVERY VALUE IS ONE THE CRAWLER STORED ON A ROW. What a row does not carry is
// left empty and named in the About sheet (`GAPS`), never filled in: an image's
// alt text, the status of each redirect hop, and the status of a link to
// another site are not recorded per row by the crawler today.
//
// Owner, 2026-10-06: "as detailed as possible" — inlinks with anchor, rel and
// the linking page's status and indexability; outlinks with status, rel and
// type; anchors as their own rollup; every hop of a redirect; and a page-level
// sheet with every column the S23 grid shows.

import { renderedBecause } from './seo-render-reasons.mjs'; // CVL-461 S27
/** Where on the page a link sits, in words (the crawler's CT2 positions). */
const WHERE = { nav: 'Navigation', header: 'Header', footer: 'Footer', main: 'Main content', aside: 'Sidebar', other: 'Elsewhere' };
/** How an image was found (the crawler's `via`); a plain `src` carries none. */
const VIA = { srcset: 'srcset candidate', lazy: 'lazy-load attribute' };

/** At most this many distinct (anchor text, target) pairs are rolled up; the rest are counted in About. */
export const ANCHOR_PAIRS_MAX = 200_000;

/** What the crawler's rows do not carry, said once in About. */
export const GAPS = [
  'Images: the crawler does not keep each image’s alt text, so there is no alt column. Pages with images missing alt text are under Issues by page.',
  'Redirect hops: the crawler keeps each hop’s address, not each hop’s status code; the first and the final status are shown.',
  'Outlinks: a link to another site carries no status, because the crawler does not fetch other sites’ pages. Links within the site show the status the crawl read for that address.',
  'Page type and the estimated judgements in All pages (S23) are not exported: they are estimates, shown in the room with the model that made them named.',
];

const text = (v) => (typeof v === 'string' && v !== '' ? v : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const yesNo = (v) => (v === true ? 'Yes' : v === false ? 'No' : null);
const list = (v) => (Array.isArray(v) ? v : []);

/** The host, `www.` folded: one site either way. Null for something that is not an address. */
export function siteOf(url) {
  try { return new URL(String(url)).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; }
}

/** A link's target as an address: resolved against its page, fragment dropped. Null when it is not one. */
export function resolveHref(href, base) {
  try {
    const u = new URL(String(href), String(base));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

/**
 * WHETHER A PAGE CAN BE INDEXED, AS THE CRAWL READ IT — in words, first reason
 * first. Read only from what the row stored; a check the crawl could not run
 * reads "not measured", never "Indexable".
 */
export function indexabilityOf(row) {
  if (!row || typeof row !== 'object') return null;
  if (row.blockedByRobots === true) return 'Not indexable: blocked by robots.txt';
  const code = row.statusCode;
  if (typeof code !== 'number' || code === 0) return 'Not indexable: no answer';
  if (code >= 300 && code < 400) return `Not indexable: redirects (${code})`;
  if (code < 200 || code >= 300) return `Not indexable: answered ${code}`;
  if (row.bodyAudited === false) return 'Not read as a page';
  const checks = row.checks && typeof row.checks === 'object' ? row.checks : {};
  if (checks.meta_robots_noindex === true || checks.blocked_by_meta_robots === true) return 'Not indexable: noindex in the page';
  if (checks.x_robots_tag_blocks_indexing === true) return 'Not indexable: noindex in the X-Robots-Tag header';
  const canonical = text(row.canonical);
  if (canonical) {
    const target = resolveHref(canonical, row.url);
    if (target && target !== resolveHref(row.url, row.url)) return 'Not indexable: its canonical names another address';
  }
  if (checks.meta_robots_noindex == null && checks.x_robots_tag_blocks_indexing == null) return 'Indexable (noindex not measured)';
  return 'Indexable';
}

/**
 * ALL PAGES — every column the S23 grid shows (expert-rows.js GRID_COLUMNS),
 * except the modelled ones (GAPS), plus indexability. Kept as a list of
 * [grid key, header, value] so tests/seo-audit-export-columns.test.ts can hold
 * it to the grid: a column added to the grid and not here fails there.
 */
export const PAGE_COLUMNS = Object.freeze([
  ['rowSeq', 'Crawl order', (r) => num(r.rowSeq)],
  ['url', 'Address', (r) => text(r.url)],
  ['resourceType', 'Kind', (r) => text(r.resourceType)],
  ['statusCode', 'Status', (r) => num(r.statusCode)],
  ['indexability', 'Indexability', (r) => indexabilityOf(r)],
  ['finalStatus', 'Final status', (r) => num(r.finalStatus)],
  ['finalUrl', 'Ends at', (r) => text(r.finalUrl)],
  ['redirectHops', 'Redirects followed', (r) => num(r.redirectHops)],
  ['redirectChain', 'Redirect chain', (r) => (Array.isArray(r.redirectChain) && r.redirectChain.length ? r.redirectChain.join(' → ') : null)],
  ['depth', 'Clicks from start', (r) => num(r.depth)],
  ['referrer', 'First linked from', (r) => text(r.referrer)],
  ['discoveredVia', 'Found via', (r) => text(r.discoveredVia)],
  ['fromSitemap', 'In a sitemap', (r) => yesNo(r.fromSitemap)],
  ['blockedByRobots', 'Blocked by robots.txt', (r) => yesNo(r.blockedByRobots)],
  ['robotsRule', 'robots.txt rule', (r) => text(r.robotsRule)],
  ['bodyAudited', 'Page read', (r) => yesNo(r.bodyAudited)],
  ['error', 'Fetch error', (r) => text(r.error)],
  ['headers', 'Response headers', (r) => (r.headers && typeof r.headers === 'object' ? Object.keys(r.headers).length : null)],
  ['unmeasured', 'Checks not run', (r) => (r.checks && typeof r.checks === 'object' ? Object.values(r.checks).filter((v) => v === null).length : null)],
  ['title', 'Title', (r) => text(r.title)],
  ['titleLength', 'Title length', (r) => num(r.titleLength)],
  ['description', 'Meta description', (r) => text(r.description)],
  ['descriptionLength', 'Meta description length', (r) => num(r.descriptionLength)],
  ['h1', 'H1', (r) => text(r.h1)],
  ['canonical', 'Canonical', (r) => text(r.canonical)],
  ['wordCount', 'Words', (r) => num(r.checks?.word_count)],
  ['templateId', 'Layout', (r) => text(r.templateId)],
  ['load', 'Load (ms)', (r) => num(r.timing?.totalMs)],
  ['ttfb', 'First byte (ms)', (r) => num(r.timing?.ttfbMs)],
  ['ttfbQuiet', 'First byte, re-checked alone (ms)', (r) => num(r.checks?.ttfb_quiet_ms)],
  ['lcp', 'Largest paint (ms)', (r) => num(r.timing?.lcpMs)],
  ['cls', 'Layout shift', (r) => num(r.timing?.cls)],
  ['tbt', 'Blocking time (ms)', (r) => num(r.timing?.tbtMs)],
  ['transfer', 'Transferred (bytes)', (r) => num(r.timing?.transferBytes)],
  ['settle', 'Settled after (ms)', (r) => num(r.timing?.settleMs)],
  ['probe', 'Probe (ms)', (r) => num(r.timing?.probeMs)],
  ['links', 'Links out', (r) => (r.bodyAudited === false ? null : list(r.links).length)],
  ['resources', 'Files referenced', (r) => (r.bodyAudited === false ? null : list(r.resources).length)],
  ['axe', 'Accessibility rule failures', (r) => (list(r.axeViolations).length > 0 ? list(r.axeViolations).length : r.renderDecision === 'rendered' ? 0 : null)],
  ['webmcp', 'WebMCP', (r) => text(r.webmcp?.line)],
  ['render', 'Loaded in a browser', (r) => (r.renderDecision === 'rendered' ? 'Yes' : r.renderDecision === 'raw' ? 'No' : null)],
  // CVL-461 S27: the room's sentence for the crawler's code; a code this build does not know stays as sent.
  ['renderReason', 'Why (browser)', (r) => renderedBecause(r.renderReason) ?? null],
]);

/** What pass 1 keeps about an address: what the crawl read for it. */
export function knownOf(row) {
  // `read` is the crawler's "analysable" page (analysis.ts): a 2xx answer that held a document.
  const code = row?.statusCode;
  return { status: num(code), indexability: indexabilityOf(row), read: row?.bodyAudited !== false && code >= 200 && code < 300 };
}

/**
 * The sheets every row feeds, in the order they appear. `known` is pass 1's
 * map (address → knownOf). Returns `feed(row)` for pass 2, `finish()` that
 * writes the anchors rollup, and the series by sheet name.
 */
export function rowSheets(book, { home, known }) {
  const wide = (n) => Array(n).fill(18);
  const pages = book.addSeries('All pages', PAGE_COLUMNS.map(([, h]) => h), { widths: [8, 60, ...wide(PAGE_COLUMNS.length - 2)] });
  const inlinks = book.addSeries('Inlinks', ['Page', 'Linked from', 'Anchor text', 'Follow', 'Rel', 'Where on the page',
    'Linking page status', 'Linking page indexability'], { widths: [60, 60, 40, 14, 14, 18, 12, 36] });
  const outlinks = book.addSeries('Outlinks', ['From', 'To', 'Type', 'Status', 'Target indexability', 'Anchor text', 'Follow', 'Rel',
    'Where on the page'], { widths: [60, 60, 10, 10, 36, 40, 14, 14, 18] });
  const anchors = book.addSeries('Anchors', ['Anchor text', 'Links to', 'Type', 'Times used', 'Pages using it', 'Of them nofollow'],
    { widths: [40, 60, 10, 12, 14, 14] });
  const images = book.addSeries('Images', ['Page', 'Image', 'Type', 'How it was found', 'Status', 'Size (bytes)', 'Error'],
    { widths: [60, 60, 10, 20, 8, 12, 30] });
  const redirects = book.addSeries('Redirects and chains', ['Address', 'Status', 'Redirects to', 'Final status', 'Hops', 'Chain', 'First linked from'],
    { widths: [60, 8, 60, 12, 6, 80, 60] });
  const hops = book.addSeries('Redirect hops', ['Address', 'Hop', 'From', 'To', 'Hops in chain', 'Final status'], { widths: [60, 6, 60, 60, 12, 12] });

  const pairs = new Map();
  let anchorsNotRolled = 0;
  const typeOf = (url) => {
    const s = siteOf(url);
    return s === null || home === null ? null : s === home ? 'Internal' : 'External';
  };

  const feed = (row) => {
    const from = String(row?.url ?? '');
    pages.row(PAGE_COLUMNS.map(([, , value]) => value(row ?? {})));
    const source = known.get(from) ?? knownOf(row);
    const read = source.read;
    for (const link of list(row?.linkRecords)) {
      const raw = String(link?.href ?? '');
      const to = resolveHref(raw, from) ?? raw;
      const type = typeOf(to);
      const target = known.get(to);
      const follow = link?.isNofollow ? 'No (nofollow)' : 'Yes';
      const rel = text(link?.rel);
      const where = WHERE[link?.position] ?? 'Elsewhere';
      const anchor = text(link?.anchor);
      outlinks.row([from, to, type, target ? target.status : type === 'Internal' ? 'not crawled' : null,
        target ? target.indexability : null, anchor, follow, rel, where]);
      // An inlink is a link from a page the crawl read to another page it read
      // (the crawler's own rule for its link graph: analysis.ts, LINK GRAPH).
      if (read && target?.read && to !== from) {
        inlinks.row([to, from, anchor, follow, rel, where, source.status, source.indexability]);
      }
      const key = `${anchor ?? ''}\u0000${to}`;
      let pair = pairs.get(key);
      if (!pair) {
        if (pairs.size >= ANCHOR_PAIRS_MAX) { anchorsNotRolled += 1; continue; }
        pair = { anchor, to, type, links: 0, pages: 0, nofollow: 0, last: null };
        pairs.set(key, pair);
      }
      pair.links += 1;
      if (link?.isNofollow) pair.nofollow += 1;
      if (pair.last !== from) { pair.pages += 1; pair.last = from; }
    }
    for (const r of list(row?.resources)) {
      if (r?.type !== 'image') continue;
      images.row([from, String(r.url ?? ''), typeOf(r.url), VIA[r.via] ?? 'src', num(r.status), num(r.bytes), text(r.error)]);
    }
    const code = row?.statusCode;
    if (typeof code === 'number' && code >= 300 && code < 400) {
      const chain = list(row.redirectChain).map(String);
      redirects.row([from, code, text(row.finalUrl), num(row.finalStatus), num(row.redirectHops),
        chain.length > 0 ? chain.join(' → ') : null, text(row.referrer)]);
      for (let i = 0; i + 1 < chain.length; i += 1) {
        hops.row([from, i + 1, chain[i], chain[i + 1], chain.length - 1, i + 2 === chain.length ? num(row.finalStatus) : null]);
      }
    }
  };

  /** The anchors rollup, most used first; the pairs map is released. */
  const finish = () => {
    const sorted = [...pairs.values()].sort((a, b) => b.links - a.links || String(a.anchor ?? '').localeCompare(String(b.anchor ?? '')));
    pairs.clear();
    for (const p of sorted) anchors.row([p.anchor, p.to, p.type, p.links, p.pages, p.nofollow]);
    return { anchorsNotRolled };
  };

  return {
    feed,
    finish,
    sheets: { 'All pages': pages, Inlinks: inlinks, Outlinks: outlinks, Anchors: anchors, Images: images, 'Redirects and chains': redirects, 'Redirect hops': hops },
  };
}

/**
 * THE CRAWLER'S PILLAR FOR A FINDING. The score's own ledger when the finding
 * was priced (it names the pillar); otherwise the crawler's rule — the issue's
 * [removed when published: a note that named a real site or a private business detail]
 * CATEGORY_PILLAR and PILLAR_OVERRIDES, master 9ae99d3). 'agents' and the
 * crawl's own findings are outside the four pillars and say so.
 */
const CATEGORY_PILLAR = {
  'response-codes': 'reach', links: 'reach', sitemap: 'reach',
  directives: 'index', canonicals: 'index', pagination: 'index', hreflang: 'index', url: 'index', javascript: 'index', amp: 'index',
  'page-titles': 'content', 'meta-description': 'content', headings: 'content', content: 'content',
  'structured-data': 'content', 'open-graph': 'content', images: 'content',
  performance: 'experience', mobile: 'experience', accessibility: 'experience', validation: 'experience',
  'deprecated-html': 'experience', security: 'experience', 'ai-access': 'agents', 'crawl-health': null,
};
const PILLAR_OVERRIDES = {
  'links-without-anchor-text': 'content', 'non-descriptive-anchor-text': 'content', 'high-external-outlinks': 'content',
  'high-internal-outlinks': 'content', 'non-indexable-inlinks-only': 'index', 'links-to-noindex-urls': 'index',
  'render-resources-robots-blocked': 'reach', 'ajax-crawling-scheme': 'reach', 'ai-crawler-blocked-in-practice': 'agents',
  'ai-access-undetermined': 'agents', 'js-dependent-content': 'agents', 'content-behind-scroll': 'agents',
  'noindex-in-sitemap': 'index', 'sitemap-family-mostly-non-indexable': 'index', 'sitemap-coverage-is-a-sample': null,
  'commoncrawl-coverage-gap': null, 'page-capture-incomplete': null, 'duplicate-content': 'index', 'near-duplicate-content': 'index',
  'soft-404': 'index', 'facet-no-results-200': 'index', 'nonexistent-url-returns-200': 'index', 'image-oversized': 'experience',
  'images-missing-size-attributes': 'experience', 'has-background-images': 'experience', 'missing-head-tag': 'index',
  'multiple-head-tags': 'index', 'invalid-elements-in-head': 'index', 'head-not-first': 'index', 'body-before-html': 'index',
  'critical-tags-past-2mb': 'index',
};
const PILLAR_WORDS = { reach: 'Reach', index: 'Index', content: 'Content', experience: 'Experience', agents: 'AI agents (outside the score)' };

export function pillarOf(issue, ledger) {
  const id = String(issue?.issueId ?? issue?.id ?? '');
  let pillar = ledger?.get(id);
  if (pillar === undefined) {
    if (Object.hasOwn(PILLAR_OVERRIDES, id)) pillar = PILLAR_OVERRIDES[id];
    else if (id.startsWith('robots-txt-')) pillar = 'reach';
    else if (Object.hasOwn(CATEGORY_PILLAR, String(issue?.category ?? ''))) pillar = CATEGORY_PILLAR[issue.category];
    else return null;
  }
  return pillar === null ? 'About the crawl (outside the score)' : PILLAR_WORDS[pillar] ?? null;
}

/** The pillar each priced finding was scored in, from the score's own ledgers. */
export function ledgerPillars(score) {
  const out = new Map();
  for (const [code, p] of Object.entries(score?.pillars ?? {})) {
    for (const line of list(p?.ledger)) if (line?.issueId) out.set(String(line.issueId), String(line.pillar ?? code));
  }
  return out;
}
