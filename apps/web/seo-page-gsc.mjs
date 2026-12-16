// CVL-446 #14: a search's mapped page, its Search Console figures. Kept out of seo-room-reads.mjs (500-line ceiling).
const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
const q = async (db, sql, params) => rowsOf(await db.query(sql, params));

/**
 * The Overview's window (the 28 days ending on the newest captured day, web search, the address without its query
 * string, seo-overview.mjs), so this page reads the same figures there and here. pageGsc keeps its old shape;
 * mappedPageGsc says which page and which days (the PAGE's totals, never one search's).
 */
export async function pageGscFor(db, ws, pageUrl) {
  if (!pageUrl) return { pageGsc: null, mappedPageGsc: null };
  const [last] = await q(db, `select max(day)::text as day from gsc_page_day where workspace_id = $1 and search_type = 'web'`, [ws]);
  if (!last?.day) return { pageGsc: null, mappedPageGsc: null };
  const page = String(pageUrl).split('?')[0];
  const [g] = await q(db,
    `select sum(clicks)::int as clicks, sum(impressions)::int as impressions, count(*)::int as days from gsc_page_day
      where workspace_id = $1 and search_type = 'web' and split_part(page, '?', 1) = $2 and day > $3::date - 28 and day <= $3::date`,
    [ws, page, last.day]);
  if (!g || !(g.days > 0)) return { pageGsc: null, mappedPageGsc: null };
  const from = new Date(Date.parse(`${last.day}T00:00:00Z`) - 27 * 86_400_000).toISOString().slice(0, 10);
  const totals = { clicks: g.clicks ?? 0, impressions: g.impressions ?? 0 };
  return { pageGsc: totals, mappedPageGsc: { page, from, to: last.day, ...totals } };
}
