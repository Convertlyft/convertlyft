// CVL-446 #8 (own SEO run 2026-10-22): ONE place every paid SEO step asks "is this already bought?" before it buys.
// The store is the tables the purchases already land in (seo_research_results, seo_serp_checks); this module only
// reads them, by search, market, device and day, and says which purchase it reused. It imports only the leaf
// seo-flow-text.mjs, so the catalogue door (bundled into connect-server) can read it without pulling the chain in.
import { norm } from './seo-flow-text.mjs';
import { siteFields } from './seo-serp-site.mjs'; // CVL-621: a leaf too (no imports)

/** Keyword figures (volume, difficulty, intent) and the chain's other research are reused for this many days. */
export const RESEARCH_FRESH_DAYS = 30;
/** A results page is reused for this many days: results move faster than volumes (Orchestrator 2026-10-22). */
export const SERP_FRESH_DAYS = 7;

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const daysAgo = (now, days) => new Date(now.getTime() - days * 86_400_000).toISOString();

/**
 * The market a brief for `loc` reads and buys in: the location's primary target first, then by device. Shared by the
 * brief (seo-flow-briefs.mjs start) and its dry run (cvl_seo_make_brief), so the two never pick different devices.
 */
export async function briefMarket(query, ws, loc) {
  const [m] = rowsOf(await query(
    `select language_code, device from seo_rank_targets where workspace_id = $1 and location_code = $2
      order by is_primary desc, device limit 1`, [ws, loc]));
  return { locationCode: loc, languageCode: m?.language_code ?? 'en', device: m?.device ?? 'desktop' };
}

/**
 * The newest results page bought for this search in this market and device within SERP_FRESH_DAYS: a cvl_seo_serp
 * answer, or a read rank/research check (seo_serp_checks, readSerpPage's shape). Null when there is none. Keywords
 * compare as the brief names them (seo-flow-text.mjs norm: "session-replay" is "session replay").
 * Answers liveSerp's shape (organic, questions) plus `from: { tool, fetched_at }`. `query(sql, params)` answers rows.
 */
export async function storedSerp(query, ws, { keyword, locationCode, languageCode, device }, now = new Date()) {
  const k = norm(keyword);
  if (!k) return null;
  const since = daysAgo(now, SERP_FRESH_DAYS);
  // ponytail: the market's fresh rows, matched in JS (norm has no SQL twin); a site buys a few dozen pages a week.
  const bought = rowsOf(await query(
    `select args->>'keyword' as keyword, result, fetched_at from seo_research_results
      where workspace_id = $1 and tool = 'cvl_seo_serp' and (args->>'location_code')::int = $2
        and args->>'language_code' = $3 and args->>'device' = $4 and fetched_at >= $5::timestamptz
      order by fetched_at desc limit 500`, [ws, locationCode, languageCode, device, since]))
    .find((r) => norm(r.keyword) === k && Array.isArray(r.result?.organic) && r.result.organic.length > 0);
  const checked = rowsOf(await query(
    `select keyword, page, run_date::text as run_date from seo_serp_checks
      where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4
        and status = 'read' and page is not null and run_date >= $5::date
      order by run_date desc limit 500`, [ws, locationCode, languageCode, device, since.slice(0, 10)]))
    .find((r) => norm(r.keyword) === k);
  const boughtAt = bought ? new Date(bought.fetched_at).toISOString() : null;
  const questions = Array.isArray(bought?.result?.questions) ? bought.result.questions : [];
  // A check holds a day, not a time: it is newer only on a later day than the purchase. The purchase's questions
  // stay (a check carries none).
  if (checked && (!boughtAt || checked.run_date > boughtAt.slice(0, 10))) {
    // CVL-621: a page stored with Google's redirect in it reads as unresolved rows, never as google.com.
    const organic = (checked.page.items ?? []).filter((i) => typeof i?.position === 'number')
      .map((i) => ({ position: i.position, ...siteFields(i), title: i.title ?? null, description: null }));
    if (organic.length) return { organic, questions, from: { tool: 'rank_check', fetched_at: checked.run_date } };
  }
  if (!bought) return null;
  return {
    organic: bought.result.organic.map((o) => ({ ...o, ...siteFields(o) })),
    questions,
    from: { tool: 'cvl_seo_serp', fetched_at: boughtAt },
  };
}
