// Scale review, 2026-10-06 — the rank blob's history, ONE MARKET AT A TIME.
// With every market's 90 daily points /seo/rank passed Vercel's 4.5 MB response
// [removed when published: a note that named a real site or a private business detail]
// keywords x 90 days). SEO_RANK_SQL now carries the primary market's series;
// any other market's is /seo/rank-history?market=..., read for the market on
// screen. (No backticks inside the SQL: it lives in template literals.)

/**
 * The primary market's key, as the browser's primaryMarket() picks it: the one
 * the owner confirmed, else the one with the most keywords, then by key. A site
 * whose readings outlive every market (all removed) gets its newest reading's.
 */
export const PRIMARY_MARKET_KEY_SQL = `
    select coalesce(
      (select location_code || '|' || language_code || '|' || device from seo_rank_targets
        where workspace_id = $1
        order by is_primary desc nulls last, cardinality(keywords) desc nulls last,
                 (location_code || '|' || language_code || '|' || device) collate "C"
        limit 1),
      (select location_code || '|' || language_code || '|' || device from seo_rank_intents
        where workspace_id = $1 and status in ('ranked', 'not_seen')
        order by run_date desc limit 1))`;

/**
 * Per-keyword history for the markets the where clause picks (newest 90 days), one point
 * per run day. ONE SPARKLINE PER KEYWORD PER MARKET. A series that mixed markets
 * [removed when published: a note that named a real site or a private business detail]
 * the step a move — the one thing a rank chart must never do.
 */
export function historySql(where) {
  return `
    select coalesce(json_agg(json_build_object(
        'keyword', keyword, 'locationCode', location_code,
        'languageCode', language_code, 'device', device, 'points', pts)
        order by location_code, language_code, device, keyword), '[]'::json)
    from (
      select keyword, location_code, language_code, device,
             json_agg(case when carried is not null
                then json_build_object('d', run_date, 'pos', carried, 'status', 'ranked', 'depth', depth, 'from', 'weekly')
                else json_build_object('d', run_date, 'pos', position, 'status', status, 'depth', depth) end
                      order by run_date) pts
        from (
          -- CVL-388 S1: ONE history per search. On a day both ran, the deeper reading wins; a daily
          -- "not in the top 10" carries the latest weekly (depth-100) position when that check found it,
          -- marked from the weekly check: it is never drawn as a drop.
          select x.*, case when x.status = 'not_seen' and x.depth < 100 then (
                   select d.position from seo_rank_intents d
                    where d.workspace_id = $1 and d.keyword = x.keyword and d.location_code = x.location_code
                      and d.language_code = x.language_code and d.device = x.device and d.depth >= 100
                      and d.status in ('ranked', 'not_seen') and d.run_date <= x.run_date
                    order by d.run_date desc, d.observed_at desc nulls last limit 1) end as carried
            from (
              select distinct on (location_code, language_code, device, keyword, run_date)
                     keyword, location_code, language_code, device, run_date, position, status, depth
                from seo_rank_intents
               where workspace_id = $1 and status in ('ranked', 'not_seen')
                 -- 90 days, not 30: Rank tracking compares over 7, 30 or 90 (wave 2 P4).
                 and run_date >= current_date - 90
                 and ${where}
               order by location_code, language_code, device, keyword, run_date,
                        depth desc, observed_at desc nulls last) x) z
        group by keyword, location_code, language_code, device) y`;
}

/** /seo/rank-history?market=location|language|device: the one param, validated. */
const MARKET_KEY_RE = /^\d{1,9}\|[a-z]{2,3}\|(desktop|mobile)$/;
export function rankHistoryParams(searchParams) {
  const market = searchParams.get('market') ?? '';
  return [MARKET_KEY_RE.test(market) ? market : null];
}

/** One market's 90-day history, for the market on screen. $1 workspace, $2 market key. */
export const SEO_RANK_HISTORY_SQL = `
select json_build_object(
  'market', $2::text,
  'history', (${historySql("(location_code || '|' || language_code || '|' || device) = $2::text")})
) blob
`;
