// SEO room rebuild (PRD 2026-10-07) — flow engine step 2: keywords per page.
// Merges three sources into one list per page, each row tagged by source:
//   crawl  — topics taken from the crawled page (title segments, H1, H2/H3), free
//   gsc    — Search Console queries with the page they landed on, free
//   search — provider enrichment rows (volume, difficulty, intent), bought by the chain
// Pure: inputs are rows already stored. No I/O.
import { norm, tokens, overlap, pageTokenSet, strictPageSet, stem, isBrand, shopBeatsArticle, vol, pathWords } from './seo-flow-text.mjs';

const MONEY_INTENTS = new Set(['transactional', 'commercial']);
// A keyword must share at least this share of its words with its page to be on-topic.
const RELEVANCE = 0.5;

// Backlog 64: legal and interface text every site carries is never a topic.
const BOILERPLATE = /^(privacy( policy| notice)?|cookie(s)?( policy| settings)?|terms( of (service|use))?|terms (and|&) conditions|refund policy|legal( notice)?|disclaimer|imprint|sitemap|accessibility( statement)?|(sign|log) ?(in|up|out)( to your account)?|create (an |your )?account|start (for )?free( trial)?|get started( free)?|free trial|book a demo|contact( us)?|page not found|404( not found)?|all rights reserved)$/;
// Owner 2026-10-20 ("try the convertlyft dashboard no account" mined from a sign-up page): a heading that starts
// with a call to action and carries a sign-up word is a button's words, not a search.
const CTA = /^(try|start|get|join|book|request|download|claim|grab|subscribe|sign up|create)\b.*\b(free|now|today|demo|trial|account|no card|instantly)\b/;
export const isBoilerplate = (s) => BOILERPLATE.test(norm(s)) || CTA.test(norm(s));

/** Topics a crawled page targets: title segments (split on | – — :), H1, headings. */
export function crawlTopics(page, brandTerms = []) {
  const out = new Set();
  const add = (s) => {
    // Shopify headings can repeat a word ("Necklaces Necklaces"): collapse adjacent repeats.
    const n = norm(s).replace(/(^| )(\S+)(?: \2)+(?= |$)/g, '$1$2');
    const t = tokens(n);
    if (t.length < 2 || t.length > 8 || n.length > 70) return;
    if (isBoilerplate(n)) return;
    if (isBrand(n, brandTerms) && t.length <= 2) return;
    out.add(n);
  };
  for (const seg of String(page?.title ?? '').split(/\s[|–—:·-]\s|\s\|\s?|\|/)) add(seg);
  add(page?.h1);
  for (const h of page?.headings ?? []) add(h);
  return [...out];
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * search anyone was seen typing, so the room lists it under page headings, never as a keyword. SQL on seo_keyword_page_map.
 */
export const HEADING_ONLY = `('crawl' = any(sources) and sources <@ array['crawl']::text[] and volume is null)`;

/** CVL-463 (owner 2026-10-31): the runtime flag that turns the meaning-words rule on; off, the chain counts what it would move. */
export const MAP_STRICT_FLAG = 'seo_map_distinct_word';
// Words a search can carry without saying what it is about: a page may miss them and still be its page.
const GENERIC = new Set('tool tools software app apps platform online free alternative alternatives vs versus review reviews pricing price cost template templates example examples guide guides tutorial service services company companies agency website websites site list ideas tips checklist cheap'.split(' '));
const YEAR = /^(19|20)\d\d$/;
/**
 * The words of a search that carry its meaning: not stop words, not generic ones, not a year, not a word of two letters
 * or fewer ("de", "في", the "ab" of A/B: stop words the English lists do not hold), not the site's own brand.
 */
export function meaningWords(keyword, brandTerms = []) {
  const brand = brandTokensIn(keyword, brandTerms);
  return tokens(keyword).filter((t) => !GENERIC.has(t) && !YEAR.test(t) && !/^\p{L}{1,2}$/u.test(t) && !brand.has(t));
}
/**
 * CVL-830 (review of #2350): the words of each brand term the search names in full. brandTerms carries the domain stem,
 * and a hyphenated one ("northwind-supply") reads as two words, so a search that never names the brand ("office
 * supply") keeps its "supply"; "northwind supply chairs" leaves both brand words out.
 */
function brandTokensIn(keyword, brandTerms = []) {
  const said = new Set(tokens(keyword));
  const out = new Set();
  for (const b of brandTerms) {
    const words = tokens(b);
    if (words.length > 0 && words.every((w) => said.has(w))) for (const w of words) out.add(w);
  }
  return out;
}
/**
 * CVL-463 (owner 2026-10-31): an automatic guess needs every meaning word on the page ("seo optimization tools" is not
 * /conversion-rate-optimization-tools on "optimization" and "tools"). `set` is the page's strictPageSet: words match by
 * stem, and one name spelled two ways matches joined, on either side ("crazy egg" and crazyegg, heat-maps and heatmap).
 * Owner-set, Search Console and ranking pages are evidence, not guesses: never held to it.
 */
export function holdsMeaning(set, keyword, brandTerms = []) {
  const { words, held } = meaningHeld(set, keyword, brandTerms);
  return held === words;
}
/** CVL-815: how many of a search's meaning words a page holds (by stem, or joined), of how many it has. */
function meaningHeld(set, keyword, brandTerms = []) {
  const said = norm(keyword).split(' ').filter(Boolean);
  const joined = new Set();
  said.forEach((w, i) => { if (i > 0 && set.has(stem(said[i - 1] + w))) { joined.add(said[i - 1]); joined.add(w); } });
  const meaning = meaningWords(keyword, brandTerms);
  return { words: meaning.length, held: meaning.filter((w) => set.has(stem(w)) || joined.has(w)).length };
}

/** CVL-815: the share of a page's own address words that the search names ("/heatmaps" is all 'heatmap tools' names; a
 *  product page none; /heatmap-tools all of it). */
function pathFocus(keyword, url) {
  const words = tokens(pathWords(url));
  if (words.length === 0) return 0;
  const said = new Set(tokens(keyword).map(stem));
  return words.filter((w) => said.has(stem(w))).length / words.length;
}

/**
 * CVL-815 (6 Nov, convertlyft.example): 'heatmap tools' tied at 0.5 on 13 pages, "tools" alone clearing the bar, and the
 * first page in crawl order won. Pages rank by the search's meaning words first (a generic word never decides, and a
 * page sharing only generic words is no match), then by how much of the page's address is the topic, then by every word.
 */
function bestPage(keyword, pageSets, brandTerms = [], strict = false) {
  // CVL-830: the site's own name never decides, rule on or off: a branded search is ranked, and held to the bar, as its
  // unbranded words ("convertlyft heatmap tools" as "heatmap tools"). A search of the brand alone keeps its words.
  const brand = brandTokensIn(keyword, brandTerms);
  const bare = tokens(keyword).filter((t) => !brand.has(t)).join(' ') || keyword;
  let best = null;
  let rank = null;
  for (const p of pageSets) {
    if (strict && !holdsMeaning(p.strict, keyword, brandTerms)) continue;
    const s = overlap(bare, p.set);
    if (s < RELEVANCE) continue;
    const { words, held } = meaningHeld(p.strict, keyword, brandTerms);
    const r = [words ? held / words : s, pathFocus(bare, p.url), s]; // a search of generic words only ("free tools") maps by them
    if (r[0] === 0) continue;
    if (!rank || r[0] > rank[0] || (r[0] === rank[0] && (r[1] > rank[1] || (r[1] === rank[1] && r[2] > rank[2])))) { rank = r; best = p; }
  }
  return best;
}

/**
 * @param {object} input
 * @param {{url,title,h1,headings}[]} input.pages crawled pages
 * @param {{query,page,clicks,impressions,position,date?}[]} input.gsc Search Console rows (28d, aggregated per query+page)
 * @param {Record<string,{volume,difficulty,intent,refreshedAt?}>} input.enrichment provider rows keyed by normalised keyword
 * @param {string[]} input.brandTerms
 * @param {string[]} [input.tracked] keywords already in rank tracking
 * @param {{keyword,money?,pageUrl?}[]} [input.overrides] owner choices (mark not money, map to page)
 * @param {{keyword,pageUrl?,source?}[]} [input.added] keywords added by hand, from saved keywords, or the domain's ranked keywords (source 'search')
 * @param {Record<string,number>} [input.positions] latest tracked position per keyword
 * @param {Record<string,string>} [input.serpIntent] CVL-463: per search, the intent its stored results page shows (seo-serp-intent.mjs)
 * @param {boolean} [input.strictMap] CVL-463: a guessed page needs every meaning word (MAP_STRICT_FLAG)
 */
export function keywordsForSite(input) {
  const strict = input.strictMap === true;
  const brandTerms = input.brandTerms ?? [];
  // The strict set only when the rule is on: off, this path is what it was.
  // CVL-815: the strict set ranks every guess's meaning words; the rule (strict) is what requires them all.
  const pageSets = (input.pages ?? []).map((p) => ({ url: p.url, set: pageTokenSet(p), strict: strictPageSet(p) }));
  const enrichment = Object.fromEntries(Object.entries(input.enrichment ?? {}).map(([k, v]) => [norm(k), v]));
  const serpIntent = Object.fromEntries(Object.entries(input.serpIntent ?? {}).map(([k, v]) => [norm(k), v]));
  const tracked = new Set((input.tracked ?? []).map(norm));
  const overrides = new Map((input.overrides ?? []).map((o) => [norm(o.keyword), o]));
  const positions = Object.fromEntries(Object.entries(input.positions ?? {}).map(([k, v]) => [norm(k), v]));
  const rows = new Map();

  const row = (keyword, pageUrl) => {
    const k = norm(keyword);
    if (!k) return null;
    let r = rows.get(k);
    if (!r) {
      r = { keyword: k, pageUrl: pageUrl ?? null, sources: new Set(), gscClicks: 0, gscImpressions: 0, gscAvgPosition: null, gscDate: null, gapQuery: null };
      rows.set(k, r);
    } else if (!r.pageUrl && pageUrl) r.pageUrl = pageUrl;
    return r;
  };

  for (const p of input.pages ?? []) for (const t of crawlTopics(p, brandTerms)) row(t, p.url)?.sources.add('crawl');

  // Search Console: one row per query; page = the page with most impressions for it.
  const byQuery = new Map();
  for (const g of input.gsc ?? []) {
    const k = norm(g.query);
    if (!k) continue;
    const agg = byQuery.get(k) ?? { clicks: 0, impressions: 0, posWeighted: 0, pages: new Map(), date: null };
    const imp = Number(g.impressions) || 0;
    agg.clicks += Number(g.clicks) || 0;
    agg.impressions += imp;
    agg.posWeighted += (Number(g.position) || 0) * Math.max(imp, 1);
    agg.weight = (agg.weight ?? 0) + Math.max(imp, 1);
    agg.pages.set(g.page, (agg.pages.get(g.page) ?? 0) + imp);
    if (g.date && (!agg.date || g.date > agg.date)) agg.date = g.date;
    byQuery.set(k, agg);
  }
  for (const [k, agg] of byQuery) {
    const topPage = [...agg.pages.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const r = row(k, topPage);
    r.sources.add('gsc');
    r.gscClicks = agg.clicks;
    r.gscImpressions = agg.impressions;
    r.gscAvgPosition = Math.round((agg.posWeighted / agg.weight) * 10) / 10;
    r.gscDate = agg.date;
  }

  for (const a of input.added ?? []) row(a.keyword, a.pageUrl ?? null)?.sources.add(a.source ?? 'added');
  // CVL-399 #10a: where each row came from before tracking and search data add their marks — a search only the
  // crawl gave (a page heading) is told apart from one added by hand or one the site ranks for.
  const origin = new Map([...rows].map(([k, r]) => [k, new Set(r.sources)]));
  for (const k of tracked) row(k, null)?.sources.add('added');

  for (const k of Object.keys(enrichment)) rows.get(k)?.sources.add('search');

  const out = [];
  for (const r of rows.values()) {
    const o = overrides.get(r.keyword);
    if (o?.pageUrl) r.pageUrl = o.pageUrl;
    if (!r.pageUrl) r.pageUrl = bestPage(r.keyword, pageSets, brandTerms, strict)?.url ?? null;
    const e = enrichment[r.keyword] ?? null;
    // CVL-463 (owner 2026-10-31): the intent the stored results page shows, where we hold one; the provider's otherwise.
    const derived = serpIntent[r.keyword] ?? null;
    const intent = derived ?? e?.intent ?? null;
    // A shopping search goes to a shop page that matches at least as well as the blog post it landed on.
    if (!o?.pageUrl && MONEY_INTENTS.has(intent)) {
      const cur = overlap(r.keyword, pageSets.find((p) => p.url === r.pageUrl)?.set ?? new Set());
      const shop = pageSets.find((p) => shopBeatsArticle(p.url, r.pageUrl) && overlap(r.keyword, p.set) >= Math.max(cur, RELEVANCE)
        && (!strict || holdsMeaning(p.strict, r.keyword, brandTerms)));
      if (shop) r.pageUrl = shop.url;
    }
    const brand = isBrand(r.keyword, brandTerms);
    const pageSet = pageSets.find((p) => p.url === r.pageUrl)?.set;
    const onTopic = pageSet ? overlap(r.keyword, pageSet) >= RELEVANCE : false;
    // CVL-399 #10a: a tracked search whose ONLY source is the crawl (a page heading), that the search data answered
    // with no volume and Search Console never showed, is not money for being tracked: money rows are what gets tracked
    // next. A search added by hand or one the site ranks for keeps it, volume or not.
    const from = origin.get(r.keyword);
    const noDemand = from?.size === 1 && from.has('crawl') && e != null && vol(e.volume) == null;
    let money = !brand && ((tracked.has(r.keyword) && !noDemand) || (onTopic && MONEY_INTENTS.has(intent)));
    if (typeof o?.money === 'boolean') money = o.money && !brand;
    out.push({
      keyword: r.keyword,
      pageUrl: r.pageUrl,
      sources: [...r.sources],
      money,
      brand,
      onTopic,
      moneyOverride: typeof o?.money === 'boolean' ? o.money : null,
      tracked: tracked.has(r.keyword),
      volume: vol(e?.volume),
      difficulty: typeof e?.difficulty === 'number' ? e.difficulty : null,
      intent,
      intentSource: derived ? 'results_page' : e?.intent ? 'provider' : null,
      position: positions[r.keyword] ?? null,
      gscAvgPosition: r.gscAvgPosition,
      gscImpressions: r.gscImpressions,
      gscClicks: r.gscClicks,
      gscDate: r.gscDate,
      gapQuery: null,
      refreshedAt: e?.refreshedAt ?? null,
    });
  }

  // Gaps: Google shows a page for a query that shares no word with what the page targets.
  for (const r of out) {
    if (!r.sources.includes('gsc') || !r.pageUrl) continue;
    const set = pageSets.find((p) => p.url === r.pageUrl)?.set;
    if (set && overlap(r.keyword, set) === 0) r.gapQuery = r.keyword;
  }
  return out;
}

/**
 * CVL-463: keywordsForSite, and, while the rule is off, how many automatic mappings it would move to another page and
 * how many it would leave with no page: the per-site counts the owner sees before MAP_STRICT_FLAG goes on (the chain
 * keeps them in the run's enrich counts, never shown).
 */
export function mapKeywords(input) {
  const rows = keywordsForSite(input);
  if (input.strictMap === true) return { rows, wouldMove: 0, wouldUnmap: 0 };
  const strict = new Map(keywordsForSite({ ...input, strictMap: true }).map((r) => [r.keyword, r.pageUrl]));
  const changed = rows.filter((r) => strict.get(r.keyword) !== r.pageUrl);
  const wouldUnmap = changed.filter((r) => !strict.get(r.keyword)).length;
  return { rows, wouldMove: changed.length - wouldUnmap, wouldUnmap };
}
