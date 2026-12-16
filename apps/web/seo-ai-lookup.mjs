// SEO wave 4 (B) — AI VISIBILITY, IN DEPTH. The requests one check sends and
// the readers that turn the replies into what we store. Pure: no network, no
// database; `tests/seo-ai-lookup.test.ts` holds it.
//
// open-seo's Brand Lookup is the base (src/server/features/ai-search/services/
// brandLookup.ts, brandLookupShaping.ts, shareOfVoice.ts, citedSources.ts and
// src/server/lib/dataforseo/ai.ts): per answer source, the mention count and
// AI search volume (target_metrics), the pages cited most (top_mentioned_pages),
// the answers themselves with the question behind each (search_mentions), and,
// when rivals are named, one comparison call (multi_target_metrics) for share
// of voice. Names are the provider’s 2026 ones (S0-ai-mention-endpoints.md):
// totals moved to aggregated_metrics, a page is `page`, a target set is `key`.
// What differs, on purpose:
//   - the owner picks the country, from the database's own free list
//     (seo-ai-locations.mjs); open-seo fixes it to the United States;
//   - nothing runs on page open; the price is said first and reserved;
//   - every reply is stored with the day we asked, so reading it again is free
//     and an empty reply stays an empty reply, dated, never a zero.
import { LLM_MENTIONS_SEARCH_PATH, normaliseDomain } from './seo-client.mjs';
import { DOMAIN_RE } from './seo-guards.mjs';
import { aiLocation, aiPlatformsFor } from './seo-ai-locations.mjs';

export const AI_LOOKUP_ROWS = 50; // answers asked for per source; the row price is per answer
export const AI_LOOKUP_SOURCES = 10; // pages asked of top_mentioned_pages
export const AI_LOOKUP_MAX_RIVALS = 5; // open-seo's cap, inside the call's 10 groups
const QUESTION_CHARS = 500;
const TITLE_CHARS = 200;
const BRANDS_PER_ANSWER = 20;
const QUESTIONS_PER_SOURCE = 5;

export const AI_MENTIONS_PATH = LLM_MENTIONS_SEARCH_PATH; // the same endpoint the older check asks
export const AI_AGGREGATED_PATH = '/ai_optimization/llm_mentions/target_metrics/live';
export const AI_TOP_PAGES_PATH = '/ai_optimization/llm_mentions/top_mentioned_pages/live';
export const AI_CROSS_PATH = '/ai_optimization/llm_mentions/multi_target_metrics/live';

/** The answer sources, as the owner reads them. */
export const AI_SOURCE_LABELS = Object.freeze({ google: 'Google AI Overview', chat_gpt: 'ChatGPT' });

/** A domain target, as open-seo builds it (buildLlmTarget): subdomains in, matched anywhere. */
export const llmTarget = (domain) => ({ domain, include_subdomains: true, search_filter: 'include', search_scope: ['any'] });

const where = (platform, place) => ({ platform, location_code: place.location, language_code: place.language });

export const mentionsTask = (domain, platform, place) =>
  [{ target: [llmTarget(domain)], ...where(platform, place), limit: AI_LOOKUP_ROWS }];
export const aggregatedTask = (domain, platform, place) =>
  [{ target: [llmTarget(domain)], ...where(platform, place) }]; // target_metrics refuses internal_list_limit (40501, live 2026-10-08)
export const topPagesTask = (domain, platform, place) =>
  [{ target: [llmTarget(domain)], ...where(platform, place), links_scope: 'sources', limit: AI_LOOKUP_SOURCES, internal_list_limit: 5 }];
export const crossTask = (domain, rivals, platform, place) => [{
  targets: [domain, ...rivals].map((d) => ({ key: d, target: [llmTarget(d)] })),
  ...where(platform, place),
  internal_list_limit: 5,
}];

/**
 * What a press may ask, checked before anything is reserved. Throws a sentence.
 * `site` is the site's own domain (the primary market's), the default target.
 */
export function cleanLookup(body, site) {
  const query = normaliseDomain(body?.query ?? site ?? '');
  if (!DOMAIN_RE.test(query)) throw new Error('We need your site’s address to check, so nothing was asked.');
  const location = Number(body?.location_code);
  const language = String(body?.language_code ?? '');
  if (!aiLocation(location)) throw new Error('Pick a country from the list, so nothing was asked.');
  const platforms = aiPlatformsFor(location, language);
  if (platforms.length === 0) throw new Error('AI answers are not held for that country in that language, so nothing was asked.');
  const raw = Array.isArray(body?.rivals) ? body.rivals : String(body?.rivals ?? '').split(/[\s,]+/);
  const rivals = [];
  for (const r of raw) {
    const d = normaliseDomain(r);
    if (!d) continue;
    if (!DOMAIN_RE.test(d)) throw new Error(`“${String(r).slice(0, 60)}” is not a site address, so nothing was asked.`);
    if (d !== query && !rivals.includes(d)) rivals.push(d);
  }
  if (rivals.length > AI_LOOKUP_MAX_RIVALS) throw new Error(`Name up to ${AI_LOOKUP_MAX_RIVALS} rivals, so nothing was asked.`);
  return { query, location, language, platforms, rivals };
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
const first = (results) => (Array.isArray(results) ? results[0] : null) ?? null;
const webUrl = (v) => {
  try {
    const u = new URL(String(v ?? ''));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
};
const hostOf = (url) => new URL(url).hostname.replace(/^www\./, '');

/** One source's mention count and AI search volume. Null is "not said", never 0. */
export function readTotals(results, platform) {
  const rows = first(results)?.aggregated_metrics?.platform;
  const row = Array.isArray(rows) ? rows.find((r) => r?.key === platform) : null;
  return { mentions: num(row?.mentions), aiSearchVolume: num(row?.ai_search_volume) };
}

/** The pages this source cites most when it names the site. */
export function readTopPages(results, platform) {
  const items = first(results)?.items;
  return (Array.isArray(items) ? items : []).flatMap((item) => {
    const url = webUrl(item?.page);
    if (!url || url.length > 2048) return [];
    const row = (Array.isArray(item?.platform) ? item.platform : []).find((p) => p?.key === platform);
    return [{ url, domain: hostOf(url), platform, mentions: num(row?.mentions), aiSearchVolume: num(row?.ai_search_volume) }];
  }).slice(0, AI_LOOKUP_SOURCES);
}

/** Mentions per compared site, summed over the sources in this reply. */
export function readCross(results) {
  const items = first(results)?.items;
  const out = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const key = typeof item?.key === 'string' ? item.key.toLowerCase() : null;
    if (!key) continue;
    const counts = (Array.isArray(item.platform) ? item.platform : []).map((p) => num(p?.mentions)).filter((n) => n !== null);
    out.set(key, counts.length ? counts.reduce((a, b) => a + b, 0) : null);
  }
  return out;
}

/**
 * Share of voice, by open-seo's rule (computeShareOfVoice): every site asked
 * about gets a row up front, so one the reply skipped reads "no figure", not
 * 0; a null is left out of the total; a 0 is a finding and counts. Null when
 * no rivals were asked or no comparison came back.
 */
export function shareOfVoice(crossReads, query, rivals) {
  if (rivals.length === 0 || crossReads.length === 0) return null;
  const keys = [query, ...rivals];
  const mentions = new Map(keys.map((k) => [k, null]));
  for (const read of crossReads) {
    for (const k of keys) {
      const n = read.get(k);
      if (n == null) continue;
      mentions.set(k, (mentions.get(k) ?? 0) + n);
    }
  }
  const total = [...mentions.values()].reduce((a, n) => a + (n ?? 0), 0);
  return keys
    .map((k) => ({ site: k, yours: k === query, mentions: mentions.get(k), sharePct: mentions.get(k) == null || total <= 0 ? null : Math.round((mentions.get(k) / total) * 1000) / 10 }))
    .sort((a, b) => (b.mentions ?? -1) - (a.mentions ?? -1));
}

/** The extra figures one answer carries: its question's AI search volume and the brands it named. */
export function answerExtras(item) {
  const brands = (Array.isArray(item?.brand_entities) ? item.brand_entities : [])
    .map((b) => (typeof b?.title === 'string' ? b.title.trim().slice(0, TITLE_CHARS) : ''))
    .filter(Boolean);
  return { aiSearchVolume: num(item?.ai_search_volume), brands: [...new Set(brands)].slice(0, BRANDS_PER_ANSWER) };
}

/** The questions behind each cited page, from the answers that cited it (a sample, said as one). */
function citedFor(items) {
  const byUrl = new Map();
  for (const item of items) {
    const q = typeof item?.question === 'string' ? item.question.trim().slice(0, QUESTION_CHARS) : '';
    if (!q) continue;
    for (const s of Array.isArray(item?.sources) ? item.sources : []) {
      const url = webUrl(s?.url);
      if (!url) continue;
      const list = byUrl.get(url) ?? [];
      if (!list.includes(q) && list.length < QUESTIONS_PER_SOURCE) list.push(q);
      byUrl.set(url, list);
    }
  }
  return byUrl;
}

/**
 * What one check stores beside its answers (seo_ai_mention_pulls.lookup).
 * `sources[]`: per answer source asked, 'read' or 'failed' with its figures.
 * Bounded: 10 pages per source, 6 share rows, 5 questions per page.
 */
export function lookupSummary({ query, place, rivals, perSource, crossReads }) {
  const items = perSource.flatMap((s) => s.items ?? []);
  const asked = citedFor(items);
  return {
    query,
    location: place.location,
    language: place.language,
    rivals,
    sources: perSource.map((s) => ({
      platform: s.platform,
      status: s.failed ? 'failed' : 'read',
      mentions: s.totals?.mentions ?? null,
      aiSearchVolume: s.totals?.aiSearchVolume ?? null,
    })),
    pages: perSource.flatMap((s) => (s.pages ?? []).map((p) => ({ ...p, questions: asked.get(p.url) ?? [] }))),
    shareOfVoice: shareOfVoice(crossReads, query, rivals),
  };
}

/** True when nothing at all came back: no figure, no page, no answer. */
export function lookupIsEmpty(summary, answers) {
  return answers === 0
    && summary.pages.length === 0
    && summary.sources.every((s) => !s.mentions && !s.aiSearchVolume)
    && !(summary.shareOfVoice ?? []).some((r) => r.mentions);
}
