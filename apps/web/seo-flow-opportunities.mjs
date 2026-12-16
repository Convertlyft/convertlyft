// SEO room rebuild (PRD 2026-10-07) — flow engine step 4: opportunities.
// Three sources, one money filter, one action each:
//   gap       — a used competitor ranks; we are absent or below 20
//   expansion — related keywords and questions around our money keywords
//   near-miss — Search Console avg. position 8–30 AND ≥10 impressions in 28 days
// priority = volume × winnability × money intent. Kept: top 500. Pure: no I/O.
import { norm, overlap, pageTokenSet, strictPageSet, shopBeatsArticle, tokens, variantKey, vol } from './seo-flow-text.mjs';
import { holdsMeaning } from './seo-flow-keywords.mjs';

export const KEEP = 500;
export const GAP_BELOW = 20;
export const NEAR_MISS = { from: 8, to: 30, minImpressions: 10 };
// Backlog 63: a search this hard, where no check has found the site, is not winnable now.
export const HARD_DIFFICULTY = 70;
const PAGE_MATCH = 0.5;

/** (1 − difficulty/100) × 1/(1 + max(0, position − 1)/10). Not ranking = 101. Unknown difficulty = 50. */
export function winnability(difficulty, position) {
  const kd = typeof difficulty === 'number' && Number.isFinite(difficulty) ? Math.min(100, Math.max(0, difficulty)) : 50;
  const pos = typeof position === 'number' && Number.isFinite(position) && position > 0 ? position : 101;
  return (1 - kd / 100) * (1 / (1 + Math.max(0, pos - 1) / 10));
}

/** 1.0 transactional, 0.8 commercial (or money by owner/tracking with no intent yet), 0 otherwise. */
export function moneyIntent(intent, moneyFlag = false) {
  if (intent === 'transactional') return 1;
  if (intent === 'commercial') return 0.8;
  if (intent == null && moneyFlag) return 0.8;
  return 0;
}

function mapPage(keyword, pageSets, min = PAGE_MATCH, allowed = () => true) {
  let best = null;
  let score = 0;
  for (const p of pageSets) {
    if (!allowed(p.url)) continue;
    const s = overlap(keyword, p.set);
    // Every caller here has money intent: on an equal match a shop page beats a blog post.
    if (s > score || (s > 0 && s === score && shopBeatsArticle(p.url, best))) { score = s; best = p.url; }
  }
  return score >= min ? best : null;
}

/**
 * CVL-399 #8: a rival domain's registered name — the label just before the public suffix ("hotjar.com" → hotjar,
 * "clarity.microsoft.com" → microsoft) — and its subdomain words (clarity), which name the rival only beside the
 * [removed when published: a note that named a real site or a private business detail]
 */
const SUFFIX_LABELS = new Set(['com', 'co', 'net', 'org', 'gov', 'edu', 'ac', 'ltd', 'plc']);
const HOST_LABELS = new Set(['www', 'm', 'app', 'apps', 'shop', 'store', 'blog', 'en', 'us', 'uk', 'help', 'support', 'docs', 'go', 'get', 'web']);
const nameLike = (l) => l.length > 2 && !l.includes('-') && !HOST_LABELS.has(l) && !SUFFIX_LABELS.has(l) && !/^\d+$/.test(l);
export function brandParts(domain) {
  const labels = String(domain ?? '').toLowerCase().split('.').filter(Boolean);
  labels.pop();
  while (labels.length > 1 && SUFFIX_LABELS.has(labels[labels.length - 1])) labels.pop();
  const name = labels.pop() ?? '';
  return { name: nameLike(name) ? name : null, subs: labels.filter(nameLike) };
}
/** Words that turn a rival's name into a search for something else ("hotjar alternative", "clarity vs hotjar"). */
const COMPARE_WORDS = new Set(['alternative', 'alternatives', 'vs', 'versus', 'competitor', 'competitors', 'compare', 'comparison', 'instead', 'replacement', 'like', 'similar']);
/**
 * CVL-399 #8: a search that starts with a rival's registered name ("hotjar pricing", "microsoft clarity"), or with one
 * of its subdomain words beside that name ("clarity microsoft"), AND that the rival itself ranks top 3 for in the stored
 * competitor data, wants the rival — unless a comparison word is in it. A dictionary word as a rival's name
 * [removed when published: a note that named a real site or a private business detail]
 * rival in the top 3 for that exact search, nothing is demoted. No rank data, no demotion. And a name that is a word
 * the site itself uses (its keywords, tracked searches, Search Console queries; comparison searches left out) is the
 * [removed when published: a note that named a real site or a private business detail]
 * @param {string[]} rivalDomains
 * @param {{domain,keyword,position}[]} rivalRanks stored competitor rankings
 * @param {string[]} [siteSearches] the site's own searches
 */
export const RIVAL_BRAND_TOP = 3;
export function rivalBrandOf(rivalDomains, rivalRanks = [], siteSearches = []) {
  const own = new Set(siteSearches.filter((k) => !norm(k).split(' ').some((w) => COMPARE_WORDS.has(w))).flatMap((k) => norm(k).split(' ')));
  const names = new Map();
  const subs = new Map();
  for (const d of rivalDomains) {
    const { name, subs: ss } = brandParts(d);
    if (!name || own.has(name)) continue;
    if (!names.has(name)) names.set(name, []);
    names.get(name).push(d);
    for (const sub of ss) subs.set(sub, [...(subs.get(sub) ?? []), name]);
  }
  const top = new Set((rivalRanks ?? []).filter((c) => Number(c.position) >= 1 && Number(c.position) <= RIVAL_BRAND_TOP)
    .map((c) => `${String(c.domain).toLowerCase()}|${norm(c.keyword)}`));
  return (keyword) => {
    const k = norm(keyword);
    const words = k.split(' ');
    if (words.some((w) => COMPARE_WORDS.has(w))) return null;
    const name = names.has(words[0]) ? words[0] : (subs.get(words[0]) ?? []).find((n) => words.includes(n));
    return (name && names.get(name).find((d) => top.has(`${d}|${k}`))) ?? null;
  };
}

/**
 * CVL-446 #11: one rival's own brand search, in a gap list where the rival's position is known: its registered name
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * @param {string} domain the rival
 * @param {string} keyword
 * @param {unknown} position the rival's position for it
 * @param {string[]} [siteSearches] the site's own searches
 */
export function isRivalBrandSearch(domain, keyword, position, siteSearches = []) {
  const { name } = brandParts(domain);
  const words = norm(keyword).split(' ');
  if (!name || !(Number(position) >= 1 && Number(position) <= RIVAL_BRAND_TOP) || words.some((w) => COMPARE_WORDS.has(w))) return false;
  const own = new Set(siteSearches.filter((k) => !norm(k).split(' ').some((w) => COMPARE_WORDS.has(w))).flatMap((k) => norm(k).split(' ')));
  if (own.has(name)) return false;
  return [1, 2, 3].some((n) => words.length >= n && words.slice(0, n).join('') === name);
}

const fmt = (n) => (Math.round(n * 10) / 10).toString();
const stem = (t) => t.replace(/s$/, '');

/**
 * ON-TOPIC (walkthrough 2026-10-08): a used rival's gap search counts only
 * when MORE than half of its topic words appear in one of the site's own
 * keywords (crawl, added, Search Console — brand terms left out). A broad rival
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * 318 → 183 (rings, earrings, bangles kept; gold-price pages dropped).
 * Location words are not topic words. A word is taken as a place when it is
 * in 30% of the site's keywords AND it is the ONLY word shared with them in
 * at least 3 gap searches, which is at least 30% of the gap searches carrying
 * [removed when published: a note that named a real site or a private business detail]
 * rides with other shared words, so it rarely qualifies.
 * No keywords yet → nothing to judge by → no filter.
 */
export function topicFilter(siteKeywords, gapKeywords) {
  const moneySets = siteKeywords.map((k) => new Set(tokens(k).map(stem)));
  if (moneySets.length === 0) return () => true;
  const moneyAll = new Set(moneySets.flatMap((s) => [...s]));
  const inMoney = (t) => moneySets.filter((m) => m.has(t)).length / moneySets.length;
  const carrying = new Map();
  const lone = new Map();
  for (const k of gapKeywords) {
    const set = new Set(tokens(k).map(stem));
    const shared = [...set].filter((t) => moneyAll.has(t));
    for (const t of set) carrying.set(t, (carrying.get(t) ?? 0) + 1);
    if (shared.length === 1) lone.set(shared[0], (lone.get(shared[0]) ?? 0) + 1);
  }
  const where = new Set([...lone].filter(([t, n]) => inMoney(t) >= 0.3 && n >= 3 && n / carrying.get(t) >= 0.3).map(([t]) => t));
  return (keyword) => {
    const topic = tokens(keyword).map(stem).filter((t) => !where.has(t));
    if (topic.length === 0) return false;
    // CVL-969: a one-letter word is part of what was searched ("plus g", "vitamin d"); tokens() drops it, so it counts in
    // the share here, or "plus g" reads as "plus" and matches any site keyword with "plus" in it. ("a" and "i" are stop words.)
    // Only a letter typed as its own word: norm() would split "u.k.", "d.c." or "e-commerce" into letters.
    const letters = String(keyword).toLowerCase().split(/\s+/).filter((t) => /^\p{L}$/u.test(t) && t !== 'a' && t !== 'i').length;
    return moneySets.some((m) => topic.filter((t) => m.has(t)).length / (topic.length + letters) > 0.5);
  };
}

/**
 * @param {object} input
 * @param {{url,title,h1,headings}[]} input.pages crawled pages
 * @param {boolean} [input.strictMap] CVL-463: a guessed page needs every meaning word (MAP_STRICT_FLAG)
 * @param {string[]} [input.brandTerms] the site's own brand words, which the rule does not require
 * @param {object[]} input.keywords rows from keywordsForSite
 * @param {{domain,keyword,position,volume,difficulty,intent,url?}[]} input.competitorKeywords ranked keywords of used competitors (+ SERP sightings)
 * @param {Record<string,number>} input.ownPositions our tracked position per keyword (101: a check did not find us)
 * @param {Record<string,number>} [input.ownMissDepth] CVL-399 #10d: how deep the newest check that did not find us read
 * @param {string[]} input.used used competitor domains
 * @param {{query,page,impressions,position}[]} input.gsc Search Console 28d rows
 * @param {{keyword,volume,difficulty,intent,kind:'related'|'question',seed}[]} input.expansion
 * @param {Date} input.now
 */
export function opportunities(input) {
  const pageSets = (input.pages ?? []).map((p) => ({ url: p.url, set: pageTokenSet(p) }));
  const known = new Map((input.keywords ?? []).map((k) => [norm(k.keyword), k]));
  const ownPos = Object.fromEntries(Object.entries(input.ownPositions ?? {}).map(([k, v]) => [norm(k), v]));
  const missDepth = Object.fromEntries(Object.entries(input.ownMissDepth ?? {}).map(([k, v]) => [norm(k), v]));
  // CVL-399 #10d: "not in the top N" with the depth the check really read (most read 10), never a guessed 100.
  const notFound = (k) => (missDepth[k] ? `not in the top ${missDepth[k]}` : null);
  const used = new Set((input.used ?? []).map((d) => String(d).toLowerCase()));
  const evidenceDate = (input.now instanceof Date ? input.now : new Date()).toISOString().slice(0, 10);
  const out = new Map();

  // S3b: one row per search however it is written (variantKey); the wording with the higher
  // priority stands for the rest.
  const put = (o) => {
    const key = variantKey(o.keyword) || o.keyword;
    const prev = out.get(key);
    if (!prev || (o.priority ?? -1) > (prev.priority ?? -1)) out.set(key, o);
  };
  // The page the closest existing keyword already targets beats a page whose
  // [removed when published: a note that named a real site or a private business detail]
  // CVL-791: two words of three is 2/3 exactly; 0.67 missed it ("seo checker tool" beside "free seo checker"). A 2/3 sibling
  // is the last guess, after the pages' own words: "free heatmap checker" is /heatmaps' title, not "free seo checker"'s page.
  const knownSets = [...known.values()].filter((k) => k.pageUrl).map((k) => ({ url: k.pageUrl, set: new Set(tokens(k.keyword).flatMap((t) => [t, t.replace(/s$/, '')])) }));
  // CVL-463 (owner 2026-10-31, review of #1894): a guess here is held to the same rule as the keyword list's.
  const strictSets = input.strictMap === true ? new Map((input.pages ?? []).map((p) => [p.url, strictPageSet(p)])) : null;
  const held = (k) => (strictSets ? (url) => strictSets.has(url) && holdsMeaning(strictSets.get(url), k, input.brandTerms ?? []) : undefined);
  const pageFor = (k) => {
    const kn = known.get(k);
    return kn?.pageUrl ?? mapPage(k, knownSets, 0.67, held(k)) ?? mapPage(k, pageSets, undefined, held(k)) ?? mapPage(k, knownSets, 2 / 3, held(k));
  };

  // Competitor gap.
  const best = new Map();
  for (const c of input.competitorKeywords ?? []) {
    if (!used.has(String(c.domain).toLowerCase())) continue;
    const k = norm(c.keyword);
    const b = best.get(k);
    if (!b || c.position < b.position) best.set(k, c);
  }
  const onTopic = topicFilter((input.keywords ?? []).filter((k) => !k.brand).map((k) => k.keyword), [...best.keys()]);
  for (const [k, c] of best) {
    if (!onTopic(c.keyword)) continue; // as typed: its one-letter words count (CVL-969); tokens() normalises the rest
    const mine = ownPos[k] ?? known.get(k)?.position ?? null;
    if (mine != null && mine <= GAP_BELOW) continue;
    const kn = known.get(k);
    if (kn?.brand || kn?.moneyOverride === false) continue;
    const intent = (kn?.intentSource === 'results_page' ? kn.intent : null) ?? c.intent ?? kn?.intent ?? null; // #1898 r1: a read page beats a label
    const mi = moneyIntent(intent, kn?.money);
    if (mi === 0) continue;
    const volume = vol(c.volume ?? kn?.volume);
    const difficulty = c.difficulty ?? kn?.difficulty ?? null;
    const w = winnability(difficulty, mine);
    const pageUrl = pageFor(k);
    put({
      keyword: k, pageUrl, action: pageUrl ? 'improve' : 'create', kind: 'gap', volume, difficulty, intent,
      position: mine, priority: volume == null ? null : volume * w * mi, impressions: kn?.gscImpressions ?? 0,
      reason: `${c.domain} ranks ${c.position}, ${mine != null && mine <= 100 ? `you rank ${mine}` : notFound(k) ? `you are ${notFound(k)}` : 'no check has found you for it'}`,
      evidenceDate,
    });
  }

  // Expansion (related + questions around our money keywords). Backlog 63: held
  // to the site's topic like the gap searches — a related search can drift far.
  const expansionOnTopic = topicFilter((input.keywords ?? []).filter((k) => !k.brand).map((k) => k.keyword), (input.expansion ?? []).map((e) => norm(e.keyword)));
  for (const e of input.expansion ?? []) {
    const k = norm(e.keyword);
    const kn = known.get(k);
    if (kn?.brand) continue;
    if (!kn && !expansionOnTopic(e.keyword)) continue; // as typed, like the gap searches (CVL-969)
    const intent = (kn?.intentSource === 'results_page' ? kn.intent : null) ?? e.intent ?? kn?.intent ?? null;
    const mi = moneyIntent(intent, false);
    if (mi === 0) continue;
    const mine = ownPos[k] ?? kn?.position ?? null;
    if (mine != null && mine <= 3) continue;
    const volume = vol(e.volume);
    const pageUrl = pageFor(k);
    put({
      keyword: k, pageUrl, action: pageUrl ? 'improve' : 'create', kind: e.kind === 'question' ? 'question' : 'expansion',
      volume, difficulty: e.difficulty ?? null, intent, position: mine,
      priority: volume == null ? null : volume * winnability(e.difficulty, mine) * mi, impressions: 0,
      reason: `${e.kind === 'question' ? 'question' : 'related'} to "${e.seed}"${volume ? `, ${volume}/mo` : ''}${pageUrl ? '' : ', no page covers it'}`,
      evidenceDate,
    });
  }

  // Search Console near-misses (aggregated per query).
  const gq = new Map();
  for (const g of input.gsc ?? []) {
    const k = norm(g.query);
    const a = gq.get(k) ?? { imp: 0, pw: 0, w: 0, page: g.page };
    const imp = Number(g.impressions) || 0;
    a.imp += imp; a.pw += (Number(g.position) || 0) * Math.max(imp, 1); a.w += Math.max(imp, 1);
    gq.set(k, a);
  }
  for (const [k, a] of gq) {
    const pos = a.pw / a.w;
    if (pos < NEAR_MISS.from || pos > NEAR_MISS.to || a.imp < NEAR_MISS.minImpressions) continue;
    const kn = known.get(k);
    if (!kn?.money) continue;
    const mi = moneyIntent(kn.intent, kn.money);
    const volume = vol(kn.volume);
    const tracked = kn.tracked === true;
    const pageUrl = kn.pageUrl ?? a.page ?? null;
    put({
      keyword: k, pageUrl, action: tracked ? 'improve' : 'track', kind: 'near-miss', volume, difficulty: kn.difficulty ?? null,
      intent: kn.intent ?? null, position: Math.round(pos * 10) / 10,
      priority: volume == null ? null : volume * winnability(kn.difficulty, pos) * mi, impressions: a.imp,
      reason: `Search Console avg. position ${fmt(pos)}, ${a.imp} impressions in 28 days`,
      evidenceDate,
    });
  }

  // Backlog 63: a search the site cannot win now ranks after every one it can.
  // Its priority is scaled under the lowest winnable one, keeping its own order.
  const rows = [...out.values()];
  const hard = rows.filter((o) => o.position == null && typeof o.difficulty === 'number' && o.difficulty >= HARD_DIFFICULTY);
  if (hard.length > 0) {
    const easy = rows.filter((o) => !hard.includes(o)).map((o) => o.priority).filter((p) => typeof p === 'number' && p > 0);
    const floor = easy.length > 0 ? Math.min(...easy) : null;
    const top = Math.max(0, ...hard.map((o) => o.priority ?? 0));
    for (const o of hard) {
      o.reason = `${o.reason}; hard to win now (difficulty ${Math.round(o.difficulty)}, ${notFound(o.keyword) ?? 'no position found'})`;
      if (floor !== null && top > 0 && o.priority != null) o.priority = (o.priority / top) * floor * 0.5;
    }
  }
  // CVL-399 #8: a rival's brand search (the rival ranks top 3 for it) ranks after every other row, keeping its own order.
  // A search the site tracks, has in its keyword list or gets Search Console impressions for is its own, never demoted.
  const ownSet = new Set([...known.keys(), ...gq.keys()]);
  const rivalBrand = rivalBrandOf([...new Set([...used, ...(input.competitorKeywords ?? []).map((c) => String(c.domain ?? '').toLowerCase())])], input.competitorKeywords, [...ownSet]);
  const branded = rows.filter((o) => !ownSet.has(o.keyword) && rivalBrand(o.keyword));
  if (branded.length > 0) {
    const rest = rows.filter((o) => !branded.includes(o)).map((o) => o.priority).filter((p) => typeof p === 'number' && p > 0);
    const floor = rest.length > 0 ? Math.min(...rest) : null;
    const top = Math.max(0, ...branded.map((o) => o.priority ?? 0));
    for (const o of branded) {
      o.reason = `${o.reason}; a rival's brand name (${rivalBrand(o.keyword)}): people searching it want that brand, not you`;
      if (floor !== null && top > 0 && o.priority != null) o.priority = (o.priority / top) * floor * 0.5;
    }
  }
  // No-volume rows go after every row with volume, ordered by impressions.
  return rows
    .sort((x, y) => (y.priority ?? -1) - (x.priority ?? -1) || y.impressions - x.impressions || x.keyword.localeCompare(y.keyword))
    .slice(0, KEEP);
}
