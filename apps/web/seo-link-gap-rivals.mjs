// #16 — ONE rival list for the link gap. The room shows a link gap against the
// rivals it USES (seo_competitor_scores.used, business lane, the primary
// market); the press used to ask the promoted ones (seo_competitors primary /
// secondary), so the two lists could be disjoint and every row was dropped on
// screen. The press now asks what the screen shows. When no rival is in use
// yet it falls back to the promoted ones and says which list it compared.
export const USED_RIVALS_SQL = `select domain from seo_competitor_scores
  where workspace_id = $1 and location_code = $2 and lane = 'business' and used
  order by score desc nulls last, domain`;
export const PROMOTED_RIVALS_SQL = `select domain from seo_competitors
  where workspace_id = $1 and tier in ('primary', 'secondary') order by domain`;

/** { domains, list: 'used' | 'promoted' } — the rivals one link-gap press compares. */
export async function linkGapRivals(pool, ws, locationCode) {
  const used = locationCode == null ? [] : (await pool.query(USED_RIVALS_SQL, [ws, locationCode])).rows;
  if (used.length > 0) return { domains: used.map((r) => r.domain), list: 'used' };
  const promoted = (await pool.query(PROMOTED_RIVALS_SQL, [ws])).rows;
  return { domains: promoted.map((r) => r.domain), list: 'promoted' };
}
