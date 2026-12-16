// Read-only SQL blobs for the SEO section of the dashboard preview, in the
// live-sql.mjs style: one query per section, $1 = workspace uuid, one JSON
// blob row out. Executed by seo-server.mjs; tested against the pglite
// harness (apps/web/tests/seo-sql.test.ts) so schema drift breaks a
// committed test instead of the live preview.
//
// Every store these read can be EMPTY — an empty workspace is a real state
// ("nothing set up yet"), and the blobs say so with nulls and empty arrays,
// never with invented zeros dressed as findings.
import { FULL_SHOWN_FROM, LATEST_RUN_FROM, RECHECK_RUN_SQL } from './seo-full-crawl.mjs'; // CVL-388 S3: what counts as the site's full crawl
import { FACTS_PENDING_SQL } from './seo-share-report.mjs'; // S30: a link's "score not final" rule
import { CHANGES_SQL } from './seo-change-alerts.mjs'; // S27: the crawl's change alerts, read where they are written
import { SEO_DEMAND_SQL } from './seo-demand-sql.mjs'; // U4: stored volume per tracked keyword, same country
import { FIRST_RANK_RUN_SQL, MARKET_SCHEDULE_FIELDS } from './seo-rank-schedule-sql.mjs'; // wave 2 P3: schedule, city, first check per market
// One market's rank history at a time (scale review): see seo-rank-history-sql.mjs.
import { PRIMARY_MARKET_KEY_SQL, historySql } from './seo-rank-history-sql.mjs';
import { BRAND_SQL } from './seo-brand-sql.mjs'; // CVL-463 #4: the brand to-do's own read
export { SEO_RANK_HISTORY_SQL, rankHistoryParams } from './seo-rank-history-sql.mjs';

/** A crawl's provider as a reader sees it: the retired vendor crawls (0146) are 'legacy' — no vendor
 *  name leaves the server (owner ruling 2026-10-14). Equality between two runs is unchanged. */
const PUBLIC_PROVIDER = `case when provider = 'dataforseo' then 'legacy' else provider end`;

export const SEO_RANK_SQL = `
select json_build_object(
  -- EVERY MARKET, AS A LIST. This was a scalar subselect returning "the"
  -- target, which was true only while a workspace could hold one row. Since
  -- migration 0114 it can hold several, and a scalar subselect over two rows is
  -- not a wrong answer — Postgres raises "more than one row returned by a
  -- subquery used as an expression" and the whole Rank tab 502s.
  'markets', (
    select coalesce(json_agg(json_build_object(
        'domain', target_domain, 'depth', depth,
        'locationCode', location_code, 'languageCode', language_code,
        'device', device, 'keywords', keywords, 'updatedAt', updated_at,
        -- S30. isPrimary is which Market the room opens on;
        -- primaryConfirmedAt is whether the OWNER said so, which is a
        -- [removed when published: a note that named a real site or a private business detail]
        -- measured as English + United States because the default was
        -- presented as a decision. (No backticks in this file: the SQL lives
        -- in a template literal and one would end the string.)
        'isPrimary', is_primary, 'primaryConfirmedAt', primary_confirmed_at, ${MARKET_SCHEDULE_FIELDS})
        order by location_code, language_code, device), '[]'::json)
    from seo_rank_targets t where workspace_id = $1),
  'latestRunDate', (select max(run_date) from seo_rank_intents where workspace_id = $1),
  'firstRunOn', (${FIRST_RANK_RUN_SQL}),
  -- U4: search volume already bought, per tracked keyword and market (seo-demand-sql.mjs).
  'demand', (${SEO_DEMAND_SQL}),
  -- The newest observation per keyword. status is the honesty model:
  -- ranked / not_seen (within the depth we PAID for — never "not ranking")
  -- / missing (we could not measure). depth travels with every row
  -- because observations taken at different depths may not be compared.
  -- ONE ROW PER KEYWORD PER MARKET, and the market travels on it.
  --
  -- A distinct on (keyword) was correct while a workspace had one market. With
  -- two it silently keeps ONE of a keyword's readings and drops the other — and
  -- the survivor is then rendered under whichever market label the screen
  -- [removed when published: a note that named a real site or a private business detail]
  -- standing is a wrong number in front of an owner, which is worse than the
  -- error the scalar subselect above would have raised.
  'positions', (
    select coalesce(json_agg(json_build_object(
        'keyword', keyword, 'status', status, 'position', position,
        'locationCode', location_code, 'languageCode', language_code,
        'device', device,
        'resultUrl', result_url, 'checkUrl', check_url, 'depth', depth,
        -- What ELSE was on that page (migration 0108). NULL travels as null,
        -- never as an empty list: "we did not record it" is not "nothing there".
        'serpItemTypes', serp_item_types,
        'runDate', run_date, 'observedAt', observed_at, 'tracked', exists (select 1 from seo_rank_targets t, unnest(t.keywords) tk where t.workspace_id = $1 and t.location_code = p.location_code and t.language_code = p.language_code and t.device = p.device and lower(tk) = lower(p.keyword))) -- CVL-399 #10g: readings outlive tracking
        order by location_code, language_code, device, keyword), '[]'::json)
    from (
      select distinct on (location_code, language_code, device, keyword)
             keyword, location_code, language_code, device, status, position,
             result_url, check_url, depth, serp_item_types, run_date, observed_at
        from seo_rank_intents
       where workspace_id = $1 and status in ('ranked', 'not_seen', 'missing')
       order by location_code, language_code, device, keyword, run_date desc) p),
  -- ONE MARKET'S HISTORY ONLY (scale review, 2026-10-06): the primary one. With
  -- every market's 90 daily points the blob passed Vercel's 4.5 MB response
  -- limit at about five markets. Any other market's series is one read of
  -- /seo/rank-history for the market on screen (SEO_RANK_HISTORY_SQL).
  'historyMarket', (${PRIMARY_MARKET_KEY_SQL}),
  'history', (${historySql(`(location_code || '|' || language_code || '|' || device) = (${PRIMARY_MARKET_KEY_SQL})`)})
) blob
`;

export const SEO_KEYWORDS_SQL = `
select json_build_object(
  -- Every past pull: re-viewing stored research is free, so the list is the
  -- product. latest carries the full results grid.
  'pulls', (
    select coalesce(json_agg(json_build_object(
        'id', id, 'seed', seed, 'locationCode', location_code,
        'languageCode', language_code, 'takenOn', taken_on, 'costUsd', cost_usd,
        'count', jsonb_array_length(results), 'mode', to_jsonb(kr) ->> 'mode')
        order by taken_on desc, read_at desc), '[]'::json)
    from seo_keyword_research kr where workspace_id = $1),
  'latest', (
    select json_build_object(
      'id', id, 'seed', seed, 'locationCode', location_code, 'languageCode', language_code,
      'takenOn', taken_on, 'costUsd', cost_usd, 'results', results, 'mode', to_jsonb(kr) ->> 'mode')
    from seo_keyword_research kr where workspace_id = $1
    order by taken_on desc, read_at desc limit 1),
  -- Touch-ups #13: the newest pull of EACH mode, so a Related tab reads a
  -- related pull and a Questions tab a phrase-match pull instead of all three
  -- tabs reading whichever pull was bought last. A pull from before the mode
  -- column counts as ideas. The provider's raw item is left out: three full
  -- pulls would pass the response limit.
  'byMode', (
    select coalesce(json_object_agg(t.m, t.pull), '{}'::json)
    from (
      select distinct on (coalesce(to_jsonb(kr) ->> 'mode', 'ideas'))
        coalesce(to_jsonb(kr) ->> 'mode', 'ideas') as m,
        json_build_object(
          'id', id, 'seed', seed, 'locationCode', location_code, 'languageCode', language_code,
          'takenOn', taken_on, 'mode', coalesce(to_jsonb(kr) ->> 'mode', 'ideas'),
          'results', (select coalesce(jsonb_agg(e - 'raw'), '[]'::jsonb) from jsonb_array_elements(kr.results) e)) as pull
      from seo_keyword_research kr where workspace_id = $1
      order by coalesce(to_jsonb(kr) ->> 'mode', 'ideas'), taken_on desc, read_at desc) t),
  -- S34 — DISCOVER: what this site already ranks for, and what its rivals rank
  -- for and it does not. Two sources, one list, because the screen orders
  -- across them.
  --
  -- THE PULL ROW TRAVELS WITH THE KEYWORDS, and that is the point of it. A
  -- pull that failed leaves no rows and so does a pull that found nothing; the
  -- room must never show those the same way, so status and failedReason come
  -- up with the list and the block renders "could not read" and a Retry
  -- instead of an empty table that reads as "you rank for nothing".
  -- (No backticks in this file: the SQL lives in a template literal.)
  'discovery', (
    select coalesce(json_agg(json_build_object(
        'source', p.source, 'takenOn', p.taken_on, 'status', p.status,
        'failedReason', p.failed_reason, 'targetDomain', p.target_domain,
        'locationCode', p.location_code, 'languageCode', p.language_code,
        'rivals', p.rivals, 'rowsStored', p.rows_stored,
        -- WHICH DAY THE KEYWORDS BELOW ARE FROM, which is not always the day
        -- of the attempt above. When today's pull failed, what is on screen is
        -- the last reading that did land, and the room says so rather than
        -- showing yesterday's rows under today's date.
        'keywordsTakenOn', (
          select max(k.taken_on) from seo_keyword_discoveries k
          where k.workspace_id = p.workspace_id and k.source = p.source),
        'keywords', (
          select coalesce(json_agg(json_build_object(
              'keyword', d.keyword, 'rivalDomain', nullif(d.rival_domain, ''),
              'volume', d.volume, 'providerPosition', d.provider_position, 'url', d.url)
              order by d.provider_position nulls last, d.volume desc nulls last, d.keyword), '[]'::json)
          from seo_keyword_discoveries d
          where d.workspace_id = p.workspace_id and d.source = p.source
            -- THE NEWEST ROWS THERE ARE, not the newest attempt's rows. A
            -- failed pull stores none, and binding the list to its day emptied
            -- the table underneath "could not read" — which is the state this
            -- block exists to tell apart from "you rank for nothing".
            and d.taken_on = (
              select max(k.taken_on) from seo_keyword_discoveries k
              where k.workspace_id = p.workspace_id and k.source = p.source)))
        order by p.source), '[]'::json)
    from seo_keyword_discovery_pulls p
    where p.workspace_id = $1
      -- The LATEST attempt per source. An older successful pull does not
      -- cancel a newer failed one: the newest is what the room is looking at.
      and p.taken_on = (
        select max(q.taken_on) from seo_keyword_discovery_pulls q
        where q.workspace_id = p.workspace_id and q.source = p.source))
) blob
`;

export const SEO_COMPETITORS_SQL = `
select json_build_object(
  -- tier is owner-only: suggested (from Labs) / primary / secondary. The
  -- labs_* figures are the vendor's own evidence; labs_etv is modelled and
  -- labs_updated_at is the Labs database's own date (NULL = we cannot tell
  -- how old the figures are) — the render attaches both labels.
  'competitors', (
    select coalesce(json_agg(json_build_object(
        'domain', domain, 'tier', tier,
        'intersections', labs_intersections, 'avgPosition', labs_avg_position,
        'etv', labs_etv, 'labsUpdatedAt', labs_updated_at, 'labsReadAt', labs_read_at,
        'suggestedAt', suggested_at, 'promotedAt', promoted_at)
        -- Most shared keywords first: that is the reason a domain is on this
        -- list at all. Promoted tiers stay pinned above the suggestions.
        order by tier, labs_intersections desc nulls last, domain), '[]'::json)
    from seo_competitors
     where workspace_id = $1
       -- The provider returns the site itself among the domains ranking for
       -- its own keywords. It is not a competitor of itself.
       --
       -- NOT IN rather than IS DISTINCT FROM: the domain lives on the market
       -- row, and a workspace holds one row per market since 0114, so the
       -- scalar subselect this replaces would raise "more than one row returned
       -- by a subquery used as an expression" the moment a second market
       -- existed. Every market's domain is excluded, which is the same rule
       -- said over a set.
       and domain not in (
         select target_domain from seo_rank_targets where workspace_id = $1)),
  -- Sightings from the rank SERPs we already paid for — free by
  -- construction. The keyword is reached through the intent the sighting
  -- was read off (keyed on its deterministic tag).
  'sightings', (
    select coalesce(json_agg(json_build_object(
        'domain', s.domain, 'keyword', i.keyword, 'runDate', s.run_date,
        'status', s.status, 'position', s.position, 'depth', s.depth,
        -- U5: the market of the reading it was read off (same day, same market).
        'locationCode', i.location_code, 'languageCode', i.language_code, 'device', i.device)
        order by s.run_date desc, s.domain), '[]'::json)
    from (
      select * from seo_competitor_sightings
       where workspace_id = $1 and run_date >= current_date - 30 and status <> 'untracked') s
    left join seo_rank_intents i
      on i.workspace_id = s.workspace_id and i.tag = s.tag)
) blob
`;

export const SEO_BACKLINKS_SQL = `
select json_build_object(
  -- A LOG, not a current-state row: one row per monthly pull. takenOn is
  -- the day WE asked — the vendor states no crawl date — and the render
  -- captions say exactly that.
  'snapshots', (
    select coalesce(json_agg(json_build_object(
        'takenOn', taken_on, 'target', target,
        'referringDomains', referring_domains,
        'referringMainDomains', referring_main_domains,
        'backlinks', backlinks, 'brokenBacklinks', broken_backlinks,
        'referringPages', referring_pages, 'firstSeen', first_seen)
        order by taken_on), '[]'::json)
    from seo_backlink_snapshots where workspace_id = $1),
  -- The newest link-gap request, with the competitors the twenty-target cap
  -- excluded NAMED in dropped — never silently omitted.
  'linkGapPull', (
    select json_build_object(
      'takenOn', taken_on, 'tenantDomain', tenant_domain,
      'competitors', competitors, 'dropped', dropped, 'askedAs', asked_as,
      'scoresKept', scores_kept)
    from seo_link_gap_pulls where workspace_id = $1
    order by taken_on desc limit 1),
  'linkGaps', (
    select coalesce(json_agg(json_build_object(
        'referringDomain', referring_domain, 'linksTo', links_to,
        'missingFrom', missing_from, 'spam', spam_score, 'rank', site_rank)
        order by referring_domain), '[]'::json)
    from seo_link_gaps
   where workspace_id = $1
     and taken_on = (select max(taken_on) from seo_link_gap_pulls where workspace_id = $1)),
  -- R4: the site's own address (empty states name it), whether a tracked
  -- address exists (the checks read it, and only then does the monthly check
  -- run by itself), and the rivals picked today (Link gap tells "no rivals"
  -- from "not checked", and says when they changed after a check).
  'siteUrl', (select site_url from workspaces where id = $1),
  'rankTracked', exists (select 1 from seo_rank_targets where workspace_id = $1),
  'rivals', (
    select coalesce(json_agg(domain order by domain), '[]'::json)
    from seo_competitors where workspace_id = $1 and tier in ('primary', 'secondary'))
) blob
`;

// R3 SCALE: WHAT THE ROOM READS, AND NO MORE (one serverless response is 4.5 MB).
// A stored row goes without the three fields no screen of this read uses (the
// S23 grid and its drawer read them through GET /seo/audit/rows); the link
// graph goes as counts (link-graph.js linkFacts reads either); the crawl before
// goes as its addresses (tests/seo-audit-read-size.test.ts pins the budget).
const ROOM_ROWS = `case when jsonb_typeof(pages) = 'array' and summary ->> 'contract' = 'native-1'
  then coalesce((select jsonb_agg(e - 'linkRecords' - 'resources' - 'headers' order by o)
    from jsonb_array_elements(pages) with ordinality x(e, o)), '[]'::jsonb) else pages end`;
const ROOM_SUMMARY = `case when jsonb_typeof(summary -> 'links' -> 'inlinks') = 'object'
  then jsonb_set(summary, '{links,inlinks}', coalesce((select jsonb_object_agg(k, case jsonb_typeof(v) when 'array' -- or stored as counts
    then jsonb_array_length(v) when 'number' then (v #>> '{}')::numeric else 0 end) from jsonb_each(summary -> 'links' -> 'inlinks') y(k, v)), '{}'::jsonb))
  else summary end`;
const PREVIOUS_PAGES = `case when jsonb_typeof(pages) = 'array' and summary ->> 'contract' = 'native-1'
  then coalesce((select jsonb_agg(jsonb_build_object('url', e -> 'url') order by o)
    from jsonb_array_elements(pages) with ordinality x(e, o)), '[]'::jsonb) else pages end`;

export const SEO_AUDIT_SQL = `
select json_build_object(
  -- S26: the site a list crawl's addresses must be on, so the list form can
  -- say what it will send before the press. The server checks it again.
  'siteUrl', (select site_url from workspaces where id = $1), 'recheckRun', ${RECHECK_RUN_SQL}, -- CVL-388: the newest re-check, by its own row
  -- The crawl the Audit tab renders. status posted/done/failed is the
  -- honesty model: done with empty pages is a real observation; failed
  -- is "we could not measure", never "your site is fine".
  'latest', (
    select json_build_object(
      'id', id, 'taskId', task_id, 'status', status, 'provider', ${PUBLIC_PROVIDER},
      'summary', ${ROOM_SUMMARY}, 'pages', ${ROOM_ROWS}, 'costUsd', cost_usd, 'rowsOnCrawler', (pages is null and provider = 'spider' and status = 'done'),
      'startedAt', started_at, 'finishedAt', finished_at, 'source', source, 'factsPending', ${FACTS_PENDING_SQL()})
    ${LATEST_RUN_FROM}),
  -- S26: the newest crawl OF THE SITE, built ONLY when the latest run is a
  -- list crawl (otherwise it is the latest itself, and sending the pages
  -- twice would double this read for nothing). The Overview reads it in that
  -- case: five listed pages are not the site's verdict.
  'siteLatest', (
    select json_build_object(
      'id', id, 'taskId', task_id, 'status', status, 'provider', ${PUBLIC_PROVIDER},
      'summary', ${ROOM_SUMMARY}, 'pages', ${ROOM_ROWS}, 'costUsd', cost_usd, 'rowsOnCrawler', (pages is null and provider = 'spider' and status = 'done'),
      'startedAt', started_at, 'finishedAt', finished_at, 'source', source)
    from seo_audit_runs where workspace_id = $1 and source <> 'list'
      and (select source from seo_audit_runs where workspace_id = $1
           order by started_at desc limit 1) = 'list'
    order by started_at desc limit 1),
  'full', (select json_build_object('id', id, 'taskId', task_id, 'status', status, 'provider', ${PUBLIC_PROVIDER}, 'startedAt', started_at, 'finishedAt', finished_at, 'source', source,
      'summary', ${ROOM_SUMMARY}, 'pages', ${ROOM_ROWS}, 'costUsd', cost_usd, 'rowsOnCrawler', (pages is null and provider = 'spider' and status = 'done'))
    ${FULL_SHOWN_FROM}), -- CVL-388 S3: the newest FULL crawl, only when a newer run follows it (CVL-500 B: shared)
  -- S34 fix: the newest DONE crawl of the site, built ONLY while the newest one is not done.
  'measured', (
    select json_build_object(
      'id', id, 'taskId', task_id, 'status', status, 'provider', ${PUBLIC_PROVIDER},
      'summary', ${ROOM_SUMMARY}, 'pages', ${ROOM_ROWS}, 'costUsd', cost_usd, 'rowsOnCrawler', (pages is null and provider = 'spider' and status = 'done'),
      'startedAt', started_at, 'finishedAt', finished_at, 'source', source)
    from seo_audit_runs where workspace_id = $1 and source <> 'list' and status = 'done'
      and (select status from seo_audit_runs where workspace_id = $1 and source <> 'list'
           order by started_at desc limit 1) <> 'done'
    order by started_at desc limit 1),
  -- The crawl BEFORE the newest crawl that measured the site, for the
  -- crawl-over-crawl delta. Only a crawl that returned pages can be compared
  -- against: a failed run is missing data, and diffing against it would report
  -- every issue as "new".
  'previous', (
    select json_build_object(
      -- provider and summary travel so a comparison can refuse to cross the
      -- provider swap (S8): "N new / N gone" between two crawlers is the
      -- difference between two vocabularies, printed as a change to the site.
      -- (No backticks in this file: the SQL lives in a template literal.)
      -- R3 scale: the addresses (the page-limit line) and what comparable() reads.
      'id', id, 'status', status, 'pages', ${PREVIOUS_PAGES}, 'provider', ${PUBLIC_PROVIDER}, 'rowsOnCrawler', (pages is null and provider = 'spider' and status = 'done'),
      'summary', jsonb_strip_nulls(jsonb_build_object('contract', summary -> 'contract', 'run', summary -> 'run')),
      'startedAt', started_at, 'finishedAt', finished_at)
    from seo_audit_runs
     where workspace_id = $1 and status = 'done'
       -- S26: a list crawl opened only the pages on its list, so it is never
       -- the crawl another is compared against, and the one this is BEFORE is
       -- the newest crawl of the site (a list crawl is never compared at all).
       -- S34 fix: the newest DONE one, which the screens read while a newer one runs.
       and source <> 'list'
       and id is distinct from (
         select id from seo_audit_runs where workspace_id = $1 and source <> 'list' and status = 'done'
         order by started_at desc limit 1)
    order by started_at desc limit 1),
  -- OUR OWN measurements of the same pages, from the tracker on the site —
  -- not the search provider, and not modelled. This is the join no rank tool
  -- can make: a crawl issue on a page nobody lands on is not the same finding
  -- as the same issue on the page that takes the bookings.
  --
  -- The window is the last 28 complete days. Channel is kept SPLIT rather
  -- than summed, because "sessions" and "sessions that arrived from search"
  -- are different facts and the page table shows both.
  'pixel', (
    select json_build_object(
      'from', (current_date - 28), 'to', (current_date - 1),
      'paths', coalesce((
        select json_agg(json_build_object(
            'path', path, 'sessions', sessions, 'organicSessions', organic_sessions,
            'conversions', conversions, 'organicConversions', organic_conversions,
            'crashes', crashes, 'engagedMsAvg', engaged_ms_avg))
        from (
          select path,
                 sum(sessions)::int sessions,
                 coalesce(sum(sessions) filter (where channel = 'organic_search'), 0)::int organic_sessions,
                 sum(conversions)::int conversions,
                 coalesce(sum(conversions) filter (where channel = 'organic_search'), 0)::int organic_conversions,
                 sum(crashes)::int crashes,
                 case when sum(sessions) > 0
                      then (sum(engaged_ms_total) / sum(sessions))::int else 0 end engaged_ms_avg
            from rollup_daily_paths
           where workspace_id = $1
             and day between current_date - 28 and current_date - 1
           group by path) p), '[]'::json))),
  -- Crawler S21: each crawl's own score line and the basis it was scored on,
  -- never the whole score, so Past audits can print each crawl's dated value
  -- and break the line where two crawls were scored differently. Null for a
  -- crawl with no score.
  'runs', (
    select coalesce(json_agg(json_build_object(
        'id', id, 'status', status, 'source', source, 'costUsd', cost_usd, -- source: History names a list re-check (S3)
        'startedAt', started_at, 'finishedAt', finished_at,
        'score', case when summary ? 'score' and jsonb_typeof(summary -> 'score') = 'object'
                      then jsonb_build_object('display', summary #> '{score,overall,display}',
                                              'basis', summary #> '{score,basis}')
                 end)
        order by started_at desc), '[]'::json)
    from (select * from seo_audit_runs where workspace_id = $1
          order by started_at desc limit 20) r),
  -- S27: the crawl in view, compared with the full crawl of the site before
  -- it, and its change alerts (seo-change-alerts.mjs owns both).
  'changes', ${CHANGES_SQL}
) blob
`;

// U10 — the AI visibility blob lives in seo-ai-sql.mjs (every pull, empty ones included).
export { SEO_AI_SQL } from './seo-ai-sql.mjs';

// Which of this workspace's Google connections exist: its own module since
// S27 (this file was at its 500-line ceiling), re-exported here unchanged.
export { SEO_CONNECTIONS_SQL } from './seo-connections-sql.mjs';

// The status card's half that lives in OUR database: today's metered spend
// (operator_runs, every run type — the ceiling is per-day across all of
// them) against the workspace's own ceiling (NULL = the platform default,
// and the card says which it is). The provider half (balance, price map)
// comes from the free /appendix/user_data call in seo-server.
export const SEO_STATUS_SQL = `
select json_build_object(
  'workspaceName', (select name from workspaces where id = $1),
  'capUsd', (select operator_daily_cost_cap_usd from workspaces where id = $1),
  'spentTodayUsd', cvl_site_day_spend($1),
  'spendByType', (
    -- The jev run types are internal (owner ruling 2026-10-14): the room is told their public names
    -- (packages/db/src/public-names.ts).
    select coalesce(json_agg(json_build_object('runType', case run_type when 'jev_crawl' then 'crawl_estimates'
      when 'error_owner_jev' then 'error_owner_estimates' else replace(run_type, 'jev', 'estimate') end, 'costUsd', c)), '[]'::json)
    from (
      select run_type, sum(cost_usd) c from operator_runs
       where workspace_id = $1 and run_date = current_date and run_type not like 'seo\\_gsc\\_rerun:%' group by 1) s),
  'rankTargetsSet', exists(select 1 from seo_rank_targets where workspace_id = $1)
) blob
`;

/**
 * The insight engine's SEO read — the ONE query the weekly job needs.
 *
 * $1 workspace, $2 from, $3 to. Shaped for `scripts/insight-cron.ts`, which
 * digests it into signals; the dashboard does not use it.
 *
 * WINDOWED WHERE IT CAN BE, AND HONEST WHERE IT CANNOT. Rank readings and the
 * tracker's paths are filtered to the window. A CRAWL IS NOT: crawls are
 * occasional and owner-triggered, so the newest one is very often older than
 * the window. Silently pretending it belongs to the window would date every
 * crawl finding wrongly, so `crawledAt` travels and the rules say how old the
 * crawl was in the sentence they write.
 */
export const SEO_INSIGHT_SQL = `
select json_build_object(
  'crawl', (
    select json_build_object(
      -- THE SUMMARY TRAVELS WITH THE PAGES (S7). It carries the contract
      -- marker, and without it every reader downstream has to guess which
      -- vocabulary the rows are in -- which they did by assuming the old one,
      -- so a native crawl read as a crawl that found nothing.
      'startedAt', started_at, 'summary', summary, 'pages', pages, 'provider', ${PUBLIC_PROVIDER}, 'taskId', task_id)
    from seo_audit_runs
     where workspace_id = $1 and status = 'done'
       -- S26: the site's crawl, never a list crawl of a few of its pages.
       and source <> 'list'
    order by started_at desc limit 1),
  -- Per-path counts from the tracker, over the SAME window the rest of the
  -- engine uses, so a crawl finding and a conversion finding are talking
  -- about the same seven days.
  'paths', coalesce((
    select json_agg(json_build_object(
        'path', path, 'sessions', sessions, 'organicSessions', organic_sessions,
        'conversions', conversions, 'organicConversions', organic_conversions,
        'crashes', crashes, 'engagedMsAvg', engaged_ms_avg))
    from (
      select path,
             sum(sessions)::int sessions,
             coalesce(sum(sessions) filter (where channel = 'organic_search'), 0)::int organic_sessions,
             sum(conversions)::int conversions,
             coalesce(sum(conversions) filter (where channel = 'organic_search'), 0)::int organic_conversions,
             sum(crashes)::int crashes,
             case when sum(sessions) > 0
                  then (sum(engaged_ms_total) / sum(sessions))::int else 0 end engaged_ms_avg
        from rollup_daily_paths
       where workspace_id = $1 and day between $2::date and $3::date
       group by path) p), '[]'::json),
  -- Every reading inside the window, so a rule can see a keyword that was
  -- found early in the week and not found later. distinct on (keyword,
  -- run_date) because a retried intent writes more than one row per day.
  -- Split by MARKET as well as by keyword and day. A rule that saw one
  -- [removed when published: a note that named a real site or a private business detail]
  -- as a rank move.
  'readings', coalesce((
    select json_agg(json_build_object(
        'keyword', keyword, 'runDate', run_date, 'status', status,
        'position', position, 'depth', depth,
        'locationCode', location_code, 'languageCode', language_code,
        'device', device)
        order by location_code, language_code, device, keyword, run_date)
    from (
      select distinct on (location_code, language_code, device, keyword, run_date)
             keyword, run_date, status, position, depth,
             location_code, language_code, device
        from seo_rank_intents
       where workspace_id = $1 and status in ('ranked', 'not_seen')
         and run_date between $2::date and $3::date
       order by location_code, language_code, device, keyword, run_date,
                observed_at desc nulls last) r), '[]'::json),
  -- The markets tracked, as a LIST. It used to be a scalar subselect for the
  -- device column, which raises once a workspace holds two market rows — and
  -- one device was never the whole answer anyway, because desktop and mobile
  -- are two markets rather than a setting.
  'markets', coalesce((
    select json_agg(json_build_object(
        'locationCode', location_code, 'languageCode', language_code,
        'device', device, 'depth', depth)
        order by location_code, language_code, device)
    from seo_rank_targets where workspace_id = $1), '[]'::json),
  'brand', (${BRAND_SQL}) -- CVL-463 #4: seo-brand-sql.mjs
) blob
`;
