// CVL-461 S14 — RANKED BY WHAT IS AT STAKE. What a crawl finding's pages earned in 28 days: Google's views and clicks
// on them (Search Console, gsc_page_day, the Overview's window) and the visits and results the tracker counted there
// (the audit blob's `pixel`, the same 28 days). Within an impact class the one fix-first order ranks by it
// (packages/db/src/fix-first-order.ts), so a problem on the pages that earn comes before the same kind on pages
// nobody visits (owner grill Q27, point in time).
//
// Behind seo_stake_rank (default OFF), on the shared order (seo_shared_order). Plain ESM: the SEO server loads it.
//
// HONEST NUMBERS. Both sources are measured, never blended into one figure. A finding carries its sample pages, not
// every page (at most 10), so each sum is AT LEAST what is shown (`pagesComplete: false`). A site with no Search
// Console page rows (or none in the window) has `googleViews: null` — not measured, never 0 (page-impact.js).

/** The tracker's path for a crawled address — page-impact.js's one rule: no trailing slash, except the root. A copy of
 *  seo-speed.mjs pathKey: importing that module would put its tables on the MCP's pool (0211). */
function pathKey(url) {
  try {
    const p = new URL(url).pathname;
    return p.length > 1 ? p.replace(/\/+$/, '') || '/' : p;
  } catch {
    return null;
  }
}

export const STAKE_FLAG = 'seo_stake_rank';
export const STAKE_DAYS = 28;

/** Search Console's 28 days per page, ending on its newest day (seo-overview.mjs's window), starting no earlier than
 *  its first stored day in them: a capture younger than 28 days says the days it holds. */
export const STAKE_GSC_SQL = `with last as (select max(day) as day from gsc_page_day where workspace_id = $1 and search_type = 'web'),
  win as (select greatest((select min(p.day) from gsc_page_day p where p.workspace_id = $1 and p.search_type = 'web'
                                and p.day > last.day - ${STAKE_DAYS}), last.day - ${STAKE_DAYS - 1}) as day_from, last.day as day_to from last)
  select split_part(g.page, '?', 1) as page, sum(g.clicks)::int as clicks, sum(g.impressions)::int as impressions,
         win.day_from::text as "from", win.day_to::text as "to"
    from gsc_page_day g, win
   where g.workspace_id = $1 and g.search_type = 'web' and g.day >= win.day_from and g.day <= win.day_to
   group by 1, win.day_from, win.day_to`;
/** The same rows as one blob, for the SEO server's read cache (cachedBlob). */
export const STAKE_GSC_BLOB_SQL = `select coalesce(json_agg(s), '[]'::json) as blob from (${STAKE_GSC_SQL}) s`;

const bareHost = (h) => String(h ?? '').toLowerCase().replace(/^www\./, '');
const hostOf = (url) => { try { return bareHost(new URL(url).hostname); } catch { return null; } };
const urlOf = (s) => (typeof s === 'string' ? s : typeof s?.url === 'string' ? s.url : null);

const shift = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * The lookups one audit read needs: Search Console rows by path (the site's own host only), and the tracker's paths.
 * `gsc` null when Search Console has no page rows for the site.
 */
export function stakeIndex(gscRows, pixel, siteUrl) {
  const site = hostOf(siteUrl);
  let gsc = null;
  let gscTo = null;
  let gscFrom = null;
  if (Array.isArray(gscRows) && gscRows.length) {
    gsc = new Map();
    for (const r of gscRows) {
      gscTo = r.to ?? gscTo;
      gscFrom = r.from ?? gscFrom;
      if (site && hostOf(r.page) !== site) continue;
      const k = pathKey(r.page);
      if (!k) continue;
      const at = gsc.get(k) ?? { clicks: 0, impressions: 0 };
      at.clicks += Number(r.clicks) || 0;
      at.impressions += Number(r.impressions) || 0;
      gsc.set(k, at);
    }
    // Rows only for other hosts: nothing measured for this site, not zero.
    if (gsc.size === 0) { gsc = null; gscTo = null; gscFrom = null; }
  }
  const tracker = new Map();
  for (const p of Array.isArray(pixel?.paths) ? pixel.paths : []) {
    // Through the same rule as a crawled address (page-impact.js indexPixelPaths): encoded, no query or fragment.
    const k = typeof p?.path === 'string' ? pathKey(`https://x${p.path.startsWith('/') ? '' : '/'}${p.path}`) : null;
    if (!k) continue;
    const at = tracker.get(k) ?? { sessions: 0, conversions: 0 };
    at.sessions += Number(p.sessions) || 0;
    at.conversions += Number(p.conversions) || 0;
    tracker.set(k, at);
  }
  return {
    gsc, tracker,
    window: {
      google: gscTo ? { from: gscFrom ?? shift(gscTo, -(STAKE_DAYS - 1)), to: gscTo } : null,
      tracker: pixel?.from && pixel?.to ? { from: pixel.from, to: pixel.to } : null,
    },
  };
}

/** One finding's stake over the pages it names (its samples). */
export function stakeOf(issue, index) {
  const pages = [...new Set((Array.isArray(issue?.samples) ? issue.samples : []).map(urlOf).map((u) => (u ? pathKey(u) : null)).filter(Boolean))];
  let googleViews = index.gsc ? 0 : null;
  let googleClicks = index.gsc ? 0 : null;
  let visits = 0;
  let enquiries = 0;
  for (const k of pages) {
    const g = index.gsc?.get(k);
    if (g) { googleViews += g.impressions; googleClicks += g.clicks; }
    const t = index.tracker.get(k);
    if (t) { visits += t.sessions; enquiries += t.conversions; }
  }
  return { googleViews, googleClicks, visits, enquiries, pagesCounted: pages.length, pagesComplete: false };
}

/** Stake onto every finding of each crawl the audit read carries, on a copy: the read is cached. */
export function withStake(blob, gscRows) {
  if (!blob || typeof blob !== 'object') return blob;
  const index = stakeIndex(gscRows, blob.pixel, blob.siteUrl);
  const out = { ...blob, stakeWindow: { ...index.window, days: STAKE_DAYS, atLeast: true } };
  for (const key of ['full', 'latest', 'siteLatest', 'measured']) {
    const run = blob[key];
    if (!Array.isArray(run?.summary?.issues)) continue;
    out[key] = { ...run, summary: { ...run.summary, issues: run.summary.issues.map((i) => ({ ...i, stake: stakeOf(i, index) })) } };
  }
  return out;
}

/** GET /seo/audit's read with each finding's stake, while seo_stake_rank is on; off, the read as it is. `readGsc`
 *  reads STAKE_GSC_BLOB_SQL cached with the read (same key family, so a bust clears both). A failed read ranks without
 *  stake, logged: it is never shown as "not measured". */
export async function withStakeIfOn(read, { pool, flagOn, readGsc }) {
  if (!(await flagOn(pool, STAKE_FLAG))) return read;
  try {
    const gscRows = await readGsc(STAKE_GSC_BLOB_SQL);
    return withStake(read, Array.isArray(gscRows) ? gscRows : []);
  } catch (err) {
    console.error('/seo/audit stake read failed:', err.message);
    return read;
  }
}
