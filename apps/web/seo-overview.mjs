// CVL-388 S25 (grill Q27, research/seo4.md §3.1): the SEO Overview, read from what is stored — never a live call.
//   - Search visits: Google's own clicks and impressions (gsc_page_day, web), the last 28 captured days against the
//     28 before, ending at the newest captured day.
//   - Results from search: visits that landed from organic search (our tag's sessions, bots and the owner's own
//     visits left out) over the same days, with how many ended in a result — always with the denominator.
//   - Pages going up and down: the top 3 each by change in clicks, Google's own rule (Search Console Insights);
//     a site with fewer than PAGE_MIN_CLICKS clicks in both windows is ranked by impressions instead.
// The answer sentence is worded from these facts by owner-words.ts seoOverviewAnswer, for the room and the MCP alike.
// S25b: "Your next 3 moves" (seo-moves.mjs) are read here too, so the room and the MCP get them in one answer;
// CVL-482 Q14: and the demand notes beside them.
import { readMoves } from './seo-moves.mjs';
import { STORED_CHANNEL } from './channel-sql.mjs';
import { readChangeSummary } from './seo-change-summary.mjs';
import { isGscRefused } from '../../packages/db/src/gsc-refused.mjs';

export const WINDOW_DAYS = 28;
export const PAGE_MIN_CLICKS = 10;
export const MOVERS = 3;

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const q = async (db, sql, params) => rowsOf(await db.query(sql, params));

/** Up to MOVERS pages each way by `measure` change; a page with no change is neither. */
export function movers(pages, measure) {
  const cur = measure === 'clicks' ? 'clicks' : 'impressions';
  const prev = measure === 'clicks' ? 'prevClicks' : 'prevImpressions';
  const moved = pages.map((p) => ({ page: p.page, now: p[cur], before: p[prev], change: p[cur] - p[prev] })).filter((p) => p.change !== 0);
  return {
    up: moved.filter((p) => p.change > 0).sort((a, b) => b.change - a.change || a.page.localeCompare(b.page)).slice(0, MOVERS),
    down: moved.filter((p) => p.change < 0).sort((a, b) => a.change - b.change || a.page.localeCompare(b.page)).slice(0, MOVERS),
  };
}

/**
 * GET /seo/overview — the Overview's facts. `search` is null with no Search Console capture; `fromSearch.tracked` is
 * false when the site has recorded no result at all in 56 days (nothing to rank by worth yet).
 */
export async function readOverview(db, ws) {
  const [last] = await q(db, `select max(day)::text as day from gsc_page_day where workspace_id = $1 and search_type = 'web'`, [ws]);
  const [st] = await q(db, `select type from site_types where workspace_id = $1 and status in ('confirmed', 'estimated')`, [ws]);
  const [conn] = await q(db, `select status, asset_ref from connections where workspace_id = $1 and provider = 'google_search_console'`, [ws]);
  const to = last?.day ?? null;
  // Review e: connected with a property and no number yet — did the daily read fail? (its last error, web search).
  const [cov] = !to && conn?.status === 'connected' && conn.asset_ref
    ? await q(db, `select last_error from gsc_capture_coverage where workspace_id = $1 and search_type = 'web' order by last_attempt_at desc limit 1`, [ws]) : [];
  let search = null;
  let pages = [];
  if (to) {
    pages = (await q(db,
      // One page per address without its query string: a tagged link Google indexed (?utm_…) is the same page.
      `select split_part(page, '?', 1) as page,
              -- CVL-482: the stored addresses behind it, so the moves' per-search read matches raw page values (indexable).
              array_agg(distinct page) as raw,
              coalesce(sum(clicks) filter (where day > $2::date - ${WINDOW_DAYS}), 0)::int as clicks,
              coalesce(sum(impressions) filter (where day > $2::date - ${WINDOW_DAYS}), 0)::int as impressions,
              coalesce(sum(clicks) filter (where day <= $2::date - ${WINDOW_DAYS}), 0)::int as "prevClicks",
              coalesce(sum(impressions) filter (where day <= $2::date - ${WINDOW_DAYS}), 0)::int as "prevImpressions",
              -- CVL-482 Q14: Google's average position per window, weighted by times shown (null with none shown).
              (sum(position * impressions) filter (where day > $2::date - ${WINDOW_DAYS}) / nullif(sum(impressions) filter (where day > $2::date - ${WINDOW_DAYS}), 0))::float as position,
              (sum(position * impressions) filter (where day <= $2::date - ${WINDOW_DAYS}) / nullif(sum(impressions) filter (where day <= $2::date - ${WINDOW_DAYS}), 0))::float as "prevPosition"
         from gsc_page_day
        where workspace_id = $1 and search_type = 'web' and day > $2::date - ${2 * WINDOW_DAYS} and day <= $2::date
        group by 1`, [ws, to]));
    const sum = (k) => pages.reduce((s, p) => s + p[k], 0);
    search = {
      from: shift(to, -(WINDOW_DAYS - 1)), to,
      clicks: sum('clicks'), impressions: sum('impressions'), prevClicks: sum('prevClicks'), prevImpressions: sum('prevImpressions'),
    };
  }
  // CVL-969: the days after the newest final one that Search Console already shows (0597, web), summed apart and
  // labelled provisional: never in the 28/28 above, the movers or the moves.
  const [fresh] = to ? await q(db,
    `select min(day)::text as "from", max(day)::text as "to", count(distinct day)::int as days,
            coalesce(sum(clicks), 0)::int as clicks, coalesce(sum(impressions), 0)::int as impressions
       from gsc_page_day_fresh where workspace_id = $1 and day > $2::date`, [ws, to]) : [];
  // The same days as Search Console when it is there; else the last 28 days. CVL-498: the site's own days
  // (report_timezone), as the traffic banner beside it counts them (live-sql.mjs ANALYTICS_SQL), never UTC midnights.
  const [zone] = await q(db, `select report_timezone as tz from workspaces where id = $1`, [ws]);
  const tz = zone?.tz ?? 'UTC';
  const end = to ?? new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  const dayStart = (n) => `(($2::date + ${n})::timestamp at time zone $3)`;
  const [t] = await q(db,
    `select count(*) filter (where started_at >= ${dayStart(-(WINDOW_DAYS - 1))})::int as visits,
            count(*) filter (where started_at >= ${dayStart(-(WINDOW_DAYS - 1))} and converted)::int as results,
            count(*) filter (where started_at < ${dayStart(-(WINDOW_DAYS - 1))})::int as "prevVisits",
            count(*) filter (where started_at < ${dayStart(-(WINDOW_DAYS - 1))} and converted)::int as "prevResults"
       from sessions
      where workspace_id = $1 and is_visit and ${STORED_CHANNEL} = 'organic_search'
        and not coalesce(likely_bot, false) and not coalesce(is_internal, false)
        and started_at >= ${dayStart(-(2 * WINDOW_DAYS - 1))} and started_at < ${dayStart(1)}`, [ws, end, tz]);
  const [any] = await q(db,
    `select exists (select 1 from sessions where workspace_id = $1 and converted and started_at >= ${dayStart(-(2 * WINDOW_DAYS - 1))}) as tracked`, [ws, end, tz]);
  const measure = search && search.clicks + search.prevClicks >= PAGE_MIN_CLICKS ? 'clicks' : 'impressions';
  const { moves, notes } = await readMoves(db, ws, { pages, tracked: Boolean(any?.tracked), end });
  return {
    siteType: st?.type ?? null,
    // As the room's gsc-state.js reads the same row: a site connected today has no numbers yet and is not "not connected".
    searchConsole: to ? 'connected' : conn?.status === 'needs_reauth' ? 'reconnect' : conn?.status !== 'connected' ? 'not-connected' : !conn.asset_ref ? 'no-property' : 'waiting',
    // Review e: waiting, and Search Console's daily read failed before any number arrived (said, never "no page is slipping").
    captureFailed: cov?.last_error != null,
    // CVL-1019: the failure is Google refusing the connected account on this property (the room says why and what to do).
    captureRefused: isGscRefused(cov?.last_error),
    window: { from: shift(end, -(WINDOW_DAYS - 1)), to: end, days: WINDOW_DAYS, basis: to ? 'search-console' : 'last-28-days' },
    search,
    provisional: fresh?.to ? fresh : null,
    fromSearch: { visits: t?.visits ?? 0, results: t?.results ?? 0, prevVisits: t?.prevVisits ?? 0, prevResults: t?.prevResults ?? 0, tracked: Boolean(any?.tracked) },
    pages: search ? { measure, ...movers(pages, measure) } : null,
    moves,
    // CVL-482 Q14: pages shown less while their position held (fewer people searched): a quiet note each, no button.
    notes,
    // CVL-461 S21 (seo_change_push): since the last scan, the owner's fixes and new problems; null while off.
    changes: await readChangeSummary(db, ws),
  };
}

const shift = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
