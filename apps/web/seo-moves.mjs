// CVL-388 S25b (grill Q27, research/seo4.md §4): "Your next 3 moves" on the SEO Overview.
// v1 is ranked by MEASURED numbers only (owner may overrule; logged on CVL-388 as a deviation from Q27): Google views
// (Search Console impressions, 28 days) × how often the page converts (our tag: its own rate with 30+ visits in 56 days,
// else the site's rate, said "estimated"). No modelled click gain: no curve is invented. Kinds, one move per page, the
// cheapest first on a tie:
//   snippet  a search where the page shows at 4–10 but is rarely clicked → its title and description;
//   push     a search where it shows at 11–20 → a content brief to reach page 1;
//   recover  a page Google showed >30% less than the 28 days before AND whose average position fell 3+ places
//            (or is not known) → refresh it (its lost views count). CVL-482 Q14 (owner 2026-10-24): when the position
//            held within 2 places, fewer people searched: that is a quiet note (demandNotes), never a move. The move
//            names the searches that lost the most views (seo_gsc_query_day, the same two windows).
//   indexed  a page that brings results but Google has not indexed (URL inspection) → get it indexed (ranked last:
//            with no views there is nothing to multiply).

export const MOVES = 3;
export const MIN_VIEWS = 20;
export const MIN_PAGE_VISITS = 30;
export const RECOVER_DROP = 0.3;
/** Fewer results than this in 56 days and the moves rank by Google views alone, and say so: a rate of 0 of 83 ranks nothing. */
export const MIN_RESULTS = 5;
const EFFORT = { snippet: 0, push: 1, recover: 2, indexed: 3 };
/** Q14: a page whose average position moved by at most this many places held its place. */
export const HELD_PLACES = 2;
/** Q14: "Refresh this page" once the average position fell this many places or more. */
export const FELL_PLACES = 3;
/** CVL-482 1.1: the searches a refresh move names, the most views lost first. */
export const LOST_SEARCHES = 3;
/** Q14: at most this many demand notes under the moves. */
export const NOTES = 3;
const DAYS = 28;

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const q = async (db, sql, params) => rowsOf(await db.query(sql, params));
const pathOf = (url) => { try { return new URL(url).pathname || '/'; } catch { return String(url ?? ''); } };
/** A page Google showed >30% less than the 28 days before (with enough views before to say). */
const dropped = (p) => p.prevImpressions >= MIN_VIEWS && p.impressions <= p.prevImpressions * (1 - RECOVER_DROP);
/** Q14: places the page's average position moved (positive = further down); null when either window has none. */
const fellBy = (p) => (p.position != null && p.prevPosition != null ? p.position - p.prevPosition : null);
/** Q14: a dropped page whose position held: fewer people searched. */
const heldPlace = (p) => { const f = fellBy(p); return f != null && Math.abs(f) <= HELD_PLACES; };
/** Q14: a dropped page whose position fell 3+ places, or is not known: "Refresh this page". A rise, or a fall between
 * held and fell (2 < Δ < 3), is neither a move nor a note. */
const fellFar = (p) => { const f = fellBy(p); return f == null || f >= FELL_PLACES; };

/**
 * The moves, from what readOverview and the loader below read. `landing`: path → { visits, results } (56 days, every
 * channel); `site`: the site's own { visits, results }; `tracked`: any result in 56 days.
 * @param {{ queries?: Array<{ query: string, page: string, position: number, impressions: number, clicks: number }>,
 *   pages?: Array<{ page: string, impressions: number, prevImpressions: number, clicks?: number, prevClicks?: number, position?: number | null, prevPosition?: number | null }>,
 *   landing?: Record<string, { visits: number, results: number }>, site?: { visits: number, results: number },
 *   tracked?: boolean, notIndexed?: string[], lost?: Record<string, Array<{ query: string, views: number, before: number, lost: number }>> }} input
 * `lost`: page → its searches that lost views (lostByPage), the most lost first; absent when the per-search days are
 * not stored, and the move then names the page's biggest search now, as before.
 */
export function nextMoves({ queries = [], pages = [], landing = {}, site = { visits: 0, results: 0 }, tracked = false, notIndexed = [], lost = {} }) {
  const rateOf = (page) => {
    const own = landing[pathOf(page)];
    if (own && own.visits >= MIN_PAGE_VISITS) return { results: own.results, visits: own.visits, estimated: false };
    return { results: site.results, visits: site.visits, estimated: true };
  };
  const byResults = tracked && site.results >= MIN_RESULTS;
  const stakeOf = (views, rate) => (byResults ? (rate.visits ? (views * rate.results) / rate.visits : 0) : views);
  // A search's own click rate at 4–10 on this site, when it has enough to say; else only searches with no click qualify.
  const band = queries.filter((x) => x.position >= 4 && x.position <= 10);
  const bandViews = band.reduce((s, x) => s + x.impressions, 0);
  const bandRate = bandViews >= 100 ? band.reduce((s, x) => s + x.clicks, 0) / bandViews : null;
  const all = [];
  for (const x of queries) {
    if (x.impressions < MIN_VIEWS) continue;
    const rate = rateOf(x.page);
    if (x.position >= 4 && x.position <= 10 && (x.clicks === 0 || (bandRate != null && x.clicks / x.impressions < bandRate))) {
      all.push({ kind: 'snippet', page: x.page, query: x.query, position: round1(x.position), views: x.impressions, clicks: x.clicks, rate, stake: stakeOf(x.impressions, rate) });
    } else if (x.position > 10 && x.position <= 20) {
      all.push({ kind: 'push', page: x.page, query: x.query, position: round1(x.position), views: x.impressions, clicks: x.clicks, rate, stake: stakeOf(x.impressions, rate) });
    }
  }
  for (const p of pages) {
    // Q14: views down with the position held is demand, not the page: a note (demandNotes), never a move; a move only
    // when the position fell 3+ places (or is not known).
    if (!dropped(p) || !fellFar(p)) continue;
    const rate = rateOf(p.page);
    const lostSearches = (lost[p.page] ?? []).slice(0, LOST_SEARCHES);
    const top = lostSearches[0] ?? queries.filter((x) => x.page === p.page).sort((a, b) => b.impressions - a.impressions)[0];
    const fell = fellBy(p);
    all.push({
      kind: 'recover', page: p.page, query: top?.query ?? null, views: p.impressions, before: p.prevImpressions, lost: p.prevImpressions - p.impressions,
      ...(lost[p.page] ? { lostSearches } : {}), ...(fell != null ? { position: round1(p.position), prevPosition: round1(p.prevPosition) } : {}),
      rate, stake: stakeOf(p.prevImpressions - p.impressions, rate),
    });
  }
  for (const url of notIndexed) {
    const own = landing[pathOf(url)];
    if (!own || own.results === 0) continue;
    all.push({ kind: 'indexed', page: url, query: null, views: 0, rate: { results: own.results, visits: own.visits, estimated: false }, stake: -1 / (1 + own.results) });
  }
  // One per page: its biggest stake, the cheapest kind on a tie.
  const best = new Map();
  for (const m of all.sort((a, b) => b.stake - a.stake || EFFORT[a.kind] - EFFORT[b.kind])) if (!best.has(m.page)) best.set(m.page, m);
  return [...best.values()].slice(0, MOVES).map((m) => ({ ...m, stake: m.kind === 'indexed' ? null : round1(m.stake), unit: byResults ? 'results' : 'views' }));
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Q14 (owner 2026-10-24): the pages Google showed >30% less while their average position held within 2 places —
 * fewer people searched. A quiet note each, no button, the most views lost first. `lastYear`: page → its views in the
 * same two windows a year before, read only with 13+ months stored (else absent); `lastYearMonth` names that month
 * ("October"). The note says "same as last October" only when that year's same days dipped by 30%+ too.
 * @param {{ pages?: Array<{ page: string, impressions: number, prevImpressions: number, position?: number | null, prevPosition?: number | null }>,
 *   lost?: Record<string, Array<{ query: string, views: number, before: number, lost: number }>>,
 *   lastYear?: Record<string, { impressions: number, prevImpressions: number }>, lastYearMonth?: string | null }} input
 */
export function demandNotes({ pages = [], lost = {}, lastYear = {}, lastYearMonth = null }) {
  return pages.filter((p) => dropped(p) && heldPlace(p))
    .map((p) => {
      const ly = lastYearMonth ? lastYear[p.page] : null;
      return {
        kind: 'demand', page: p.page, query: lost[p.page]?.[0]?.query ?? null, views: p.impressions, before: p.prevImpressions,
        position: round1(p.position), sameAsLastYear: ly && dropped(ly) ? lastYearMonth : null,
      };
    })
    .sort((a, b) => (b.before - b.views) - (a.before - a.views) || a.page.localeCompare(b.page))
    .slice(0, NOTES);
}

/**
 * CVL-482 1.1: per page, its searches that Google showed less in the last 28 days than the 28 before (seo_gsc_query_day,
 * the days ending `end`), the most views lost first. Pages without a stored search day are absent (not "none lost").
 * `pages` are the STORED addresses (with any query string, readOverview's `raw`), matched as they are so the filter is
 * checked inside the primary key index (workspace_id, site_url, day, query, page) with no heap read per row of the
 * window; the answer is keyed by the address without its query string, as the moves are.
 */
export async function lostByPage(db, ws, pages, end) {
  if (pages.length === 0) return {};
  const rows = await q(db,
    `select page, query, views, before from (
        select split_part(page, '?', 1) as page, query,
               coalesce(sum(impressions) filter (where day > $2::date - ${DAYS}), 0)::int as views,
               coalesce(sum(impressions) filter (where day <= $2::date - ${DAYS}), 0)::int as before
          from seo_gsc_query_day
         where workspace_id = $1 and day > $2::date - ${2 * DAYS} and day <= $2::date and page = any($3::text[])
         group by 1, 2) x
      order by page, before - views desc, query`, [ws, end, pages]);
  const out = {};
  for (const r of rows) {
    const list = out[r.page] ?? (out[r.page] = []);
    if (r.before > r.views) list.push({ query: r.query, views: r.views, before: r.before, lost: r.before - r.views });
  }
  return out;
}

/** Q14: the same two windows a year before, per page, only with 13+ months stored (both windows held); else {}. */
async function lastYearOf(db, ws, pages, end) {
  if (pages.length === 0) return { lastYear: {}, lastYearMonth: null };
  const back = 365;
  const [h] = await q(db, `select (min(day) <= $2::date - ${back + 2 * DAYS - 1}) as held from gsc_page_day where workspace_id = $1 and search_type = 'web'`, [ws, end]);
  if (!h?.held) return { lastYear: {}, lastYearMonth: null };
  const rows = await q(db,
    `select split_part(page, '?', 1) as page,
            coalesce(sum(impressions) filter (where day > $2::date - ${back + DAYS}), 0)::int as impressions,
            coalesce(sum(impressions) filter (where day <= $2::date - ${back + DAYS}), 0)::int as "prevImpressions"
       from gsc_page_day
      where workspace_id = $1 and search_type = 'web' and day > $2::date - ${back + 2 * DAYS} and day <= $2::date - ${back}
        and split_part(page, '?', 1) = any($3::text[])
      group by 1`, [ws, end, pages]);
  const d = new Date(`${end}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - back);
  return { lastYear: Object.fromEntries(rows.map((r) => [r.page, r])), lastYearMonth: d.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }) };
}

/** The moves' own reads beside readOverview's: the searches (latest 28-day window), landing pages, indexing; Q14's notes. */
export async function readMoves(db, ws, { pages, tracked, end }) {
  const queries = await q(db,
    `select query, split_part(page, '?', 1) as page, clicks::int as clicks, impressions::int as impressions, position::float as position from seo_gsc_queries
      where workspace_id = $1 and window_to = (select max(window_to) from seo_gsc_queries where workspace_id = $1)`, [ws]);
  const land = await q(db,
    `select entry_path as path, count(*)::int as visits, count(*) filter (where converted)::int as results from sessions
      where workspace_id = $1 and is_visit and not coalesce(likely_bot, false) and not coalesce(is_internal, false)
        and started_at >= $2::date - 55 and started_at < $2::date + 1
      group by entry_path`, [ws, end]);
  const landing = Object.fromEntries(land.map((r) => [r.path, { visits: r.visits, results: r.results }]));
  const site = land.reduce((s, r) => ({ visits: s.visits + r.visits, results: s.results + r.results }), { visits: 0, results: 0 });
  const notIndexed = (await q(db,
    `select url from (select distinct on (url) url, outcome from gsc_url_inspections where workspace_id = $1 order by url, inspected_at desc) x
      where outcome = 'NEUTRAL'`, [ws])).map((r) => r.url);
  const fell = pages.filter((p) => dropped(p) && (fellFar(p) || heldPlace(p))).flatMap((p) => p.raw ?? [p.page]);
  const lost = await lostByPage(db, ws, fell, end);
  const { lastYear, lastYearMonth } = await lastYearOf(db, ws, pages.filter((p) => dropped(p) && heldPlace(p)).map((p) => p.page), end);
  return { moves: nextMoves({ queries, pages, landing, site, tracked, notIndexed, lost }), notes: demandNotes({ pages, lost, lastYear, lastYearMonth }), site };
}
