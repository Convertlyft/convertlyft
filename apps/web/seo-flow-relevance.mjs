// App touch-ups #9 (2026-10-12) — IS A PAGE LIKE YOURS THE KIND THAT RANKS HERE?
//
// A create-page opportunity is only worth a brief when the search's top results
// [removed when published: a note that named a real site or a private business detail]
// souk" was handed a tourist guide to write: the results were a tour operator's
// guide, a ministry page and two directories. The check is generic — never a
// list of one client's topics: each result's page type comes from rule-based
// signals (schema markup the crawl read, address patterns, government TLDs and
// the competitor step's own domain labels), the site's type from its own crawl's
// page templates, and the two are compared. Unclassified results never count
// against the page; an unknown site type never drops anything. These are
// estimates by our page classifier, and the screen says so. Pure: no I/O.
import { hostOf } from './seo-flow-text.mjs';
import { labelDomain } from './seo-flow-competitors.mjs';

const GOV_TLD = /(^|\.)(gov|mil|int)(\.[a-z]{2})?$|(^|\.)(gob|go|govt)\.[a-z]{2}$/;
const SHOP_PATH = /\/(?:(?:collections?|products?|shop|store|e-?boutique|category|categories|product-category|buy|cart)(?:\/|-|$)|p\/)/i;
const GUIDE_PATH = /\/(blogs?|news|articles?|guides?|attractions?|things-to-do|travel|wiki|how-to|tips|magazine|journal|stories)(\/|-|$)/i;
// A whole path segment only: /book-reviews/ is not a booking section.
const MONEY_PATH = /\/(services?|products?|collections?|booking|book|appointments?|shop|store)(?=\/|$)/i;
export const MONEY_SECTION_MIN = 10;
const GUIDE_TITLE = /\b(guide|how to|what is|things to do|visitor|tips|explained|history of)\b/i;

/** Plural owner words for each type. */
const LABEL = { shop: 'shop pages', guide: 'guides', government: 'government pages', directory: 'directories' };

const pathOf = (url) => { try { return new URL(url).pathname; } catch { return String(url ?? ''); } };

/** 'shop' | 'guide' | 'government' | 'directory' | null for one search result. */
export function pageType(result) {
  const host = hostOf(result?.domain || result?.url);
  if (GOV_TLD.test(host)) return 'government';
  const lane = labelDomain(host, {});
  if (lane === 'directory') return 'directory';
  if (lane === 'authority') return 'guide'; // encyclopedias and publications write about a topic, they do not sell it
  const schema = result?.facts?.schemaTypes ?? [];
  if (schema.includes('Product')) return 'shop';
  if (schema.includes('Article')) return 'guide';
  const path = pathOf(result?.url);
  if (SHOP_PATH.test(path)) return 'shop';
  if (GUIDE_PATH.test(path)) return 'guide';
  if (GUIDE_TITLE.test(String(result?.title ?? result?.facts?.title ?? ''))) return 'guide';
  return null;
}

/**
 * The site's own type: the crawl's page templates weighted by page count
 * (`seo_audit_runs.summary.templates.list`), else the mapped page's markup.
 * null when nothing says — and then nothing is dropped.
 *
 * Fix round 1: a type needs a CLEAR MAJORITY (more than half) of ALL the
 * crawl's template pages. A service or lead-gen site with a small blog is not
 * a "guide" site; it is no type we can name, so nothing is dropped for it.
 */
export function siteType({ templates = [], ownFacts = null, ownUrl = null } = {}) {
  const pages = { shop: 0, guide: 0 };
  let total = 0;
  for (const t of templates ?? []) {
    const p = String(t?.urlPattern ?? '');
    const n = Number(t?.pages) || 0;
    total += n;
    if (SHOP_PATH.test(p)) pages.shop += n;
    else if (GUIDE_PATH.test(p)) pages.guide += n;
  }
  // Fix round 2: a site with a money section (services, products, collections,
  // booking — 10+ pages) sells something, so however big its blog is, it is not a "guide" site.
  const money = (templates ?? []).filter((t) => MONEY_PATH.test(String(t?.urlPattern ?? ''))).reduce((n, t) => n + (Number(t?.pages) || 0), 0);
  if (total > 0) return pages.shop > total / 2 ? 'shop' : pages.guide > total / 2 && money < MONEY_SECTION_MIN ? 'guide' : null;
  const own = pageType({ url: ownUrl ?? '', domain: 'own.invalid', facts: ownFacts ?? {} });
  return own === 'shop' || own === 'guide' ? own : null;
}

const list = (words) => (words.length < 2 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/**
 * Off target when MORE THAN HALF of the results are a known type other than
 * the site's. Returns the counts it used, so the verdict can be checked.
 */
export function relevance({ siteType: site, results = [] }) {
  const typed = results.map((r) => ({ url: r.url, type: pageType(r) }));
  const counts = {};
  for (const r of typed) if (r.type) counts[r.type] = (counts[r.type] ?? 0) + 1;
  const mismatched = typed.filter((r) => r.type && r.type !== site).length;
  const offTarget = Boolean(site) && typed.length > 0 && mismatched > typed.length / 2;
  const others = Object.keys(LABEL).filter((k) => k !== site && counts[k]);
  return {
    offTarget, siteType: site ?? null, considered: typed.length, mismatched, counts, results: typed,
    message: offTarget ? `The top results are ${list(others.map((k) => LABEL[k]))}, not ${LABEL[site]} — a page like yours is unlikely to rank here.` : null,
  };
}

/** Government and other authority domains never stand in as a page to learn from. */
export const isAuthority = (domain) => labelDomain(hostOf(domain), {}) === 'authority';

