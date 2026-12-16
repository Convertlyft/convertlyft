// CVL-388 S25 (R-S25-B02, Appendix B#3 / D#8): what Rankings adds beside each position — how often the page Google
// shows turns visits into results (our tag, 56 days; its own rate with 30+ visits, else the site's, said "estimated",
// as Content briefs) — and the searches worth tracking next: Search Console searches the site sits at 4–20 for
// (page 1 bottom to page 2, the reachable band), shown 20+ times (MIN_VIEWS, as Your next 3 moves), not tracked
// yet, not the brand (its terms and the domain's name, as Worked), money pages first.
import { isBrand } from './seo-flow-text.mjs';
import { MIN_PAGE_VISITS } from './seo-briefs-list.mjs';
import { MIN_VIEWS } from './seo-moves.mjs';

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const q = async (db, sql, params) => rowsOf(await db.query(sql, params));
const pathOf = (url) => { try { return new URL(url).pathname || '/'; } catch { return null; } };
const hostStem = (url) => { try { return new URL(url).hostname.replace(/^www\./, '').split('.')[0]; } catch { return ''; } };

export const SUGGEST_MAX = 10;
export const SUGGEST_BAND = [4, 20];

/** The landing rate of the page at `url`: its own with 30+ visits, else the site's (estimated); null with no visits at all. */
export function landingOf(url, landing, site) {
  const own = landing[pathOf(url)];
  if (own && own.visits >= MIN_PAGE_VISITS) return { results: own.results, visits: own.visits, estimated: false };
  return site.visits ? { results: site.results, visits: site.visits, estimated: true } : null;
}

/** A money page turns its own visits into results: 30+ visits and at least one result in 56 days. */
const isMoney = (url, landing) => {
  const own = landing[pathOf(url)];
  return Boolean(own && own.visits >= MIN_PAGE_VISITS && own.results > 0);
};

/** Searches to track next, from Search Console rows (one per search and page). */
export function suggestToTrack({ gsc, tracked, landing, brandTerms }) {
  const seen = new Set(tracked.map((k) => String(k).toLowerCase()));
  const best = new Map();
  for (const r of gsc) {
    if (r.impressions < MIN_VIEWS) continue;
    const kw = String(r.query).toLowerCase();
    const p = Math.round(Number(r.position) * 10) / 10;
    if (seen.has(kw) || p < SUGGEST_BAND[0] || p > SUGGEST_BAND[1] || isBrand(kw, brandTerms)) continue;
    if (!best.has(kw) || r.impressions > best.get(kw).impressions) best.set(kw, { ...r, position: p });
  }
  return [...best.entries()]
    .map(([keyword, r]) => ({ keyword, position: r.position, impressions: r.impressions, clicks: r.clicks, page: r.page, moneyPage: isMoney(r.page, landing) }))
    .sort((a, b) => Number(b.moneyPage) - Number(a.moneyPage) || b.impressions - a.impressions || a.keyword.localeCompare(b.keyword))
    .slice(0, SUGGEST_MAX);
}

/** Stored rows only: the 56-day landing counts, the newest Search Console window and the brand terms. */
export async function readRankExtras(db, ws, tracked) {
  const land = await q(db,
    `select entry_path as path, count(*)::int as visits, count(*) filter (where converted)::int as results from sessions
      where workspace_id = $1 and is_visit and not coalesce(likely_bot, false) and not coalesce(is_internal, false)
        and started_at >= now() - interval '56 days' group by entry_path`, [ws]);
  const landing = Object.fromEntries(land.map((r) => [r.path, { visits: r.visits, results: r.results }]));
  const site = land.reduce((s, r) => ({ visits: s.visits + r.visits, results: s.results + r.results }), { visits: 0, results: 0 });
  const gsc = await q(db,
    `select query, page, clicks, impressions, position, window_from::text as "from", window_to::text as "to" from seo_gsc_queries
      where workspace_id = $1 and window_to = (select max(window_to) from seo_gsc_queries where workspace_id = $1)`, [ws]);
  const [c] = await q(db, `select c.brand_terms, w.site_url from workspaces w left join seo_site_context c on c.workspace_id = w.id where w.id = $1`, [ws]);
  const stem = hostStem(c?.site_url);
  return {
    landingOf: (url) => (url ? landingOf(url, landing, site) : null),
    suggestToTrack: suggestToTrack({ gsc, tracked, landing, brandTerms: [...(c?.brand_terms ?? []), ...(stem.length > 3 ? [stem] : [])] }),
    searchConsoleWindow: gsc.length ? { from: gsc[0].from, to: gsc[0].to } : null,
  };
}
