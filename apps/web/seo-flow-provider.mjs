// SEO room rebuild (PRD 2026-10-07) — the provider calls the automatic chain
// makes. Every call here SPENDS, so every one is reached only through
// seo-flow-chain.mjs, which takes the paid prelude (budget gate) first and
// meters each reply's own cost. On seo-money-boundary.test.ts's PAID_FILES.
//
// Retries: the shared client reposts envelope-level refusals only (nothing was
// created); a transport failure is never reposted, so a retried step cannot
// bill twice. The chain's own idempotency is the 30-day cache in our tables.
import { postWithRetry, RANKED_KEYWORDS_PATH, RELATED_KEYWORDS_PATH, SERP_SE_DOMAIN, SERP_TASK_POST_PATH } from './seo-client.mjs';
import { serpOrganic, serpQuestions } from './seo-serp-site.mjs'; // CVL-621: every result's site, never Google's redirect

export const KEYWORD_OVERVIEW_PATH = '/dataforseo_labs/google/keyword_overview/live';
export const SERP_COMPETITORS_PATH = '/dataforseo_labs/google/serp_competitors/live';
export const PAGE_INTERSECTION_PATH = '/dataforseo_labs/google/page_intersection/live';
export const DOMAIN_RANK_OVERVIEW_PATH = '/dataforseo_labs/google/domain_rank_overview/live';
export const SERP_LIVE_PATH = '/serp/google/organic/live/advanced';

/** Internal reservation per call for the budget gate (never shown to anyone). */
// CVL-788 (iv), review of #2299: a brief buys its results page as a task and, only when that fails or outwaits, the live
// page after it. The two hold together what the one page did (serp), so the brief's stated worst case (packages/tools
// SEO_CHAIN_MAX_CREDITS.perBrief) is unchanged and true; each still covers its price (task $0.0006, live $0.002).
// CVL-813: the task's 0.002 is split between page one (serpTask, $0.0006) and, when page one leaves too few pages to
// read, the same search to position 20 (serpDeep, $0.0012: DataForSEO prices each further 10 results as one more page).
export const RESERVE_USD = { overview: 0.15, ranked: 0.05, related: 0.05, serpCompetitors: 0.05, intersection: 0.05, serp: 0.01, serpTask: 0.0008, serpDeep: 0.0012, serpAfterTask: 0.008, rankOverview: 0.02 };

export const OVERVIEW_BATCH = 700;

const items = (out) => out.results.flatMap((r) => r?.items ?? []);
const intentOf = (s) => s?.search_intent_info?.main_intent ?? s?.keyword_intent?.label ?? null;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Volume, difficulty, intent and 12 months in ONE call (≤700 keywords). */
export async function keywordOverview(ctx, { keywords, locationCode, languageCode }) {
  const out = await postWithRetry(KEYWORD_OVERVIEW_PATH, [{
    keywords: keywords.slice(0, OVERVIEW_BATCH), location_code: locationCode, language_code: languageCode, include_serp_info: false,
  }], ctx);
  return {
    costUsd: out.costUsd,
    rows: items(out).map((i) => ({
      keyword: String(i.keyword ?? '').toLowerCase(),
      volume: num(i.keyword_info?.search_volume),
      difficulty: num(i.keyword_properties?.keyword_difficulty),
      intent: intentOf(i),
      monthly: (i.keyword_info?.monthly_searches ?? []).map((m) => ({ year: m.year, month: m.month, volume: num(m.search_volume) })).reverse(),
    })),
  };
}

/** What a domain ranks for (ours, or a used competitor's), best first. */
export async function rankedKeywords(ctx, { domain, locationCode, languageCode, limit = 200 }) {
  const out = await postWithRetry(RANKED_KEYWORDS_PATH, [{
    target: domain, location_code: locationCode, language_code: languageCode, limit,
    order_by: ['keyword_data.keyword_info.search_volume,desc'], filters: [['ranked_serp_element.serp_item.rank_group', '<=', 30]],
  }], ctx);
  return {
    costUsd: out.costUsd,
    rows: items(out).map((i) => ({
      keyword: String(i.keyword_data?.keyword ?? '').toLowerCase(),
      volume: num(i.keyword_data?.keyword_info?.search_volume),
      difficulty: num(i.keyword_data?.keyword_properties?.keyword_difficulty),
      intent: intentOf(i.keyword_data),
      position: num(i.ranked_serp_element?.serp_item?.rank_group),
      url: i.ranked_serp_element?.serp_item?.url ?? null,
    })).filter((r) => r.keyword),
  };
}

/** Related keywords around one money keyword (expansion). */
export async function relatedKeywords(ctx, { seed, locationCode, languageCode, limit = 30 }) {
  const out = await postWithRetry(RELATED_KEYWORDS_PATH, [{ keyword: seed, location_code: locationCode, language_code: languageCode, limit, depth: 1 }], ctx);
  return {
    costUsd: out.costUsd,
    rows: items(out).map((i) => ({
      keyword: String(i.keyword_data?.keyword ?? '').toLowerCase(),
      volume: num(i.keyword_data?.keyword_info?.search_volume),
      difficulty: num(i.keyword_data?.keyword_properties?.keyword_difficulty),
      intent: intentOf(i.keyword_data),
    })).filter((r) => r.keyword && r.keyword !== seed),
  };
}

/** Fallback competitor lookup (<10 tracked keywords): who ranks across our money keywords. */
export async function serpCompetitors(ctx, { keywords, locationCode, languageCode }) {
  const out = await postWithRetry(SERP_COMPETITORS_PATH, [{
    keywords: keywords.slice(0, 200), location_code: locationCode, language_code: languageCode, limit: 50, item_types: ['organic'],
  }], ctx);
  // keywords_positions: { keyword: [positions] } — turned into per-keyword sightings for the engine.
  const sightings = [];
  for (const i of items(out)) {
    for (const [kw, positions] of Object.entries(i.keywords_positions ?? {})) {
      const best = Math.min(...(positions ?? []).filter((p) => typeof p === 'number'));
      if (Number.isFinite(best)) sightings.push({ keyword: kw.toLowerCase(), domain: String(i.domain ?? '').replace(/^www\./, ''), position: best, type: 'organic' });
    }
  }
  return { costUsd: out.costUsd, sightings };
}

/** Keywords several top pages rank for together (brief "keywords to add"). */
export async function pageIntersection(ctx, { urls, locationCode, languageCode }) {
  const pages = Object.fromEntries(urls.slice(0, 5).map((u, i) => [String(i + 1), u]));
  const out = await postWithRetry(PAGE_INTERSECTION_PATH, [{
    pages, location_code: locationCode, language_code: languageCode, intersection_mode: 'union', limit: 100,
    order_by: ['keyword_data.keyword_info.search_volume,desc'],
  }], ctx);
  return {
    costUsd: out.costUsd,
    rows: items(out).map((i) => ({
      keyword: String(i.keyword_data?.keyword ?? '').toLowerCase(),
      volume: num(i.keyword_data?.keyword_info?.search_volume),
      urlCount: Object.values(i.intersection_result ?? {}).filter(Boolean).length,
    })).filter((r) => r.keyword),
  };
}

/** One live SERP for a brief keyword nobody tracks: top URLs + People Also Ask. */
export async function liveSerp(ctx, { keyword, locationCode, languageCode, device = 'desktop' }) {
  const out = await postWithRetry(SERP_LIVE_PATH, [{ keyword, location_code: locationCode, language_code: languageCode, device, depth: 10 }], ctx);
  const all = items(out);
  return {
    costUsd: out.costUsd,
    // CVL-621: the site behind each result, never Google's goto redirect (url null when only the site is known); its
    // breadcrumb rides along for a brief to build a page address from (seo-brief-serp.mjs, CVL-788).
    organic: serpOrganic(all),
    questions: serpQuestions(all),
    // Backlog 70: every other block the page held (ads, AI overview, map pack, video, …), as the provider typed it.
    // A map-pack entry names its business and rating: it takes places above the organic results.
    features: all.filter((i) => i?.type && i.type !== 'organic')
      .map((i) => ({
        type: String(i.type), position: Number.isInteger(i.rank_absolute) ? i.rank_absolute : null,
        ...(i.type === 'local_pack' && typeof i.title === 'string'
          ? { title: i.title, rating: num(i.rating?.value), reviews: num(i.rating?.votes_count) }
          : {}),
      })),
  };
}

/**
 * CVL-788 option (iv): the brief's results page bought in TASK mode, as rank tracking buys it (standard queue, se_domain
 * google.com, one page). On 2026-11-06 its organic results came back as real addresses where the live page gave Google's
 * redirect for every one. Paid here, at the post; seo-brief-serp.mjs reads the task by its id for free.
 */
export async function postSerpTask(ctx, { keyword, locationCode, languageCode, device = 'desktop', depth = 10 }) { // CVL-813: depth 20 for page two
  const out = await postWithRetry(SERP_TASK_POST_PATH, [{ keyword, location_code: locationCode, language_code: languageCode, device, se_domain: SERP_SE_DOMAIN, depth }], ctx);
  const taskId = out.taskIds?.[0];
  if (!taskId) throw new Error(`the results page was not queued: ${String(out.failedTasks?.[0]?.message ?? 'no task id').slice(0, 120)}`);
  return { costUsd: out.costUsd, taskId };
}

/** Domain overview header + trend (Research). */
export async function domainRankOverview(ctx, { domain, locationCode, languageCode }) {
  const out = await postWithRetry(DOMAIN_RANK_OVERVIEW_PATH, [{ target: domain, location_code: locationCode, language_code: languageCode }], ctx);
  const m = items(out)[0]?.metrics?.organic ?? {};
  return { costUsd: out.costUsd, organicKeywords: num(m.count), trafficEstimate: num(m.etv), top3: (num(m.pos_1) ?? 0) + (num(m.pos_2_3) ?? 0) };
}
