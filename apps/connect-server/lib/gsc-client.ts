import { vendorUrl } from './vendor-endpoints.ts';
import {
  InvalidPropertyRefError,
  type GoogleApiRequest,
  type GoogleTransport,
} from './google-transport.ts';

/**
 * The thin Google Search Console client — ported from the old app's
 * `lib/gsc-client.ts`, trimmed to what this service serves: the sites list
 * (asset enumeration), searchAnalytics by PAGE (the joined data read), and
 * searchAnalytics by QUERY (display-only). OUR code, not a Pipedream
 * component (Pipedream is the token vault / transport only). Every vendor
 * call is expressed as a GoogleApiRequest and handed to the injected
 * transport; nothing here holds a credential.
 *
 * SCOPE DISCIPLINE: webmasters.readonly, nothing wider. The one write (sitemap
 * submit, full `webmasters`) is gsc-sitemaps.ts, checked against the granted scopes.
 *
 * The URL Inspection panel and the timezone-boundary helpers of the old
 * module are deliberately NOT carried: no route here spends inspection
 * budget, and the one join this service does is on PATH, not on dates.
 */

/** GSC date strings are Pacific-Time day buckets. */
export interface GscWindow {
  startDate: string;
  endDate: string;
}

export interface GscPageRow {
  /** Google's canonical URL for the page (may differ from the tenant's link). */
  page: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface GscQueryRow {
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface GscSite {
  siteUrl: string;
  permissionLevel: string;
}

// ── Request builders (pure) ─────────────────────────────────────────────────

function assertSiteUrl(siteUrl: string): void {
  // A GSC siteUrl is a domain property (`sc-domain:example.com`) or a
  // URL-prefix property (`https://example.com/`). Anything else is a caller
  // bug — fail with a typed error here, not an opaque Google 400 after the
  // proxy round-trip.
  if (!/^sc-domain:/.test(siteUrl) && !/^https?:\/\//.test(siteUrl)) {
    throw new InvalidPropertyRefError(
      `GSC siteUrl must be sc-domain:<domain> or an http(s) URL: ${siteUrl}`,
    );
  }
}

/**
 * searchanalytics.query on the PAGE dimension.
 *
 * rowLimit is EXPLICIT at 25000 — Google's default is 1000 and it truncates
 * silently, so a busy site would lose pages with no error to notice.
 * dataState:'final' keeps fresh-but-unsettled days out of the answer: GSC
 * finalizes its numbers about two days late, and the display says so rather
 * than showing a partial day as a drop.
 */
export function gscSearchAnalyticsRequest(siteUrl: string, win: GscWindow): GoogleApiRequest {
  assertSiteUrl(siteUrl);
  return {
    method: 'POST',
    url: vendorUrl('gsc', `/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`),
    data: {
      startDate: win.startDate,
      endDate: win.endDate,
      dimensions: ['page'],
      rowLimit: 25000,
      dataState: 'final',
    },
  };
}

/**
 * searchanalytics.query on the QUERY dimension — DISPLAY-ONLY. Query rows are
 * anonymised and top-N truncated by Google and will not sum to the page
 * totals, so they are never joined to anything; the card shows them as what
 * they are, "top queries", capped at 50.
 */
export function gscSearchAnalyticsByQueryRequest(siteUrl: string, win: GscWindow): GoogleApiRequest {
  assertSiteUrl(siteUrl);
  return {
    method: 'POST',
    url: vendorUrl('gsc', `/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`),
    data: {
      startDate: win.startDate,
      endDate: win.endDate,
      dimensions: ['query'],
      rowLimit: 50,
      dataState: 'final',
    },
  };
}

/**
 * searchanalytics.query on the DATE dimension — the trend read.
 *
 * Google returns one row per day it has finalized data for. This is the only
 * time axis on the SEO surface: everything else there is a snapshot, and
 * "is search getting better or worse" cannot be answered from a snapshot.
 *
 * `dataState:'final'` matters more here than anywhere else — a partial
 * most-recent day renders as a cliff rather than as missing data.
 */
export function gscSearchAnalyticsByDateRequest(siteUrl: string, win: GscWindow): GoogleApiRequest {
  assertSiteUrl(siteUrl);
  return {
    method: 'POST',
    url: vendorUrl('gsc', `/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`),
    data: {
      startDate: win.startDate,
      endDate: win.endDate,
      dimensions: ['date'],
      rowLimit: 1000,
      dataState: 'final',
    },
  };
}

export interface GscDayRow {
  date: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

/** The daily series, oldest first — the chart depends on the order, so it is
 *  enforced here rather than assumed of the vendor. */
export async function gscQueryByDate(
  transport: GoogleTransport,
  siteUrl: string,
  win: GscWindow,
): Promise<GscDayRow[]> {
  const body = await transport.send<{ rows?: GscRowShape[] }>(
    gscSearchAnalyticsByDateRequest(siteUrl, win),
  );
  return (body.rows ?? [])
    .map((r) => ({
      date: r.keys?.[0] ?? '',
      clicks: r.clicks ?? 0,
      impressions: r.impressions ?? 0,
      ctr: r.ctr ?? 0,
      position: r.position ?? 0,
    }))
    .filter((r) => r.date)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** One row of a one-dimension read: the dimension's value and Google's figures. */
export interface GscKeyedRow {
  key: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export type GscFilterGroups = Array<{ filters: Array<{ dimension: string; operator: string; expression: string }> }>;

/**
 * searchanalytics.query on ONE dimension (page, query or country), with the
 * Search Console depth filters (device, country) when any are on. Used only
 * for what the daily copy cannot answer (SEO wave 4, gsc-performance.ts).
 */
export function gscFilteredRequest(
  siteUrl: string,
  win: GscWindow,
  dimension: 'page' | 'query' | 'country',
  rowLimit: number,
  groups?: GscFilterGroups,
): GoogleApiRequest {
  assertSiteUrl(siteUrl);
  return {
    method: 'POST',
    url: vendorUrl('gsc', `/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`),
    data: {
      startDate: win.startDate,
      endDate: win.endDate,
      dimensions: [dimension],
      ...(groups ? { dimensionFilterGroups: groups } : {}),
      rowLimit,
      dataState: 'final',
    },
  };
}

export async function gscQueryFiltered(
  transport: GoogleTransport,
  siteUrl: string,
  win: GscWindow,
  dimension: 'page' | 'query' | 'country',
  rowLimit: number,
  groups?: GscFilterGroups,
): Promise<GscKeyedRow[]> {
  const body = await transport.send<{ rows?: GscRowShape[] }>(
    gscFilteredRequest(siteUrl, win, dimension, rowLimit, groups),
  );
  return (body.rows ?? [])
    .map((r) => ({
      key: r.keys?.[0] ?? '',
      clicks: r.clicks ?? 0,
      impressions: r.impressions ?? 0,
      ctr: r.ctr ?? 0,
      position: r.position ?? 0,
    }))
    .filter((r) => r.key);
}

/** The tenant's verified properties — read-only. */
export function gscListSitesRequest(): GoogleApiRequest {
  return { method: 'GET', url: vendorUrl('gsc', '/sites') };
}

// ── Transport-driven calls ──────────────────────────────────────────────────

interface GscRowShape {
  keys?: string[];
  clicks?: number;
  impressions?: number;
  ctr?: number;
  position?: number;
}

export async function gscQueryByPage(
  transport: GoogleTransport,
  siteUrl: string,
  win: GscWindow,
): Promise<GscPageRow[]> {
  const body = await transport.send<{ rows?: GscRowShape[] }>(gscSearchAnalyticsRequest(siteUrl, win));
  return (body.rows ?? []).map((r) => ({
    page: r.keys?.[0] ?? '',
    clicks: r.clicks ?? 0,
    impressions: r.impressions ?? 0,
    ctr: r.ctr ?? 0,
    position: r.position ?? 0,
  }));
}

export async function gscQueryByQuery(
  transport: GoogleTransport,
  siteUrl: string,
  win: GscWindow,
): Promise<GscQueryRow[]> {
  const body = await transport.send<{ rows?: GscRowShape[] }>(
    gscSearchAnalyticsByQueryRequest(siteUrl, win),
  );
  return (body.rows ?? []).map((r) => ({
    query: r.keys?.[0] ?? '',
    clicks: r.clicks ?? 0,
    impressions: r.impressions ?? 0,
    ctr: r.ctr ?? 0,
    position: r.position ?? 0,
  }));
}

export async function gscListSites(transport: GoogleTransport): Promise<GscSite[]> {
  const body = await transport.send<{ siteEntry?: Array<Partial<GscSite>> }>(gscListSitesRequest());
  return (body.siteEntry ?? []).map((s) => ({
    siteUrl: s.siteUrl ?? '',
    permissionLevel: s.permissionLevel ?? '',
  }));
}

// ── Canonical reconcile + the join to the CVL path table ────────────────────

export interface GscPathRow extends GscPageRow {
  /** The Google canonical URL this row reconciled from, kept for provenance. */
  canonicalUrl: string;
}

/**
 * Reconcile GSC page rows onto the CVL path key. GSC reports the page as
 * Google's own CANONICAL URL, which can differ from the tenant's link
 * (trailing slash, host canonicalisation, http/https). We key on that
 * canonical URL's pathname — and say so — so the join is honest about which
 * URL Google measured. A malformed URL is dropped rather than guessed at.
 *
 * HOST COLLISION: a domain (sc-domain) property reports its apex and its www
 * host as SEPARATE rows that share a pathname. Overwriting on that collision
 * would silently undercount, so on collision we ACCUMULATE: sum clicks and
 * impressions, impression-weight the position average, and recompute ctr from
 * the summed totals. The first-seen canonical URL is kept for provenance.
 */
export function reconcileGscPages(rows: GscPageRow[]): Map<string, GscPathRow> {
  const byPath = new Map<string, GscPathRow>();
  for (const row of rows) {
    let path: string;
    try {
      path = new URL(row.page).pathname;
    } catch {
      continue; // not a resolvable URL — nothing to reconcile
    }
    const prior = byPath.get(path);
    if (!prior) {
      byPath.set(path, { ...row, canonicalUrl: row.page });
      continue;
    }
    const clicks = prior.clicks + row.clicks;
    const impressions = prior.impressions + row.impressions;
    const position =
      impressions > 0
        ? (prior.position * prior.impressions + row.position * row.impressions) / impressions
        : 0;
    byPath.set(path, {
      page: prior.page,
      clicks,
      impressions,
      ctr: impressions > 0 ? clicks / impressions : 0,
      position,
      canonicalUrl: prior.canonicalUrl,
    });
  }
  return byPath;
}

/** One row of the rollup_daily_paths materialized view, aggregated over the
 *  window — the CVL pixel's per-(path, channel) sight of the same pages. */
export interface PathChannelRow {
  path: string;
  channel: string;
  sessions: number;
  engaged_ms_avg: number;
  conversions: number;
  crashes: number;
}

export interface PathSearchJoin {
  path: string;
  /** GSC search metrics for the page, or null when Google reported nothing. */
  search: {
    clicks: number;
    impressions: number;
    ctr: number;
    position: number;
    canonicalUrl: string;
  } | null;
  /** CVL pixel metrics for the path (channels aggregated), or null when the
   *  pixel saw nothing — the two are kept apart on purpose: GSC counts search
   *  clicks, the pixel counts sessions it was allowed to see. */
  site: {
    sessions: number;
    conversions: number;
    crashes: number;
    engaged_ms_avg: number;
    channels: string[];
    /** The `organic_search` rows only — what may sit beside Google's clicks.
     *  Any search engine: the rollup keeps the channel, not the engine. */
    search_sessions: number;
    search_conversions: number;
  } | null;
}

/** Aggregate the per-(path,channel) CVL rows to per-path, session-weighting
 *  the average engaged time so multi-channel paths stay honest. */
function aggregatePathRows(rows: PathChannelRow[]): PathSearchJoin['site'] {
  let sessions = 0;
  let conversions = 0;
  let crashes = 0;
  let engagedMsSum = 0;
  let searchSessions = 0;
  let searchConversions = 0;
  const channels: string[] = [];
  for (const r of rows) {
    sessions += r.sessions;
    conversions += r.conversions;
    crashes += r.crashes;
    engagedMsSum += r.engaged_ms_avg * r.sessions;
    if (r.channel === 'organic_search') {
      searchSessions += r.sessions;
      searchConversions += r.conversions;
    }
    if (!channels.includes(r.channel)) channels.push(r.channel);
  }
  channels.sort();
  return {
    sessions,
    conversions,
    crashes,
    engaged_ms_avg: sessions > 0 ? Math.round(engagedMsSum / sessions) : 0,
    channels,
    search_sessions: searchSessions,
    search_conversions: searchConversions,
  };
}

/**
 * A tenant's GSC page data joined to CVL's per-path landing table. Full outer
 * join on path — a page Google saw but the pixel did not gets site:null, and
 * vice versa — so neither source can silently drop a row. Sorted by path for
 * a stable shape.
 */
export function joinGscToPaths(
  gscByPath: Map<string, GscPathRow>,
  pathRows: PathChannelRow[],
): PathSearchJoin[] {
  const cvlByPath = new Map<string, PathChannelRow[]>();
  for (const r of pathRows) {
    const list = cvlByPath.get(r.path) ?? [];
    list.push(r);
    cvlByPath.set(r.path, list);
  }
  const paths = new Set<string>([...gscByPath.keys(), ...cvlByPath.keys()]);
  const out: PathSearchJoin[] = [];
  for (const path of [...paths].sort()) {
    const g = gscByPath.get(path);
    const c = cvlByPath.get(path);
    out.push({
      path,
      search: g
        ? { clicks: g.clicks, impressions: g.impressions, ctr: g.ctr, position: g.position, canonicalUrl: g.canonicalUrl }
        : null,
      site: c ? aggregatePathRows(c) : null,
    });
  }
  return out;
}
