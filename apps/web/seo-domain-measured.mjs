// Touch-ups #14 — what the site's OWN data says about organic visits, month by
// month, to stand beside a Domain overview lookup's modelled traffic.
//
// Two measured sources, never blended into one number:
//   - Search Console clicks (`gsc_page_day`, web search, ALL countries);
//   - tracker sessions that arrived from organic search (`sessions.entry_channel
//     = 'organic_search'`, our own internal traffic excluded).
// They count different things (a click is not a visit) and the lookup's figure is
// one country's model, so the room says so in a sentence rather than adding them.
//
// ONLY FOR THE SITE'S OWN DOMAIN. A rival's lookup has no measured data here:
// showing our clicks beside their estimate would be a false comparison, so a
// lookup of any other domain answers `{ own: false }` and nothing is read.
import { normaliseDomain } from './seo-client.mjs';
import { STORED_CHANNEL } from './channel-sql.mjs';

/** The first month to read: the lookup's oldest history month, else 12 months back. */
export function windowStart(history, now = new Date()) {
  const first = (history ?? []).filter((m) => m?.year && m?.month).sort((a, b) => a.year - b.year || a.month - b.month)[0];
  const d = first ? new Date(Date.UTC(first.year, first.month - 1, 1)) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
  return d.toISOString().slice(0, 10);
}

/**
 * ONE Search Console property, never two: gsc_page_day is keyed by property, so a
 * site verified as both `sc-domain:` and a URL prefix holds the same clicks twice
 * and a sum would double them. Prefer the domain property, then a URL prefix on
 * the target's host; with neither matching, a lone property is the site's.
 */
export async function gscProperty(pool, ws, target) {
  const { rows } = await pool.query('select distinct site_url from gsc_page_day where workspace_id = $1', [ws]);
  const urls = rows.map((r) => String(r.site_url));
  const host = normaliseDomain(target);
  const domainProp = urls.find((u) => u.toLowerCase() === `sc-domain:${host}`);
  if (domainProp) return domainProp;
  const prefix = urls.find((u) => {
    try { return normaliseDomain(new URL(u).hostname) === host; } catch { return false; }
  });
  if (prefix) return prefix;
  return urls.length === 1 ? urls[0] : null;
}

/**
 * @param {any} pool pg-shaped
 * @param {string} ws
 * @param {{ target?: string, metrics?: { history?: any[] } } | null} lookup
 * @returns {Promise<null | { own: boolean, from?: string, gsc?: Record<string, number>, sessions?: Record<string, number> }>}
 */
export async function measuredFor(pool, ws, lookup) {
  if (!lookup?.target) return null;
  try {
    const { rows: targets } = await pool.query('select target_domain from seo_rank_targets where workspace_id = $1', [ws]);
    const mine = new Set(targets.map((t) => normaliseDomain(t.target_domain)));
    if (!mine.has(normaliseDomain(lookup.target))) return { own: false };
    const from = windowStart(lookup.metrics?.history);
    const site = await gscProperty(pool, ws, lookup.target);
    const gsc = site
      ? await pool.query(
        `select to_char(date_trunc('month', day), 'YYYY-MM') as m, sum(clicks)::int as n
           from gsc_page_day where workspace_id = $1 and search_type = 'web' and site_url = $3 and day >= $2::date group by 1`,
        [ws, from, site],
      )
      : { rows: [] };
    const sessions = await pool.query(
      `select to_char(date_trunc('month', started_at at time zone 'UTC'), 'YYYY-MM') as m, count(*)::int as n
         from sessions where workspace_id = $1 and ${STORED_CHANNEL} = 'organic_search' and is_internal = false
          and started_at >= $2::date group by 1`,
      [ws, from],
    );
    return {
      own: true,
      from,
      gsc: Object.fromEntries(gsc.rows.map((r) => [r.m, r.n])),
      sessions: Object.fromEntries(sessions.rows.map((r) => [r.m, r.n])),
    };
  } catch (error) {
    // Only a table this database does not have yet (42P01) is "no measured figure";
    // anything else is a real failure and surfaces as the read's error state.
    if (error?.code === '42P01') return null;
    throw error;
  }
}
