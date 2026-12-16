import { vendorUrl } from './vendor-endpoints';
import type { PathChannelRow } from '@convertlyft/db';
import { InvalidPropertyRefError, type GoogleApiRequest, type GoogleTransport } from './google-transport';

/**
 * SEO S3 (CVL-91) — the thin Google Search Console client. OUR code, not a
 * Pipedream component (Pipedream is the token vault / transport only). Every
 * vendor call is expressed as a GoogleApiRequest and handed to the injected
 * transport (proxy primary, direct fallback); nothing here holds a credential.
 *
 * SCOPE DISCIPLINE: webmasters.readonly, nothing wider. Sitemap submit is the
 * one write that needs the full `webmasters` scope; it lives in
 * apps/connect-server/lib/gsc-sitemaps.ts (0316), not here. This read spine
 * never needs it.
 *
 * BANNED TOOL — `google_search_console-submit-url-for-indexing` is never called
 * from anywhere in this codebase. The Indexing API only takes effect for
 * JobPosting and BroadcastEvent structured data; on a normal content page it is
 * a silent no-op that looks like progress and is not. Requesting recrawl is the
 * URL Inspection panel's job (below), rate-limited and prioritised.
 */

export const GSC_SCOPE_READONLY = 'https://www.googleapis.com/auth/webmasters.readonly';

/** URL Inspection is budgeted at 2000 calls/day/site by Google. We spend it on
 *  a rotating panel (changed + high-impression URLs first), NEVER a daily sweep
 *  of every URL — a sweep burns the budget and inspects mostly-unchanged pages. */
export const GSC_URL_INSPECTION_DAILY_BUDGET = 2000;

/** GSC date strings are Pacific-Time day buckets (see the timezone section). */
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

export interface GscSite {
  siteUrl: string;
  permissionLevel: string;
}

// ── Request builders (pure) ─────────────────────────────────────────────────

/**
 * searchanalytics.query on the PAGE dimension.
 *
 * rowLimit is EXPLICIT at 25000 — Google's default is 1000 and it truncates
 * silently, so a busy site would lose pages with no error to notice. The page
 * dimension gives per-URL volume/trend; the QUERY dimension is deliberately NOT
 * requested here because query rows are anonymised and top-N truncated by
 * Google and will not sum to the page's own totals — mixing them would make the
 * numbers not reconcile. dataState:'final' keeps fresh-but-unsettled days out
 * of the scoring path.
 */
export function gscSearchAnalyticsRequest(siteUrl: string, win: GscWindow): GoogleApiRequest {
  // A GSC siteUrl is a domain property (`sc-domain:example.com`) or a URL-prefix
  // property (`https://example.com/`). Anything else is a caller bug — fail with
  // a typed error here, not an opaque Google 400 after the proxy round-trip.
  if (!/^sc-domain:/.test(siteUrl) && !/^https?:\/\//.test(siteUrl)) {
    throw new InvalidPropertyRefError(
      `GSC siteUrl must be sc-domain:<domain> or an http(s) URL: ${siteUrl}`,
    );
  }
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
 * searchanalytics.query on DATE × PAGE for one search type, one page of rows —
 * the capture read (gsc-capture.ts). Unlike the scoring read above it PAGES
 * (`startRow`) rather than stopping at the row limit, and it names the search
 * type rather than taking Google's silent default of `web`.
 */
export function gscPageDayRequest(
  siteUrl: string,
  win: GscWindow,
  searchType: string,
  startRow: number,
  rowLimit = 25000,
): GoogleApiRequest {
  const req = gscSearchAnalyticsRequest(siteUrl, win);
  return {
    ...req,
    data: {
      ...(req.data as object),
      dimensions: ['date', 'page'],
      searchType,
      startRow,
      rowLimit,
    },
  };
}

/** The tenant's verified properties — read-only. */
export function gscListSitesRequest(): GoogleApiRequest {
  return { method: 'GET', url: vendorUrl('gsc', '/sites') };
}

// ── Transport-driven calls ──────────────────────────────────────────────────

export async function gscQueryByPage(
  transport: GoogleTransport,
  siteUrl: string,
  win: GscWindow,
): Promise<GscPageRow[]> {
  const body = await transport.send<{ rows?: Array<{ keys?: string[] } & Partial<GscPageRow>> }>(
    gscSearchAnalyticsRequest(siteUrl, win),
  );
  return (body.rows ?? []).map((r) => ({
    page: r.keys?.[0] ?? '',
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
 * Google's own CANONICAL URL, which can differ from the tenant's link (trailing
 * slash, host canonicalisation, http/https). We key on that canonical URL's
 * pathname — and say so — so the join is honest about which URL Google measured.
 * A malformed URL is dropped rather than guessed at.
 *
 * HOST COLLISION: a domain (sc-domain) property reports its apex and its www
 * host as SEPARATE rows that share a pathname. Overwriting on that collision
 * would drop one host's clicks and impressions — a silent undercount, which the
 * never-invent-a-number law forbids. So on collision we ACCUMULATE: sum clicks
 * and impressions, impression-weight the position average, and recompute ctr
 * from the summed totals. The first-seen canonical URL is kept for provenance.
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
   *  clicks, the pixel counts sessions it was allowed to see, and a hostile CSP
   *  can zero the pixel while GSC keeps reporting (see the health probe). */
  site: {
    sessions: number;
    conversions: number;
    crashes: number;
    engaged_ms_avg: number;
    channels: string[];
  } | null;
}

/** Aggregate the per-(path,channel) CVL rows to per-path, session-weighting the
 *  average engaged time so multi-channel paths stay honest. */
function aggregatePathRows(rows: PathChannelRow[]): PathSearchJoin['site'] {
  let sessions = 0;
  let conversions = 0;
  let crashes = 0;
  let engagedMsSum = 0;
  const channels: string[] = [];
  for (const r of rows) {
    sessions += r.sessions;
    conversions += r.conversions;
    crashes += r.crashes;
    engagedMsSum += r.engaged_ms_avg * r.sessions;
    if (!channels.includes(r.channel)) channels.push(r.channel);
  }
  channels.sort();
  return {
    sessions,
    conversions,
    crashes,
    engaged_ms_avg: sessions > 0 ? Math.round(engagedMsSum / sessions) : 0,
    channels,
  };
}

/**
 * The observable this ticket exists for: a tenant's GSC query×page data joined
 * to CVL's per-path landing table. Full outer join on path — a page Google saw
 * but the pixel did not gets site:null, and vice versa — so neither source can
 * silently drop a row. Sorted by path for a stable shape.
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

// ── URL Inspection rotating panel ───────────────────────────────────────────

export interface UrlInspectionCandidate {
  url: string;
  /** The page's SEO-critical elements changed since we last inspected it. */
  changed: boolean;
  /** Recent GSC impressions — a high-impression URL is worth a fresh crawl check. */
  impressions: number;
}

/**
 * Pick which URLs to spend today's URL Inspection budget on. Changed URLs come
 * first (a deploy needs its recrawl confirmed), then the highest-impression
 * URLs; the budget caps the count. This is a simple priority queue, which is
 * all this slice needs — NEVER a sweep of every URL every day.
 */
export function selectUrlInspectionBatch(
  candidates: UrlInspectionCandidate[],
  budget: number = GSC_URL_INSPECTION_DAILY_BUDGET,
): string[] {
  return [...candidates]
    .sort((a, b) => {
      if (a.changed !== b.changed) return a.changed ? -1 : 1;
      return b.impressions - a.impressions;
    })
    .slice(0, Math.max(0, budget))
    .map((c) => c.url);
}

// [removed when published: a note that named a real site or a private business detail]
//
// GSC buckets days in America/Los_Angeles (Pacific). CVL stores everything in
// [removed when published: a note that named a real site or a private business detail]
// A GSC "day" therefore does NOT line up with a CVL/UTC day — it is offset 7–8
// hours (DST-dependent) — so any place a GSC date meets a CVL date MUST convert
// explicitly. These helpers are that boundary; callers joining GSC dates to CVL
// buckets convert here rather than pretending the calendars agree.

export const GSC_TIMEZONE = 'America/Los_Angeles';
export const CVL_TIMEZONE = 'UTC';
export const TENANT_TIMEZONE_DUBAI = 'Asia/Dubai';

/** The UTC offset (minutes; negative west of UTC) a timezone had at `atUtc`. */
function tzOffsetMinutes(atUtc: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts: Record<string, string> = {};
  for (const p of dtf.formatToParts(atUtc)) parts[p.type] = p.value;
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    parts.hour === '24' ? 0 : Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return (asUtc - atUtc.getTime()) / 60_000;
}

/**
 * The UTC instant range a GSC Pacific-day bucket covers. E.g. 2026-08-10 (PDT,
 * UTC-7) → [2026-08-10T07:00:00Z, 2026-08-11T07:00:00Z). Two-step offset
 * resolution corrects the common case; the once-a-year DST-transition day is a
 * documented ±1h edge this slice does not special-case.
 */
export function gscDayToUtcRange(gscDate: string): { startUtc: string; endUtc: string } {
  const approx = new Date(`${gscDate}T00:00:00Z`);
  const firstOffset = tzOffsetMinutes(approx, GSC_TIMEZONE);
  const startMs = approx.getTime() - firstOffset * 60_000;
  const settledOffset = tzOffsetMinutes(new Date(startMs), GSC_TIMEZONE);
  const start = approx.getTime() - settledOffset * 60_000;
  return {
    startUtc: new Date(start).toISOString(),
    endUtc: new Date(start + 24 * 3_600_000).toISOString(),
  };
}

/* [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail] */
export function gscDayToDubaiDates(gscDate: string): string[] {
  const { startUtc, endUtc } = gscDayToUtcRange(gscDate);
  const dubaiDate = (iso: string): string =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TENANT_TIMEZONE_DUBAI,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(iso));
  const first = dubaiDate(startUtc);
  const lastInclusive = dubaiDate(new Date(Date.parse(endUtc) - 1).toISOString());
  return first === lastInclusive ? [first] : [first, lastInclusive];
}
