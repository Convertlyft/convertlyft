// ONLY SEARCHES ABOUT YOUR BUSINESS (SEO marginal gains S3b; owner rulings 2026-10-15, grill Q10).
//
// The rules (topicFilter, the site's own words) let through searches that share a word and nothing
// [removed when published: a note that named a real site or a private business detail]
// model is asked, per suggested search, whether this business would want to be found for it —
// relevant · unrelated. "unrelated" leaves the list; no answer (no key, a timeout) keeps the row:
// not measured is not a verdict. Background work: metered, never charged (0330).
import { askClosed } from './seo-jev.mjs';
import { recordVendorCall } from './vendor-calls.mjs';
import { getLocation } from './src/dashboard/seo/locations.js';

/** The relevance judgements' vendor_calls feature (background, never charged). */
export const FEATURE = 'seo-keyword-relevance';

// CVL-382: rewritten to the vendor's guidance (labelled state naming the market, { what, not_for },
// an "unclear" answer, no tail) and gated. Benchmarked 2026-10-17 on 163 searches (each site's own
// money/tracked searches vs other sites' money searches): the old question, acting on any
// "unrelated", dropped 4 of the 83 the business wants (yaluum, earlums, hair accessories tools,
// [removed when published: a note that named a real site or a private business detail]
export const RELEVANCE_QUESTION = 'Would the business in `business` want to be found on Google for `search`?';
export const RELEVANCE_CRITERIA = Object.freeze({
  relevant: { what: '`search` is for a product, service or topic that `business` sells, does or offers, even when worded differently from `business.found_on_google_for`.', not_for: 'A search that shares a word with `business.found_on_google_for` but is about a different product, service or topic.' },
  unrelated: { what: '`search` is for a product, service or topic that `business` does not sell, do or offer.', not_for: 'A search for something `business` sells, even when it adds a place, a brand, a price or a question.' },
  unclear: { what: '`search` is too vague or too short to tell what the searcher wants.', not_for: 'A search whose words say what the searcher is looking for.' },
});
export const RELEVANCE_ANSWERS = Object.freeze(Object.keys(RELEVANCE_CRITERIA));
/** A search leaves the list only when the model is at least this sure it is unrelated. */
export const RELEVANCE_MIN_CONFIDENCE = 0.8;
/** The highest-priority suggestions judged per market per run. */
export const MAX_JUDGED = 80;
const AT_ONCE = 6;

/**
 * The business, as the question states it: its address, its own words, its type, what it ranks for.
 * @param {{ host: string, overview?: string, positioning?: string, siteType?: string | null, money?: string[] }} b
 */
export function businessState({ host, overview = '', positioning = '', siteType = null, money = [] }) {
  return [
    `BUSINESS: ${host}`,
    overview || positioning ? `In its own words: ${String(`${overview} ${positioning}`).trim().slice(0, 800)}` : null,
    siteType ? `Kind of site: ${siteType}` : null,
    money.length ? `It is found on Google for: ${money.slice(0, 12).join('; ')}` : null,
  ].filter(Boolean).join('\n');
}

/**
 * The business as the relevance and rival questions state it: a labelled object.
 * @param {{ host: string, overview?: string, positioning?: string, siteType?: string | null, money?: string[] }} b
 * @param {string | null} [market] the SEO page's market, as a country name
 */
export function businessObject({ host, overview = '', positioning = '', siteType = null, money = [] }, market = null) {
  const ownWords = `${overview} ${positioning}`.trim();
  return {
    domain: host,
    market,
    ...(ownWords ? { in_its_own_words: ownWords.slice(0, 800) } : {}),
    kind_of_site: siteType,
    found_on_google_for: money.slice(0, 12),
  };
}

/**
 * The suggestions to keep: everything except the top MAX_JUDGED the model is sure are unrelated.
 * @template {{ keyword: string }} R
 * @param {R[]} rows ordered by priority
 * @param {object} business businessObject(...)
 * @param {(question: string, state: object, answers: readonly string[], opts?: { criteria?: object, onScores?: (s: { confidence: number | null }) => void }) => Promise<string | null>} ask
 * @returns {Promise<{ kept: R[], unrelated: string[] }>}
 */
export async function keepRelevant(rows, business, ask) {
  const judged = rows.slice(0, MAX_JUDGED);
  const unrelated = new Set();
  for (let i = 0; i < judged.length; i += AT_ONCE) {
    const batch = judged.slice(i, i + AT_ONCE);
    const sure = await Promise.all(batch.map(async (r) => {
      let confidence = null;
      const a = await ask(RELEVANCE_QUESTION, { business, search: r.keyword }, RELEVANCE_ANSWERS,
        { criteria: RELEVANCE_CRITERIA, onScores: (s) => { confidence = s.confidence; } }).catch(() => null);
      return a === 'unrelated' && confidence !== null && confidence >= RELEVANCE_MIN_CONFIDENCE;
    }));
    batch.forEach((r, j) => { if (sure[j]) unrelated.add(r.keyword); });
  }
  return { kept: rows.filter((r) => !unrelated.has(r.keyword)), unrelated: [...unrelated] };
}

/** The live asker: the .mjs judgement client, each call one background vendor_calls row. The optional
 *  fourth argument carries described criteria and a hook for the vendor's confidence (CVL-382). */
export function relevanceAsker({ env, fetchImpl, record }) {
  return (question, state, answers, { criteria, onScores } = {}) => askClosed(question, state, answers,
    { env, fetchImpl, onScores, onCall: (facts) => record({ ...facts, actionKind: 'background', billedTo: 'convertlyft' }) }, criteria);
}

/** The business's facts, read from the site's own context. */
async function businessParts({ q, ws, own, keywords }) {
  const [ctx] = await q('select overview, positioning from seo_site_context where workspace_id = $1', [ws]);
  const [st] = await q('select type from site_types where workspace_id = $1', [ws]).catch(() => []);
  return { host: own, overview: ctx?.overview ?? '', positioning: ctx?.positioning ?? '', siteType: st?.type ?? null, money: keywords.filter((k) => k.money).map((k) => k.keyword) };
}
const askerFor = ({ ask, env, fetchImpl, pool, ws }) => ask ?? relevanceAsker({ env, fetchImpl: fetchImpl ?? fetch, record: (facts) => recordVendorCall(pool, { ...facts, workspaceId: ws, feature: FEATURE }) });

// ── S3c: the right page ─────────────────────────────────────────────────────

/** One page however its address is written: no scheme, no www, no query or fragment, no trailing slash. */
export const pageKey = (url) => String(url).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '');

export const BEST_PAGE_QUESTION =
  'Which numbered PAGE of this site is the one that should rank for the SEARCH? Answer with its number, '
  + 'or 0 if none of them is about it.';
/** Candidates per search, and searches judged per run. */
export const BEST_PAGE_CANDIDATES = 5;
export const MAX_PLACED = 30;
/** CVL-388 S4: act only on a page picked this sure. Benched 2026-10-18 on 385 Search Console searches
 *  (truth: the page Google shows most): acting on any answer placed 221 right, the rules alone 225,
 *  this floor with the rules' choice otherwise 237. A reworded question did no better (219 vs 221). */
export const BEST_PAGE_MIN_CONFIDENCE = 0.8;
const words = (s) => new Set(String(s ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)));

/**
 * The site's pages most likely to be about a search, by shared words in address and title.
 * @template {{ url: string, title?: string | null }} P
 * @param {string} keyword @param {P[]} pages @param {number} [n]
 * @returns {(P & { hits: number })[]}
 */
export function candidatePages(keyword, pages, n = BEST_PAGE_CANDIDATES) {
  const kw = words(keyword);
  return pages
    .map((p) => ({ ...p, hits: [...words(`${p.url} ${p.title ?? ''}`)].filter((w) => kw.has(w)).length }))
    .filter((p) => p.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.url.length - b.url.length)
    .slice(0, n);
}

/**
 * The model picks which page should rank for each of the top MAX_PLACED improve/create suggestions.
 * Only a page picked at BEST_PAGE_MIN_CONFIDENCE moves a row; "0" (none), a less sure answer or no
 * answer leaves the rules' choice. Mutates `rows`.
 * @param {{ keyword: string, pageUrl: string | null, action: string }[]} rows
 * @param {{ url: string, title?: string | null }[]} pages
 * @param {string} business
 * @param {(question: string, state: string, answers: readonly string[], opts?: { onScores?: (s: { confidence: number | null }) => void }) => Promise<string | null>} ask
 */
export async function placeOnPages(rows, pages, business, ask) {
  let moved = 0;
  for (const r of rows.filter((x) => x.action === 'improve' || x.action === 'create').slice(0, MAX_PLACED)) {
    const cands = candidatePages(r.keyword, pages);
    if (cands.length === 0) continue;
    const list = cands.map((p, i) => `${i + 1}. ${p.url}${p.title ? ` — ${p.title}` : ''}`).join('\n');
    const answers = ['0', ...cands.map((_, i) => String(i + 1))];
    let confidence = null;
    const a = await ask(BEST_PAGE_QUESTION, `${business}

PAGES:
${list}

SEARCH: ${r.keyword}`, answers, { onScores: (sc) => { confidence = sc.confidence; } }).catch(() => null);
    if (a === null || a === '0' || confidence === null || confidence < BEST_PAGE_MIN_CONFIDENCE) continue;
    const pick = cands[Number(a) - 1]?.url ?? null;
    if (!pick || pick === r.pageUrl) continue;
    r.pageUrl = pick;
    r.action = 'improve';
    moved += 1;
  }
  return moved;
}

/**
 * The chain's opportunities step, after the rules: unrelated searches leave (S3b), then each top
 * suggestion is placed on the page that should rank (S3c). `ask` overrides the live asker (tests).
 * @param {{ q: (sql: string, params?: unknown[]) => Promise<any[]>, pool: { query: Function }, env: Record<string, string | undefined>, ws: string, own: string,
 *           keywords: { keyword: string, money?: boolean }[], rows: { keyword: string, pageUrl: string | null, action: string }[], market?: number | null,
 *           crawled?: { url: string, title?: string | null }[], ask?: Function | null, fetchImpl?: typeof fetch | null }} deps
 */
export async function judgeOpportunities({ q, pool, env, ws, own, keywords, rows, market = null, crawled = [], ask = null, fetchImpl = null }) {
  const parts = await businessParts({ q, ws, own, keywords });
  const business = businessState(parts);
  const asker = askerFor({ ask, env, fetchImpl, pool, ws });
  const out = await keepRelevant(rows, businessObject(parts, market == null ? null : getLocation(market)?.label ?? null), asker);
  // CVL-389: page_types keeps no title (its facts are type scores), so the shortlist and the question
  // saw URLs only. The titles come from the crawl rows the chain already reads. Benchmarked
  // 2026-10-17 on 424 Search Console searches (truth: the page Google sent the clicks to): URLs only
  // 167 right, with titles 213; the right page reaches the shortlist 315 times instead of 193.
  const titles = new Map((crawled ?? []).filter((p) => p?.url && p.title).map((p) => [pageKey(p.url), p.title]));
  const pages = (await q(`select url from page_types where workspace_id = $1 and url is not null limit 2000`, [ws]).catch(() => []))
    .map((p) => ({ url: p.url, title: titles.get(pageKey(p.url)) ?? null }));
  const placed = pages.length ? await placeOnPages(out.kept, pages, business, asker) : 0;
  return { ...out, placed };
}

// ── S3c: the real competitors (rewritten CVL-382) ───────────────────────────
//
// What a rival IS to this business, from the rival's own words on the result page we bought
// (seo_competitor_sightings.title/snippet, 0372). Benchmarked 2026-10-17 on 60 labelled rivals: the
// first version (two answers, a bare domain) was right on 44; this one on 60, and at confidence
// >= 0.9 on 47 of 47. Wording follows the vendor's guidance: a short question naming its fields,
// a labelled object for state, { what, not_for } per answer, a "too little to tell" answer, and no
// "answer with one word" tail. Reversing the answer order moved none of the 60.
//
// THE MARKET IS THE SEO PAGE'S (owner 2026-10-17): a rival is judged against the country the market
// tracks (seo_rank_targets.location_code). Same benchmark, market-aware: at >= 0.9, 33 of 33 right;
// overseas sellers whose words name no country stay below the floor and keep the rules' row.
//
// ACTS ONLY WHEN SURE. Below RIVAL_MIN_CONFIDENCE, "unclear", no confidence or no answer, the row
// stays as the rules scored it: not measured is not a verdict. A pinned rival is never asked.

export const RIVAL_QUESTION = 'What is `rival` to the business in `our_site`?';
export const RIVAL_CRITERIA = Object.freeze({
  competitor: { what: 'A business selling the same kind of product or service as `our_site` to customers in `our_site.market`.', not_for: 'A site that sells something different but ranks for some of the same searches.' },
  other_market: { what: 'A business selling the same kind of product or service as `our_site`, but to customers outside `our_site.market`.', not_for: 'A business that also sells to customers in `our_site.market`, including international brands that ship or have stores there.' },
  marketplace_or_social: { what: 'A marketplace, social network, video, forum or listing site where many sellers or people post.', not_for: 'A single business, even a large one, that sells its own range.' },
  government: { what: 'A government body, court, ministry or official government services centre.', not_for: 'A private firm that offers help with government paperwork.' },
  unrelated: { what: 'A business that sells something different from `our_site`.', not_for: 'A business selling the same kind of product or service, wherever its customers are.' },
  unclear: { what: '`rival` gives too little information to tell what it sells.', not_for: 'A rival whose own words say what it sells.' },
});
export const RIVAL_ANSWERS = Object.freeze(Object.keys(RIVAL_CRITERIA));
export const RIVAL_MIN_CONFIDENCE = 0.9;
export const RIVAL_UNRELATED_REASON = 'Ranks for some of your searches, but is not in the same business (estimate).';
export const RIVAL_OTHER_MARKET_REASON = 'Sells what you sell, but not to customers in this market (estimate).';
/** The reasons the room hides behind "Show N not competing with you". */
export const RIVAL_HIDDEN_REASONS = Object.freeze([RIVAL_UNRELATED_REASON, RIVAL_OTHER_MARKET_REASON]);
/** A verdict that is not "competitor" moves the rival out of the business lane, never into the used set. */
export const RIVAL_MOVES = Object.freeze({
  unrelated: { lane: 'business', reason: RIVAL_UNRELATED_REASON },
  other_market: { lane: 'business', reason: RIVAL_OTHER_MARKET_REASON },
  marketplace_or_social: { lane: 'directory', reason: 'A marketplace or social site where many sellers post, not one business (estimate).' },
  government: { lane: 'authority', reason: 'A government or official site, not a business (estimate).' },
});
export const MAX_RIVALS = 15;

/** The rival as the question states it: its domain and what it said about itself, when we have it. */
export function rivalState(business, rival, words, market = null) {
  return { our_site: businessObject(business, market), rival: { domain: rival.domain, its_own_words: words ?? null } };
}

/**
 * The top business rivals, judged; a sure non-competitor stops qualifying, stops being used and
 * moves lane (RIVAL_MOVES). Mutates `scored`; returns how many rows moved.
 * @typedef {{ domain: string, lane: string, score?: number | null, qualifies: boolean, state?: string | null, reason?: string | null, sharedMoney?: number }} Rival
 * @param {{ q: (sql: string, params?: unknown[]) => Promise<any[]>, pool: { query: Function }, env: Record<string, string | undefined>, ws: string, own: string,
 *           keywords: { keyword: string, money?: boolean }[], scored: { rows: Rival[], used: string[] }, market?: number | null, ask?: Function | null, fetchImpl?: typeof fetch | null }} deps
 */
export async function judgeRivals({ q, pool, env, ws, own, keywords, scored, market = null, ask = null, fetchImpl = null }) {
  const business = await businessParts({ q, ws, own, keywords });
  const marketName = market == null ? null : getLocation(market)?.label ?? null;
  const asker = askerFor({ ask, env, fetchImpl, pool, ws });
  const used = new Set(scored.used);
  const judged = scored.rows
    .filter((r) => r.lane === 'business' && (r.qualifies || used.has(r.domain)) && r.state !== 'pinned')
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .slice(0, MAX_RIVALS);
  if (judged.length === 0) return 0;
  const words = new Map((await q(
    `select distinct on (domain) domain, title, snippet from seo_competitor_sightings
      where workspace_id = $1 and domain = any($2::text[]) and title is not null order by domain, observed_at desc`,
    [ws, judged.map((r) => r.domain)]).catch(() => [])).map((w) => [w.domain, [w.title, w.snippet].filter(Boolean).join(' — ').slice(0, 600)]));
  let moved = 0;
  for (let i = 0; i < judged.length; i += AT_ONCE) {
    const batch = judged.slice(i, i + AT_ONCE);
    const verdicts = await Promise.all(batch.map(async (r) => {
      let confidence = null;
      const answer = await asker(RIVAL_QUESTION, rivalState(business, r, words.get(r.domain), marketName), RIVAL_ANSWERS,
        { criteria: RIVAL_CRITERIA, onScores: (s) => { confidence = s.confidence; } }).catch(() => null);
      return confidence !== null && confidence >= RIVAL_MIN_CONFIDENCE ? RIVAL_MOVES[answer] ?? null : null;
    }));
    batch.forEach((r, j) => {
      const move = verdicts[j];
      if (!move) return;
      r.lane = move.lane;
      r.label = move.lane;
      r.qualifies = false;
      r.reason = move.reason;
      if (r.state === 'auto') r.state = 'none'; // the room shows a stored 'auto' as in use
      used.delete(r.domain);
      moved += 1;
    });
  }
  scored.used = [...used];
  return moved;
}
