// CVL-461 S18 — THE SEARCH CONSOLE SEED READ, moved here from seo-google-facts.mjs unchanged so the one crawl-config
// builder (seo-crawl-config.mjs) and the doors that run on the dashboard's pool (the MCP tool, the chat) can read it
// without importing the Google facts cron's whole graph. seo-google-facts.mjs re-exports every name.
export const GSC_WINDOW_DAYS = 28;
/** The spider's own bound on a seed list (src/data/google-facts.ts). */
export const GSC_SEED_LIMIT = 5_000;

/** The `connections.environment` this process reads, by the rule
 *  apps/web/server.mjs and the connect service share. */
export function connectEnvironment(env) {
  return env?.CONNECT_ENVIRONMENT === 'development' ? 'development' : 'production';
}

/** Today on the Search Console clock — the day Google's daily quota is on. */
export function gscDay(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(now);
}

/** The workspace's connected Search Console property, or null. The same
 *  "connected with a property" test the capture applies (gsc-capture.ts). */
export async function gscConnection(pool, ws, environment) {
  const { rows } = await pool.query(
    `select asset_ref as site_url, pipedream_account_id as account_id
       from connections
      where workspace_id = $1 and provider = 'google_search_console' and environment = $2
        and status = 'connected' and asset_ref is not null and pipedream_account_id is not null
      limit 1`,
    [ws, environment],
  );
  return rows[0] ? { siteUrl: rows[0].site_url, accountId: rows[0].account_id } : null;
}

/** CVL-551: the connected account's Search Console permission on the property (0500), or null: not stored (picked
 *  before 0500, or a property it was never read for) or the column not there yet. Only 'siteOwner' is verified. */
export async function gscPermission(pool, ws, environment) {
  try {
    const { rows } = await pool.query(
      `select asset_permission from connections
        where workspace_id = $1 and provider = 'google_search_console' and environment = $2 and status = 'connected'
          and asset_permission_ref = asset_ref limit 1`, // CVL-551: the permission read for the property picked now
      [ws, environment]);
    return rows[0]?.asset_permission ?? null;
  } catch { return null; }
}

/** The last GSC_WINDOW_DAYS days the capture covers for web search, or null
 *  when it covers none yet. */
export async function gscWindow(pool, ws, siteUrl) {
  const { rows } = await pool.query(
    `select covered_from::text as covered_from, covered_through::text as covered_through
       from gsc_capture_coverage
      where workspace_id = $1 and site_url = $2 and search_type = 'web' and covered_through is not null`,
    [ws, siteUrl],
  );
  const c = rows[0];
  if (!c) return null;
  const start = new Date(`${c.covered_through}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - (GSC_WINDOW_DAYS - 1));
  const from = start.toISOString().slice(0, 10);
  return { from: from > c.covered_from ? from : c.covered_from, to: c.covered_through };
}

const bareHost = (u) => {
  try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; }
};

/** The same site as the crawl, the leading `www.` aside: a domain property
 *  reports every subdomain, and those are another crawl's pages. */
export function sameSite(url, crawlUrl) {
  const a = bareHost(url);
  return a !== null && a === bareHost(crawlUrl);
}

/**
 * The site's pages with impressions in the window, most impressions first,
 * and the site's total clicks over ALL of them (the denominator of a weight is
 * never cut by a list cap). `gsc_page_day.page` is exactly what Google
 * returned, so it is passed on as returned; the spider keys it by its own URL
 * identity.
 */
export async function gscSitePages(pool, ws, siteUrl, win, crawlUrl) {
  const { rows } = await pool.query(
    `select page, sum(clicks)::int as clicks, sum(impressions)::int as impressions
       from gsc_page_day
      where workspace_id = $1 and site_url = $2 and search_type = 'web' and day between $3::date and $4::date
      group by page
     having sum(impressions) > 0`,
    [ws, siteUrl, win.from, win.to],
  );
  const pages = rows
    .filter((r) => /^https?:\/\//i.test(r.page) && r.page.length <= 2048 && sameSite(r.page, crawlUrl))
    .map((r) => ({ url: r.page, clicks: Number(r.clicks), impressions: Number(r.impressions) }))
    .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks || (a.url < b.url ? -1 : 1));
  return { pages, totalClicks: pages.reduce((n, p) => n + p.clicks, 0) };
}

/** Each page's share of the site's clicks in the window: the importance
 *  weight S21's score gives Search Console. Null only when the window holds
 *  no clicks at all — then there is no share to give. */
export function clickWeights(pages, totalClicks) {
  return pages.map((p) => ({ ...p, weight: totalClicks > 0 ? p.clicks / totalClicks : null }));
}

/**
 * THE SEEDS for a crawl of `crawlUrl`: `{ seeds, reason }`. `reason` names why
 * there are none ('search-console-not-connected', 'search-console-not-captured'),
 * and is null when there are some — or none because Google reports no page of
 * this site. At most `limit` (the crawl's own page budget: a seed past it would
 * never be opened).
 */
export async function gscSeedsFor(pool, ws, environment, crawlUrl, limit) {
  const conn = await gscConnection(pool, ws, environment);
  if (!conn) return { seeds: [], reason: 'search-console-not-connected' };
  const win = await gscWindow(pool, ws, conn.siteUrl);
  // CVL-461 S43: the owner proved this site in Search Console, so the crawler may read it faster (seo_verified_pace).
  // CVL-551: proved means the connected account OWNS the property (permissionLevel siteOwner, 0500), and its data was
  // captured; a connection alone, or an unverified, restricted or full user, is not the owner's verified site.
  const verified = win && ownsSite(conn.siteUrl, crawlUrl) && await verifiedPaceOn(pool)
    && (await gscPermission(pool, ws, environment)) === 'siteOwner' ? { verified: true } : {}; // only when true: the shape is as before
  if (!win) return { seeds: [], reason: 'search-console-not-captured' };
  const { pages } = await gscSitePages(pool, ws, conn.siteUrl, win, crawlUrl);
  return { seeds: pages.slice(0, Math.min(limit, GSC_SEED_LIMIT)).map((p) => p.url), reason: null, ...verified };
}

/** CVL-461 S43, default OFF: send the crawler `verifiedOwner` (its floor drops to 70 ms under SPIDER_ADAPTIVE_PACE).
 *  The crawler refuses a config key it does not know, so this is turned on only once the crawler that reads it is
 *  live. Read off the runtime_flags row (a missing table or row reads off). */
export const VERIFIED_PACE_FLAG = 'seo_verified_pace';
async function verifiedPaceOn(pool) {
  try { return (await pool.query('select enabled from runtime_flags where name = $1', [VERIFIED_PACE_FLAG])).rows[0]?.enabled === true; } catch { return false; }
}

/** Whether the Search Console property `siteUrl` covers `crawlUrl`'s host: a domain property (sc-domain:) covers its
 *  subdomains; a URL-prefix property its own host, with or without www — only when it is the whole site (path /):
 *  a verified /blog/ is not the owner of the rest. */
export function ownsSite(siteUrl, crawlUrl) {
  let host;
  try { host = new URL(crawlUrl).hostname.toLowerCase(); } catch { return false; }
  const prop = String(siteUrl ?? '').toLowerCase();
  if (prop.startsWith('sc-domain:')) { const d = prop.slice('sc-domain:'.length); return host === d || host.endsWith(`.${d}`); }
  try { const u = new URL(prop); return u.pathname === '/' && u.hostname.replace(/^www\./, '') === host.replace(/^www\./, ''); } catch { return false; }
}
