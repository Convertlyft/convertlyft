import http from 'node:http';
import { listConnections, type PgDriver } from './connections-store.ts';
import {
  gscQueryFiltered,
  joinGscToPaths,
  reconcileGscPages,
  type GscPageRow,
  type PathChannelRow,
} from './gsc-client.ts';
import { pipedreamProxyTransport, type PipedreamDeps } from './pipedream.ts';
import { brokeredCredentials, isProxyAuthError, markBrokeredNeedsReauth } from './vault.ts';
import { ProxyUpstreamError, type GoogleTransport } from './google-transport.ts';
import { gscReadCache } from './read-cache.ts';
import {
  GSC_COUNTRY_LIMIT,
  GSC_PAGE_LIMIT,
  GSC_QUERY_LIMIT,
  clampToCover,
  filterGroups,
  isFiltered,
  parseFilters,
  periodSource,
  previousPeriod,
  resolvePeriod,
  sumTotals,
  topRows,
  type GscFilters,
  type Period,
  type Totals,
} from './gsc-performance-shape.ts';
import type { ConnectConfig, EnvMap } from './config.ts';
import type { Authz, RequireRole } from './authz.ts';

/**
 * GET /connect/google_search_console/performance — the SEO room's Search
 * Console screen with open-seo's controls (SEO wave 4, unit C): a date range
 * (7, 28 or 90 days, or two dates), a device and a country, four totals each
 * beside the period before, and the pages and search-term tables.
 *
 *   ?range=7|28|90 or ?from=&to=   the window (a preset ends on the copy's last day)
 *   &device=DESKTOP|MOBILE|TABLET  &country=<alpha-3>
 *   &live=1                        the owner asked for dates the copy may lack
 *   &only=queries | only=countries the search terms, or the country list
 *
 * GOOGLE'S QUOTA. The default view (a preset, no filter) is answered from the
 * daily copy and asks Google nothing. Google is asked only for what the copy
 * cannot hold — a device or country split, the search terms, the country list,
 * or dates outside the copy when the owner asked for them — and every answer is
 * kept per (workspace, window, filters) for five minutes (read-cache.ts), so
 * flipping between two views asks once each. Every read is bounded: the table
 * carries at most GSC_PAGE_LIMIT pages and GSC_QUERY_LIMIT terms (the totals
 * are over every row), so an answer stays far under 2 MB.
 *
 * WITH A FILTER ON, our tracker's columns are left off the pages: the tracker
 * counts every device and country, and setting it beside a mobile-only click
 * count would compare two different crowds.
 */

interface PerformanceDeps {
  env: EnvMap;
  config: ConnectConfig;
  store: PgDriver;
  fetchImpl?: typeof fetch;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
}

const PATH = '/connect/google_search_console/performance';
type Covered = { from: string; through: string } | null;

function json(res: http.ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
  return true;
}

/** Google said no: a dead grant flips the row; a quota refusal says so. */
class LiveRefusal extends Error {
  constructor(readonly status: string) {
    super(status);
  }
}

async function storedTotals(store: PgDriver, ws: string, site: string, p: Period): Promise<Totals> {
  const [r] = await store.query<{ clicks: string | number; impressions: string | number; wpos: string | number }>(
    `SELECT COALESCE(SUM(clicks), 0)::bigint AS clicks, COALESCE(SUM(impressions), 0)::bigint AS impressions,
            COALESCE(SUM(position * impressions), 0)::float8 AS wpos
       FROM gsc_page_day
      WHERE workspace_id = $1 AND site_url = $2 AND search_type = 'web' AND day BETWEEN $3::date AND $4::date`,
    [ws, site, p.from, p.to],
  );
  const clicks = Number(r?.clicks ?? 0);
  const impressions = Number(r?.impressions ?? 0);
  return { clicks, impressions, ctr: impressions > 0 ? clicks / impressions : 0, position: impressions > 0 ? Number(r?.wpos ?? 0) / impressions : 0 };
}

async function storedPages(store: PgDriver, ws: string, site: string, p: Period): Promise<{ rows: GscPageRow[]; total: number }> {
  const rows = await store.query<GscPageRow & { total: string | number }>(
    `SELECT page, SUM(clicks)::bigint AS clicks, SUM(impressions)::bigint AS impressions,
            CASE WHEN SUM(impressions) > 0 THEN SUM(clicks)::float8 / SUM(impressions) ELSE 0 END AS ctr,
            CASE WHEN SUM(impressions) > 0 THEN SUM(position * impressions) / SUM(impressions) ELSE 0 END AS position,
            COUNT(*) OVER ()::int AS total
       FROM gsc_page_day
      WHERE workspace_id = $1 AND site_url = $2 AND search_type = 'web' AND day BETWEEN $3::date AND $4::date
      GROUP BY page
      ORDER BY SUM(impressions) DESC, SUM(clicks) DESC
      LIMIT ${GSC_PAGE_LIMIT}`,
    [ws, site, p.from, p.to],
  );
  return {
    rows: rows.map((r) => ({ page: r.page, clicks: Number(r.clicks), impressions: Number(r.impressions), ctr: Number(r.ctr), position: Number(r.position) })),
    total: Number(rows[0]?.total ?? 0),
  };
}

/** Our tracker's rows for just these paths — bounded by the page list. */
function trackerRows(store: PgDriver, ws: string, p: Period, paths: string[]): Promise<PathChannelRow[]> {
  if (paths.length === 0) return Promise.resolve([]);
  return store.query<PathChannelRow>(
    `SELECT path, channel, SUM(sessions)::int AS sessions,
            CASE WHEN SUM(sessions) > 0 THEN (SUM(engaged_ms_total) / SUM(sessions))::int ELSE 0 END AS engaged_ms_avg,
            SUM(conversions)::int AS conversions, SUM(crashes)::int AS crashes
       FROM rollup_daily_paths
      WHERE workspace_id = $1 AND day BETWEEN $2::date AND $3::date AND path = ANY($4::text[])
      GROUP BY path, channel`,
    [ws, p.from, p.to, paths],
  ).then((rows) => rows.map((r) => ({ ...r, sessions: Number(r.sessions), engaged_ms_avg: Number(r.engaged_ms_avg), conversions: Number(r.conversions), crashes: Number(r.crashes) })));
}

export async function handleGscPerformanceRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: PerformanceDeps,
): Promise<boolean> {
  if (url.pathname !== PATH || (req.method ?? 'GET') !== 'GET') return false;
  const ws = deps.workspaceFrom(url, null);
  if (!ws) return json(res, 400, { error: 'bad_workspace' });
  // The customer's own Google data: `member`, in front of everything else.
  const authz: Authz = await deps.requireRole(req, ws, 'member');
  if (!authz.ok) return json(res, authz.status, { error: authz.error });
  const q = url.searchParams;
  const filters = parseFilters(q.get('device'), q.get('country'));
  if (!filters) return json(res, 400, { error: 'bad_filter' });
  const only = q.get('only');
  if (only && only !== 'queries' && only !== 'countries') return json(res, 400, { error: 'bad_only' });
  const liveAsked = q.get('live') === '1';

  const { store, config } = deps;
  const row = (await listConnections(store, ws, config.environment))
    .find((r) => r.provider === 'google_search_console' && r.custody === 'pipedream');
  if (!row || row.status === 'disconnected') return json(res, 409, { status: 'disconnected' });
  if (row.status === 'needs_reauth') return json(res, 409, { status: 'needs_reauth' });
  if (!row.asset_ref) return json(res, 409, { status: 'needs_selection' });
  const site = row.asset_ref;

  const [cov] = await store.query<{ covered_from: string; covered_through: string }>(
    `SELECT covered_from::text AS covered_from, covered_through::text AS covered_through
       FROM gsc_capture_coverage
      WHERE workspace_id = $1 AND site_url = $2 AND search_type = 'web' AND covered_through IS NOT NULL`,
    [ws, site],
  );
  const covered: Covered = cov ? { from: cov.covered_from, through: cov.covered_through } : null;
  const asked = resolvePeriod({ range: q.get('range'), from: q.get('from'), to: q.get('to') }, covered?.through ?? null, new Date().toISOString().slice(0, 10));
  if (!asked) return json(res, 400, { error: 'bad_window' });

  // Same prefix as the /data read, so a property change or a revoke forgets these too.
  const cacheKey = `${config.environment}|${ws}|perf|${site}|${only ?? 'main'}|${asked.from}|${asked.to}|${filters.device ?? ''}|${filters.country ?? ''}|${liveAsked ? 1 : 0}`;
  const kept = gscReadCache.get(cacheKey);
  if (kept) return json(res, 200, kept);

  // The proxy, opened only when a live read is really needed.
  let transport: GoogleTransport | null = null;
  let accountId = '';
  const live = async (): Promise<GoogleTransport> => {
    if (transport) return transport;
    const vault = await brokeredCredentials(store, ws, 'google_search_console', config.environment);
    if (vault.status !== 'credentials') throw new LiveRefusal(vault.status);
    accountId = String(vault.credentials.account_id);
    const pd: PipedreamDeps = { env: deps.env, environment: config.environment, fetchImpl: deps.fetchImpl };
    transport = pipedreamProxyTransport(pd, ws, accountId);
    return transport;
  };
  const win = (p: Period) => ({ startDate: p.from, endDate: p.to });

  try {
    let body: Record<string, unknown>;
    if (only) {
      // The terms and the country list are never in the copy: Google, on a press.
      const groups = filterGroups(only === 'countries' ? { device: filters.device, country: null } : filters);
      const rows = await gscQueryFiltered(await live(), site, win(asked), only === 'queries' ? 'query' : 'country', only === 'queries' ? GSC_QUERY_LIMIT : GSC_COUNTRY_LIMIT, groups);
      const sorted = topRows(rows, only === 'queries' ? GSC_QUERY_LIMIT : GSC_COUNTRY_LIMIT);
      body = {
        status: 'ok', provider: 'google_search_console', source: 'live', site, from: asked.from, to: asked.to, filters,
        ...(only === 'queries'
          ? { queries: sorted.map((r) => ({ query: r.key, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position })) }
          : { countries: sorted.map((r) => ({ country: r.key, clicks: r.clicks, impressions: r.impressions })) }),
      };
    } else {
      body = await mainRead({ store, ws, site, asked, covered, filters, liveAsked, live, win });
      if (body.status !== 'ok') return json(res, 409, body);
    }
    gscReadCache.set(cacheKey, body);
    return json(res, 200, body);
  } catch (error) {
    if (error instanceof LiveRefusal) return json(res, 409, { status: error.status });
    if (!(error instanceof ProxyUpstreamError)) throw error;
    if (isProxyAuthError(error)) {
      await markBrokeredNeedsReauth(store, ws, 'google_search_console', config.environment, accountId);
      return json(res, 409, { status: 'needs_reauth' });
    }
    const token = error.token.toLowerCase();
    if (error.status === 429 || token.includes('resource_exhausted') || token.includes('quota')) {
      return json(res, 409, { status: 'rate_limited' });
    }
    console.error('[connect-gsc-performance] proxy read failed', error.status, error.token || '(unnamed)');
    return json(res, 409, { status: 'unavailable' });
  }
}

interface MainArgs {
  store: PgDriver;
  ws: string;
  site: string;
  asked: Period;
  covered: Covered;
  filters: GscFilters;
  liveAsked: boolean;
  live: () => Promise<GoogleTransport>;
  win: (p: Period) => { startDate: string; endDate: string };
}

async function mainRead(a: MainArgs): Promise<Record<string, unknown>> {
  const filtered = isFiltered(a.filters);
  const groups = filterGroups(a.filters);
  const curSource = periodSource(a.asked, a.covered, filtered, a.liveAsked);
  if (curSource === 'none') return { status: 'not_captured' };
  // A partly held window is cut to what the copy holds and says so.
  const current = curSource === 'clamped' ? clampToCover(a.covered, a.asked)! : a.asked;
  const prev = previousPeriod(current);
  const prevSource = periodSource(prev, a.covered, filtered, a.liveAsked);

  const readLive = async (p: Period) =>
    (await gscQueryFiltered(await a.live(), a.site, a.win(p), 'page', 25000, groups))
      .map((r) => ({ page: r.key, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position }));

  let totals: Totals;
  let pages: GscPageRow[];
  let pagesTotal: number;
  if (curSource === 'live') {
    const rows = await readLive(current);
    totals = sumTotals(rows);
    pages = topRows(rows, GSC_PAGE_LIMIT);
    pagesTotal = rows.length;
  } else {
    const [t, p] = await Promise.all([storedTotals(a.store, a.ws, a.site, current), storedPages(a.store, a.ws, a.site, current)]);
    totals = t;
    pages = p.rows;
    pagesTotal = p.total;
  }

  let prevTotals: Totals | null = null;
  if (prevSource === 'stored') prevTotals = await storedTotals(a.store, a.ws, a.site, prev);
  else if (prevSource === 'live') prevTotals = sumTotals(await readLive(prev));

  const reconciled = reconcileGscPages(pages);
  const paths = [...reconciled.keys()];
  const tracker = filtered ? [] : await trackerRows(a.store, a.ws, current, paths);
  const joined = joinGscToPaths(reconciled, tracker).filter((r) => r.search);

  return {
    status: 'ok',
    provider: 'google_search_console',
    site: a.site,
    filters: a.filters,
    requested: a.asked,
    covered: a.covered,
    data_state: 'final',
    current: { ...current, source: curSource === 'clamped' ? 'stored' : curSource, partial: curSource === 'clamped', totals },
    previous: { ...prev, source: prevSource === 'stored' || prevSource === 'live' ? prevSource : 'not_held', totals: prevTotals },
    pages: joined,
    // Google's own page rows: listed (at most GSC_PAGE_LIMIT) of all it
    // reported. Rows can then merge by path (apex and www), so count these.
    pagesListed: pages.length,
    pagesTotal,
    trackerJoined: !filtered,
  };
}
