// CVL-463 #4 (owner 2026-10-31): what the "Google may not recognise your brand yet" to-do reads, in its own module
// because seo-sql.mjs sits at the 500-line ceiling (as seo-connections-sql.mjs). seo-sql.mjs puts it in the insight
// blob under 'brand'; scripts/insight/seo-digest.ts brandUnrecognisedOf judges it.
//
// - terms: the site's brand words; firstCrawlDays: how many days the FIRST done crawl is before the window's end.
// - readings (review of #1915): per market (location, language, device) and brand search, the newest checked page in
//   the 30 days to the window's end, not the weekly window: a brand search Google never shows goes on the 28-day
//   back-off, so it is read about one week in four. Each carries its "People also ask" questions and the domains the
//   same page showed in its top 10 (stored sightings, nothing bought), so a site ranking under its own subdomain or
//   parent host is seen. Only a page checked at least 10 deep is read (review L2 of #1915): a shallower one cannot
//   prove "not in the top 10".
// - sites: the hosts the rank checks look for (target_domain), and the workspace's site_url.
export const BRAND_SQL = `
select json_build_object(
  'terms', (select brand_terms from seo_site_context where workspace_id = $1),
  'firstCrawlDays', (select $3::date - min(started_at)::date from seo_audit_runs where workspace_id = $1 and status = 'done'),
  'sites', (select coalesce(json_agg(distinct d), '[]'::json) from (
      select target_domain as d from seo_rank_targets where workspace_id = $1
      union select site_url from workspaces where id = $1) s where d is not null),
  'readings', coalesce((
    select json_agg(json_build_object('keyword', i.keyword, 'runDate', i.run_date, 'status', i.status, 'position', i.position,
             'locationCode', i.location_code, 'languageCode', i.language_code, 'device', i.device, 'questions', i.serp_questions,
             'top10', (select coalesce(json_agg(s.domain order by s.position), '[]'::json) from seo_competitor_sightings s
                        where s.workspace_id = $1 and s.tag = i.tag and s.position between 1 and 10))
           order by i.location_code, i.language_code, i.device, lower(i.keyword))
      from (select distinct on (location_code, language_code, device, lower(keyword)) *
              from seo_rank_intents
             where workspace_id = $1 and status in ('ranked', 'not_seen') and depth >= 10
               and run_date > $3::date - 30 and run_date <= $3::date
               and lower(keyword) in (select lower(b) from seo_site_context c, unnest(c.brand_terms) b where c.workspace_id = $1)
             order by location_code, language_code, device, lower(keyword), run_date desc) i), '[]'::json)
)`;
