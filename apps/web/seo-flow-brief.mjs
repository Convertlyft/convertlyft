// SEO room rebuild (PRD 2026-10-07) — flow engine step 5: competitor page brief.
// Facts from the top 3–5 ranking pages (crawled via the spider in list mode),
// diffed against our page. Fewer than 3 crawled → no checklist. Touch-ups #9
// (2026-10-12): an item needs max(2, ceil(0.6 × pages read)) agreeing pages;
// topics agree on a LOOSE match (≥2 shared content words, stemmed) instead of
// identical heading-word sets; the title and H1 carry a keyword check.
// Structure and topics only — competitor text is never copied (see noCopy).
// Pure: no I/O.
import { hostOf, norm, tokens, variantKey } from './seo-flow-text.mjs';
import { isBoilerplate } from './seo-flow-keywords.mjs';

export const MIN_AGREE = 3;
/** S1b (2026-10-15): two readable pages still make a brief, marked lower confidence — never an empty one. */
export const MIN_READ = 2;
export const MIN_SHARE = 0.6;
export const MAX_PAGES = 5;

const LENGTH_BANDS = [
  [0, 300, 'under 300'], [300, 600, '300–600'], [600, 1000, '600–1,000'], [1000, 1500, '1,000–1,500'],
  [1500, 2500, '1,500–2,500'], [2500, Infinity, 'over 2,500'],
];
const band = (n) => LENGTH_BANDS.find(([a, b]) => n >= a && n < b);

// Backlog 71: the menu and footer every site carries are not topics of the page.
const CHROME_HEADING = /^(quick|useful|important|helpful) links$|^(follow|find|connect with|contact|call|email|reach|join) us\b|^(get|stay) in touch$|^stay connected$|^newsletter|^subscribe|^(about|about us|our company|company|who we are)$|^our (services|products|team|offices?|locations?)$|^(services|products|resources|support|help|legal|links|menu|navigation|social( media)?|categories|tags|archives|recent posts|related posts|latest (news|posts)|share( this)?|office hours|opening hours|working hours|address|location|copyright)$/;
const isChrome = (h) => CHROME_HEADING.test(norm(h)) || isBoilerplate(h);

/** Topic of a heading: its meaningful words, sorted, so "Fees & timing" ≈ "Timing and fees". Menu and footer headings have none. */
const topicKey = (h) => (isChrome(h) ? '' : tokens(h).filter((t) => t.length > 2).sort().join(' '));
const questionKey = (q) => norm(q).replace(/\?$/, '');

/** Touch-ups #9: the agreement bar for n pages read. */
export const agreeNeeded = (n) => Math.max(2, Math.ceil(MIN_SHARE * n));

/** Simple stemming: "sizes" → "size", "fees" → "fee", "sizing" → "siz". Enough to match headings; not a linguist. */
function stem(w) {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}
const stems = (s) => new Set(tokens(s).filter((t) => t.length > 2).map(stem));
const shared = (a, b) => { let n = 0; for (const w of a) if (b.has(w)) n++; return n; };
/** Two headings are one topic when their keys are equal or they share ≥2 content words. */
const sameTopic = (a, b) => (a.key && a.key === b.key) || shared(a.stems, b.stems) >= 2;

/** Topic clusters across pages: each keeps its first heading (normalised) and the pages that cover it. */
function topicClusters(pages) {
  const clusters = [];
  pages.forEach((p, i) => {
    for (const h of p.facts?.headings ?? []) {
      const key = topicKey(h);
      if (!key) continue;
      const t = { key, stems: stems(h), item: norm(h) };
      const c = clusters.find((x) => sameTopic(x, t));
      if (c) c.pages.add(i); else clusters.push({ ...t, pages: new Set([i]) });
    }
  });
  return clusters;
}

/** Every search word (stemmed) appears in the text. */
function carries(text, keyword) {
  const want = stems(keyword);
  const have = stems(text ?? '');
  return want.size > 0 && [...want].every((w) => have.has(w));
}

function agreeing(pages, pick) {
  const counts = new Map();
  for (const p of pages) for (const v of new Set(pick(p.facts ?? {}))) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return counts;
}

/**
 * @param {object} input
 * @param {string} input.keyword
 * @param {{url,crawlStatus:'ok'|'blocked'|'timeout'|'error',facts?}[]} input.topPages ranked URLs (first 5 used)
 * @param {{title,meta,headings,wordCount,questions,schemaTypes}|null} input.ownPage facts of our mapped page; null = create page
 * @param {{keyword,volume,urlCount}[]} [input.competitorKeywords] keywords the top pages rank for (page intersection)
 * @param {string[]} [input.questions] People Also Ask from the SERP already bought
 */
/**
 * S3b (2026-10-15): the ways one search is written become one row — the highest-volume wording,
 * with the rest under `variants` — so an owner decides once, not five times ("funnel google
 * analytics", "funnels google analytics", "funnel in google analytics" …). A variant of the
 * brief's own search is dropped.
 */
export function mergeVariants(rows, primary = '') {
  const own = variantKey(primary);
  const byKey = new Map();
  for (const r of rows) {
    const key = variantKey(r.keyword) || r.keyword;
    if (key === own) continue;
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, { ...r, variants: [] }); continue; }
    const [keep, other] = (r.volume ?? -1) > (prev.volume ?? -1) ? [{ ...r, variants: prev.variants }, prev] : [prev, r];
    keep.variants = [...keep.variants, other.keyword];
    byKey.set(key, keep);
  }
  return [...byKey.values()];
}

export function briefFor(input) {
  const top = (input.topPages ?? []).slice(0, MAX_PAGES);
  const crawled = top.filter((p) => p.crawlStatus === 'ok' && p.facts);
  const blocked = top.filter((p) => p.crawlStatus !== 'ok').length;
  const n = crawled.length;
  const own = input.ownPage ?? {};
  const passes = (c) => n >= MIN_READ && c >= agreeNeeded(n);
  const checklist = [];

  if (n >= MIN_READ) {
    const ownQ = new Set((own.questions ?? []).map(questionKey));
    for (const [q, c] of agreeing(crawled, (f) => (f.questions ?? []).map(questionKey))) {
      if (passes(c) && !ownQ.has(q)) checklist.push({ kind: 'question', item: q, agree: c, of: n, yours: false });
    }
    const ownS = new Set(own.schemaTypes ?? []);
    for (const [s, c] of agreeing(crawled, (f) => f.schemaTypes ?? [])) {
      if (passes(c) && !ownS.has(s)) checklist.push({ kind: 'schema', item: s, agree: c, of: n, yours: false });
    }
    const ownTopics = (own.headings ?? []).map((h) => ({ key: topicKey(h), stems: stems(h) })).filter((t) => t.key);
    for (const t of topicClusters(crawled)) {
      if (passes(t.pages.size) && !ownTopics.some((o) => sameTopic(o, t))) checklist.push({ kind: 'topic', item: t.item, agree: t.pages.size, of: n, yours: false });
    }
    for (const field of ['title', 'h1']) {
      const c = crawled.filter((p) => carries(p.facts?.[field], input.keyword)).length;
      if (passes(c) && !carries(own[field], input.keyword)) checklist.push({ kind: field, item: norm(input.keyword), agree: c, of: n, yours: false });
    }
    const bands = agreeing(crawled, (f) => (typeof f.wordCount === 'number' ? [band(f.wordCount)?.[2]] : []));
    for (const [b, c] of bands) {
      const [lo, hi] = LENGTH_BANDS.find((x) => x[2] === b);
      // Backlog 71: an open-ended band ("over 2,500") is never set as a goal; length is a signal, not a target.
      if (hi === Infinity) continue;
      if (passes(c) && (own.wordCount ?? 0) < lo) checklist.push({ kind: 'length', item: `${b} words`, agree: c, of: n, yours: own.wordCount ?? 0 });
    }
    checklist.sort((a, b) => b.agree - a.agree || a.kind.localeCompare(b.kind));
  }

  const primary = norm(input.keyword);
  const supporting = [];
  const spinoffs = [];
  for (const k of input.competitorKeywords ?? []) {
    const kn = norm(k.keyword);
    if (kn === primary) continue;
    const shares = tokens(kn).some((t) => tokens(primary).includes(t));
    // Ranked on by ≥2 of the top pages and on-topic → same page; otherwise its own page.
    if ((k.urlCount ?? 0) >= 2 && shares) supporting.push({ keyword: kn, volume: k.volume ?? null });
    else if (!shares) spinoffs.push({ keyword: kn, volume: k.volume ?? null });
  }
  const related = [];
  if (n > 0) {
    const ownT = new Set((own.headings ?? []).map(topicKey));
    for (const [t, c] of agreeing(crawled, (f) => (f.headings ?? []).map(topicKey))) if (t && c >= 2 && !ownT.has(t)) related.push(t);
  }

  return {
    keyword: primary,
    evidence: { crawled: n, blocked, lowConfidence: n >= MIN_READ && n < MIN_AGREE },
    status: n < MIN_READ ? 'not-enough-evidence' : 'ready',
    checklist,
    groups: { primary, supporting: mergeVariants(supporting, primary), questions: input.questions ?? [], related, spinoffs: mergeVariants(spinoffs, primary) },
  };
}

/**
 * Drop any suggested line that equals (normalised) a competitor's extracted text.
 * Written suggestions must be ours, never copied. Returns the cleaned suggestions.
 */
export function noCopy(suggestions, topPages) {
  if (!suggestions) return suggestions;
  const theirs = new Set();
  for (const p of topPages ?? []) {
    const f = p.facts ?? {};
    for (const s of [f.title, f.meta, ...(f.headings ?? []), ...(f.questions ?? [])]) if (s) theirs.add(norm(s));
  }
  const keep = (s) => s && !theirs.has(norm(s));
  return {
    title: keep(suggestions.title) ? suggestions.title : null,
    meta: keep(suggestions.meta) ? suggestions.meta : null,
    outline: (suggestions.outline ?? []).filter(keep),
    questions: (suggestions.questions ?? []).filter(keep),
    schema: suggestions.schema ?? [],
  };
}

/**
 * Touch-ups #9: the pages we could not read, as ONE plain line — never a
 * caption per address. Pending pages are still being read, not failures.
 */
export function failureNote(topUrls) {
  const failed = (topUrls ?? []).filter((t) => t.crawlStatus && t.crawlStatus !== 'ok' && t.crawlStatus !== 'pending');
  if (failed.length === 0) return null;
  const blocked = failed.filter((t) => t.crawlStatus === 'blocked').length;
  // CVL-788 (Orch review of #2299): a breadcrumb's page that was not the result's own loaded fine; it is said apart.
  const mismatched = failed.filter((t) => t.crawlStatus === 'mismatch').length;
  const unloaded = failed.length - blocked - mismatched;
  return {
    failed: failed.length, blocked, unloaded, mismatched,
    domains: [...new Set(failed.map((t) => hostOf(t.domain || t.url)))],
    text: `${failed.length} ${failed.length === 1 ? 'page' : 'pages'} couldn't be read (${blocked} blocked us, ${unloaded} didn't load${mismatched ? `, ${mismatched} ${mismatched === 1 ? "wasn't" : "weren't"} the result's own page` : ''})`,
  };
}

/**
 * Touch-ups #9, "Use page titles only": when fewer than 3 pages were read, the
 * one comparison the titles we hold still support — does ours carry the search
 * words most of theirs do. Same agreement bar, over the titles counted.
 */
/** @param {{ keyword: string, titles?: string[], ownTitle?: string | null }} input */
export function titlesOnly({ keyword, titles = [], ownTitle = null }) {
  const t = titles.filter(Boolean);
  const checklist = [];
  if (t.length >= 2) {
    const c = t.filter((x) => carries(x, keyword)).length;
    if (c >= agreeNeeded(t.length) && !carries(ownTitle, keyword)) checklist.push({ kind: 'title', item: norm(keyword), agree: c, of: t.length, yours: false });
  }
  return { of: t.length, checklist };
}

/**
 * CVL-482 2.1 (salvaged from #1268/#821): whether a crawled page now shows one checklist item, by the same test that
 * put the item on the list. `facts` is the spider's page facts (title, h1, headings, questions, schemaTypes, wordCount).
 */
export function seenOnPage(c, facts) {
  if (!facts) return false;
  if (c.kind === 'title' || c.kind === 'h1') return carries(facts[c.kind], c.item);
  if (c.kind === 'question') return (facts.questions ?? []).some((q) => questionKey(q) === c.item);
  if (c.kind === 'schema') return (facts.schemaTypes ?? []).includes(c.item);
  if (c.kind === 'topic') {
    const t = { key: topicKey(c.item), stems: stems(c.item) };
    return (facts.headings ?? []).some((h) => sameTopic({ key: topicKey(h), stems: stems(h) }, t));
  }
  if (c.kind === 'length') {
    const lo = LENGTH_BANDS.find((b) => b[2] === String(c.item).replace(/ words$/, ''))?.[0];
    return lo != null && typeof facts.wordCount === 'number' && facts.wordCount >= lo;
  }
  return false;
}
