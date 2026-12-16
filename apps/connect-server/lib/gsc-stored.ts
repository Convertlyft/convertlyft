import http from 'node:http';
import { listConnections, type PgDriver } from './connections-store.ts';
import { joinGscToPaths, reconcileGscPages, type GscDayRow, type GscPageRow, type PathChannelRow } from './gsc-client.ts';
import type { ConnectConfig } from './config.ts';
import type { Authz, RequireRole } from './authz.ts';

/**
 * GET /connect/google_search_console/stored — THE SEO ROOM'S SEARCH CONSOLE
 * TAB, READ FROM THE CAPTURE (SEO-1 story 20).
 *
 * The tab used to ask Google, through the proxy, on every view: three
 * searchAnalytics reads per open, against the customer's grant, for numbers the
 * daily capture (`gsc_page_day`, migration 0175) already holds. This reads the
 * capture instead. No vault, no proxy, no call to Google: the same pages and
 * daily series, from the same rows the crawl's seeds and click weights come
 * from, so the tab and the crawl cannot disagree about which pages Google
 * showed.
 *
 * WHAT THE CAPTURE DOES NOT HOLD: search terms. `gsc_page_day` is page × day,
 * and query rows are anonymised and truncated by Google so they never sum to a
 * page's totals — they were never captured. `queries` is therefore `null`
 * (not `[]`, which would read as "no searches"), and the tab asks for them
 * live only when the owner presses for them (`/data?only=queries`).
 *
 * THE WINDOW IS CLAMPED TO COVERAGE. A missing row is a zero only inside
 * [covered_from, covered_through] (gsc_capture_coverage); outside it nothing
 * was asked, so the answer says which days it covers rather than reporting
 * an uncaptured week as a quiet one.
 *
 * `daily` is summed from the page rows, so it is Google's page-level
 * aggregation: the same basis as the page table and the totals, which is what
 * the capture was cross-checked against (Google's own by-page totals).
 */

interface StoredDeps {
  store: PgDriver;
  config: ConnectConfig;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function validWindow(from: string, to: string): boolean {
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) return false;
  const f = Date.parse(`${from}T00:00:00Z`);
  const t = Date.parse(`${to}T00:00:00Z`);
  return !Number.isNaN(f) && !Number.isNaN(t) && f <= t && t - f <= 366 * 24 * 3_600_000;
}

/** Impression-weighted average position; 0 when nothing was shown, as the
 *  live read has always answered. */
const weightedPosition = (rows: { position: number; impressions: number }[], impressions: number): number =>
  impressions > 0 ? rows.reduce((a, r) => a + r.position * r.impressions, 0) / impressions : 0;

export async function handleGscStoredRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: StoredDeps,
): Promise<boolean> {
  if (url.pathname !== '/connect/google_search_console/stored' || (req.method ?? 'GET') !== 'GET') return false;
  const ws = deps.workspaceFrom(url, null);
  if (!ws) return json(res, 400, { error: 'bad_workspace' }), true;
  // The customer's own Google data, as the live read is: `member`.
  const authz: Authz = await deps.requireRole(req, ws, 'member');
  if (!authz.ok) return json(res, authz.status, { error: authz.error }), true;
  const from = url.searchParams.get('from') ?? '';
  const to = url.searchParams.get('to') ?? '';
  if (!validWindow(from, to)) return json(res, 400, { error: 'bad_window' }), true;

  const { store, config } = deps;
  const row = (await listConnections(store, ws, config.environment))
    .find((r) => r.provider === 'google_search_console' && r.custody === 'pipedream');
  if (!row || row.status === 'disconnected') return json(res, 409, { status: 'disconnected' }), true;
  if (row.status === 'needs_reauth') return json(res, 409, { status: 'needs_reauth' }), true;
  if (!row.asset_ref) return json(res, 409, { status: 'needs_selection' }), true;
  const site = row.asset_ref;

  const [coverage] = await store.query<{ covered_from: string; covered_through: string }>(
    `SELECT covered_from::text AS covered_from, covered_through::text AS covered_through
       FROM gsc_capture_coverage
      WHERE workspace_id = $1 AND site_url = $2 AND search_type = 'web' AND covered_through IS NOT NULL`,
    [ws, site],
  );
  const lo = coverage ? (from > coverage.covered_from ? from : coverage.covered_from) : null;
  const hi = coverage ? (to < coverage.covered_through ? to : coverage.covered_through) : null;
  if (!coverage || !lo || !hi || lo > hi) return json(res, 409, { status: 'not_captured' }), true;

  const [pageRows, dayRows, pathRows] = await Promise.all([
    store.query<GscPageRow>(
      `SELECT page, SUM(clicks)::int AS clicks, SUM(impressions)::int AS impressions,
              CASE WHEN SUM(impressions) > 0 THEN SUM(clicks)::float8 / SUM(impressions) ELSE 0 END AS ctr,
              CASE WHEN SUM(impressions) > 0 THEN SUM(position * impressions) / SUM(impressions) ELSE 0 END AS position
         FROM gsc_page_day
        WHERE workspace_id = $1 AND site_url = $2 AND search_type = 'web' AND day BETWEEN $3::date AND $4::date
        GROUP BY page`,
      [ws, site, lo, hi],
    ),
    store.query<GscDayRow>(
      `SELECT day::text AS date, SUM(clicks)::int AS clicks, SUM(impressions)::int AS impressions,
              CASE WHEN SUM(impressions) > 0 THEN SUM(clicks)::float8 / SUM(impressions) ELSE 0 END AS ctr,
              CASE WHEN SUM(impressions) > 0 THEN SUM(position * impressions) / SUM(impressions) ELSE 0 END AS position
         FROM gsc_page_day
        WHERE workspace_id = $1 AND site_url = $2 AND search_type = 'web' AND day BETWEEN $3::date AND $4::date
        GROUP BY day ORDER BY day`,
      [ws, site, lo, hi],
    ),
    store.query<PathChannelRow>(
      `SELECT path, channel,
              SUM(sessions)::int AS sessions,
              CASE WHEN SUM(sessions) > 0
                   THEN (SUM(engaged_ms_total) / SUM(sessions))::int ELSE 0 END AS engaged_ms_avg,
              SUM(conversions)::int AS conversions,
              SUM(crashes)::int AS crashes
         FROM rollup_daily_paths
        WHERE workspace_id = $1 AND day BETWEEN $2::date AND $3::date
        GROUP BY path, channel`,
      [ws, lo, hi],
    ),
  ]);
  // Postgres sums arrive as numeric text on some drivers; the live read's
  // shapes carry numbers, so these do too.
  const pages: GscPageRow[] = pageRows.map((r) => ({
    page: r.page, clicks: Number(r.clicks), impressions: Number(r.impressions), ctr: Number(r.ctr), position: Number(r.position),
  }));
  const daily: GscDayRow[] = dayRows.map((r) => ({
    date: r.date, clicks: Number(r.clicks), impressions: Number(r.impressions), ctr: Number(r.ctr), position: Number(r.position),
  }));
  const clicks = pages.reduce((a, r) => a + r.clicks, 0);
  const impressions = pages.reduce((a, r) => a + r.impressions, 0);
  return json(res, 200, {
    status: 'ok',
    provider: 'google_search_console',
    source: 'stored',
    site,
    from: lo,
    to: hi,
    requested: { from, to },
    covered: { from: coverage.covered_from, through: coverage.covered_through },
    data_state: 'final',
    totals: { clicks, impressions, ctr: impressions > 0 ? clicks / impressions : 0, position: weightedPosition(pages, impressions) },
    queries: null,
    daily,
    pages: joinGscToPaths(reconcileGscPages(pages), pathRows),
  }), true;
}
