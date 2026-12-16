// CVL-388 S26 (grill Q26, research/content-briefs.md §2 fields 1–3): what a brief says before its suggestions.
//   - Why this page: Google's views and visits for the page (28 days) and how often its visits become results
//     (our tag, 56 days; its own rate with 30+ visits, else the site's, said) — always with the denominator.
//   - Searches this page should win: its top non-brand searches (Search Console, the latest 28 days); one already
//     in the top 3 is marked "keep" (keep its words in the title and main heading).
//   - What the top pages do: read from the brief's own crawl of them (facts) — words (median and range, an estimate:
//     the count includes menus and footers), how many answer questions, how many name the search in their title,
//     their structured data. Nothing is bought for this; it is all stored.
import { isBrand } from './seo-flow-text.mjs';
import { readBriefAfter } from './seo-brief-live.mjs'; // CVL-482 2.1
import { stageOf } from './seo-brief-stages.mjs'; // CVL-482 3.4

export const SEARCHES = 5;
export const KEEP_POSITION = 3;
export const MIN_PAGE_VISITS = 30;

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const q = async (db, sql, params) => rowsOf(await db.query(sql, params));
const pathOf = (url) => { try { return new URL(url).pathname || '/'; } catch { return String(url ?? ''); } };
const words = (s) => String(s ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const hostStem = (url) => { try { return new URL(url).hostname.replace(/^www\./, '').split('.')[0]; } catch { return ''; } };

/** Pure: the top pages' benchmark from the brief's facts; null when none could be read. */
export function benchmark(facts, keyword) {
  const ok = (Array.isArray(facts) ? facts : []).filter((f) => f && !f.blockedByRobots && !(Number(f.statusCode) >= 400));
  if (!ok.length) return null;
  const counts = ok.map((f) => Number(f.wordCount)).filter((n) => n > 0).sort((a, b) => a - b);
  const mid = counts.length >> 1;
  const kw = words(keyword);
  const schema = new Map();
  for (const f of ok) for (const t of new Set(f.schemaTypes ?? [])) schema.set(t, (schema.get(t) ?? 0) + 1);
  return {
    pages: ok.length,
    words: counts.length ? { median: counts.length % 2 ? counts[mid] : Math.round((counts[mid - 1] + counts[mid]) / 2), min: counts[0], max: counts.at(-1), of: counts.length, estimated: true } : null,
    answerQuestions: ok.filter((f) => (f.questions ?? []).length > 0).length,
    searchInTitle: kw.length ? ok.filter((f) => { const t = new Set(words(f.title)); return kw.every((w) => t.has(w)); }).length : 0,
    schema: [...schema].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([type, pages]) => ({ type, pages })),
  };
}

/** The brief's facts beside readBrief's: why (page only), searches (page only), benchmark. */
export async function readBriefFacts(db, ws, brief) {
  if (!brief?.briefId) return brief;
  const [ownPage] = await q(db, `select (own_facts ->> 'wordCount')::int as words from seo_briefs where workspace_id = $1 and id = $2`, [ws, brief.briefId]);
  const bm = benchmark(brief.facts, brief.keyword);
  // S26 design (app-13): the benchmark says the page's own word count beside the top pages'.
  // CVL-482 2.1: I've published → Confirmed live → Worked, and the Track offer.
  const after = await readBriefAfter((sql, params) => q(db, sql, params), ws, brief);
  const out = { ...brief, benchmark: bm ? { ...bm, yours: ownPage?.words ?? null } : null, why: null, searches: [], after,
    // CVL-482 3.4: the brief's stage on the Content briefs list (To review → Writing → Ready to publish → Live → Worked).
    stage: stageOf({ brief: { status: brief.status, suggestions_status: brief.suggestionsStatus }, draft: after.draftStatus ? { status: after.draftStatus } : null, worked: after.worked }) };
  const page = brief.page ? String(brief.page).split('?')[0] : null;
  if (!page) return out;
  const [g] = await q(db,
    `select coalesce(sum(clicks), 0)::int as clicks, coalesce(sum(impressions), 0)::int as views,
            exists (select 1 from gsc_page_day where workspace_id = $1 and search_type = 'web') as gsc from gsc_page_day
      where workspace_id = $1 and search_type = 'web' and split_part(page, '?', 1) = $2
        and day > (select max(day) from gsc_page_day where workspace_id = $1) - 28`, [ws, page]);
  const land = await q(db,
    `select entry_path = $2 as own, count(*)::int as visits, count(*) filter (where converted)::int as results from sessions
      where workspace_id = $1 and is_visit and not coalesce(likely_bot, false) and not coalesce(is_internal, false)
        and started_at >= now() - interval '56 days' group by 1`, [ws, pathOf(page)]);
  const own = land.find((r) => r.own);
  const site = land.reduce((s, r) => ({ visits: s.visits + r.visits, results: s.results + r.results }), { visits: 0, results: 0 });
  const rate = own && own.visits >= MIN_PAGE_VISITS ? { results: own.results, visits: own.visits, estimated: false } : { ...site, estimated: true };
  const [st] = await q(db, `select type from site_types where workspace_id = $1 and status in ('confirmed', 'estimated')`, [ws]);
  // No Search Console capture at all: Google's numbers are unknown (null), never 0.
  out.why = { views: g?.gsc ? g.views : null, clicks: g?.gsc ? g.clicks : null, rate, siteType: st?.type ?? null };
  const [c] = await q(db, `select brand_terms from seo_site_context where workspace_id = $1`, [ws]);
  const stem = hostStem(page);
  const brand = [...(c?.brand_terms ?? []), ...(stem.length > 3 ? [stem] : [])];
  const rows = await q(db,
    `select query, sum(impressions)::int as impressions, sum(clicks)::int as clicks, (sum(position * impressions) / nullif(sum(impressions), 0))::float as position from seo_gsc_queries
      where workspace_id = $1 and split_part(page, '?', 1) = $2 and window_to = (select max(window_to) from seo_gsc_queries where workspace_id = $1)
      group by query order by 2 desc, 1 limit 25`, [ws, page]);
  out.searches = rows.filter((r) => !isBrand(r.query, brand)).slice(0, SEARCHES)
    .map((r) => ({ query: r.query, impressions: r.impressions, clicks: r.clicks, position: r.position == null ? null : Math.round(r.position * 10) / 10, keep: r.position != null && r.position <= KEEP_POSITION }));
  return out;
}
