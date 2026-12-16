// CVL-463 (owner 2026-10-31): a search's intent read off the results page we already hold, beside the provider's
// label. The provider called "session replay tool" navigational and "hotjar alternative" informational; Google shows
// vendor pages and "best … alternatives" lists for both. Only a search whose results page is stored (a rank check in
// the last 30 days that recorded its blocks) is re-labelled; any other keeps the provider's label.
import { labelDomain } from './seo-flow-competitors.mjs';
import { hostOf } from './seo-flow-text.mjs';

const SHOPPING = /shopping|popular_products|product_considerations|commercial_units/;
// Review of #1898: a path that teaches wins over a list word in the same path ("…/a-complete-guide-to-code-reviews",
// "/docs/…/best-practices"); then a path word that compares or ranks vendors ("best", but not "best-practices"; "top",
// but not "top-of"); then a blog post whose slug ends in a kind of product ("/blog/session-replay-tools") is a list;
// then the softer guide words.
const TEACH = /(^|[/_-])(how-to|what-is|guides?|glossary|docs|documentation|tutorials?|definition)([/_.-]|$)/;
const LIST = /(^|[/_-])(best(?![-_]practices?\b)|top(?![-_]of\b)|alternatives?|vs|versus|compare|comparison|competitors|reviews?)([/_-]|$)/;
const BLOG_LIST = /\/blogs?\/(.*[-_])?(tools|software|apps|platforms|alternatives)\/?$/;
const GUIDE = /(^|[/_-])(blog|blogs|learn|wiki|academy|resources|knowledge|articles|kb)([/_.-]|$)/;
// A search that names a site and also asks for its rivals is not a search for that site.
const COMPARING = new Set(['alternative', 'alternatives', 'vs', 'versus', 'compare', 'comparison', 'competitor', 'competitors', 'best', 'top', 'review', 'reviews', 'like']);
// Words that go to a site rather than ask about a topic.
const NAV_WORDS = new Set(['login', 'log', 'sign', 'in', 'signin', 'app', 'pricing', 'download', 'support', 'account', 'dashboard', 'docs', 'help', 'contact']);
const MIN_RESULTS = 5;
const MAJORITY = 0.6;

// Review r2 of #1898: a result's URL is a third party's and stored uncapped; BLOG_LIST backtracks on a long path.
const pathOf = (url) => { try { return new URL(url).pathname.toLowerCase().slice(0, 512); } catch { return ''; } };
const wordsOf = (s) => String(s ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/* [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail] */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go']);
function siteName(domain) {
  const labels = hostOf(domain).split('.');
  const tld = labels.pop() ?? '';
  if (tld.length === 2 && labels.length > 1 && SECOND_LEVEL.has(labels[labels.length - 1])) labels.pop();
  return (labels[labels.length - 1] ?? '').replace(/-/g, '');
}

/** The search names the first result's site ("hotjar", "hotjar login", "crazy egg"), not the workspace's own brand, and
 * asks for nothing to compare it with. The store keeps one sighting per site, so this reads the name, not a count. */
function namesFirstSite(keyword, firstDomain, brandTerms) {
  const words = wordsOf(keyword);
  const name = firstDomain ? siteName(firstDomain) : '';
  if (!name || words.some((w) => COMPARING.has(w))) return false;
  if (brandTerms.some((b) => wordsOf(b).join('') === name)) return false;
  if (words.join('') === name || words.some((w, i) => i > 0 && words[i - 1] + w === name)) return true;
  // Review r2 of #1898: one word naming the site counts only beside words that go to a site ("hotjar login"), never
  // [removed when published: a note that named a real site or a private business detail]
  return words.includes(name) && words.every((w) => w === name || NAV_WORDS.has(w));
}

/** One result's vote: 'commercial', 'informational', or null (a directory or social page says nothing either way). */
function vote(r) {
  const path = pathOf(r.url);
  if (TEACH.test(path)) return 'informational';
  if (LIST.test(path) || BLOG_LIST.test(path)) return 'commercial';
  const lane = labelDomain(r.domain);
  if (GUIDE.test(path) || lane === 'authority') return 'informational';
  return lane === 'business' ? 'commercial' : null;
}

/**
 * The intent the stored page shows, in the provider's words (transactional, navigational, commercial, informational),
 * or null when it does not show one clearly: shopping blocks are transactional; a search naming the first result's site
 * is navigational; otherwise the top 10 vote, and a 60% majority of at least 5 votes decides.
 * @param {{ types: string[] | null, results: { position: number, domain: string, url: string | null }[] }} serp
 * @param {{ keyword?: string, brandTerms?: string[] }} [about]
 */
export function intentFromSerp(serp, { keyword = '', brandTerms = [] } = {}) {
  if ((serp.types ?? []).some((t) => SHOPPING.test(t))) return 'transactional';
  const top = (serp.results ?? []).filter((r) => r.position >= 1 && r.position <= 10);
  if (top.length < MIN_RESULTS) return null;
  if (namesFirstSite(keyword, top.find((r) => r.position === 1)?.domain, brandTerms)) return 'navigational';
  const votes = top.map(vote).filter(Boolean);
  if (votes.length < MIN_RESULTS) return null;
  const commercial = votes.filter((v) => v === 'commercial').length;
  if (commercial / votes.length >= MAJORITY) return 'commercial';
  if ((votes.length - commercial) / votes.length >= MAJORITY) return 'informational';
  return null;
}

/** Per search (lower-cased), the intent its newest stored results page in the last 30 days shows; absent when none. */
export async function serpIntents(q, ws, loc, brandTerms = []) {
  const rows = await q(
    `with latest as (
       select distinct on (lower(i.keyword)) lower(i.keyword) as keyword, i.tag, i.serp_item_types
         from seo_rank_intents i
        where i.workspace_id = $1 and i.location_code = $2 and i.run_date >= current_date - 30
          and i.status in ('ranked', 'not_seen') and i.serp_item_types is not null
        order by lower(i.keyword), i.run_date desc)
     select l.keyword, l.serp_item_types as types,
            coalesce(json_agg(json_build_object('domain', s.domain, 'url', s.url, 'position', s.position))
                       filter (where s.position between 1 and 10), '[]') as results
       from latest l left join seo_competitor_sightings s on s.workspace_id = $1 and s.tag = l.tag
      group by l.keyword, l.serp_item_types`, [ws, loc]);
  const out = {};
  for (const r of rows) {
    const intent = intentFromSerp({ types: r.types, results: typeof r.results === 'string' ? JSON.parse(r.results) : r.results }, { keyword: r.keyword, brandTerms });
    if (intent) out[r.keyword] = intent;
  }
  return out;
}
