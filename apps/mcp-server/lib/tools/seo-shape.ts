/**
 * THE SEO READINGS AS THE DOOR SERVES THEM (backlog 7, 17, 61, 64, 65, 66, 108).
 *
 * The SEO room's reads and the stored blobs answer the dashboard; these helpers
 * shape them for the machine door without changing what the room reads:
 *
 *   - every list a page at a time: `limit`, `cursor`, `truncated`, `next_cursor`;
 *   - rows without keys that are always null, without a per-row `refreshedAt`
 *     that repeats the top-level one, without a competitor `reason` that only
 *     restates the row's own counts, and with `page_url` (not `pageUrl`);
 *   - Search Console figures null — not 0 — until the first pull lands;
 *   - the provider's estimates named as `modelled`, with whose model they are.
 *
 * Nothing here adds a figure; it removes, renames and pages.
 */
import { decodeCursor, encodeCursor, readLimit, slice } from './paging';

type Obj = Record<string, unknown>;
type Rows = Obj[];

/** Room lists come 50 at a time from the room (`seo-room-reads.mjs` PAGE). */
export const ROOM_PAGE = 50;
/** Rows of a blob list (competitors, keyword grid) per call unless `limit` says otherwise. */
export const BLOB_ROWS = 25;
export const BLOB_ROWS_MAX = 100;
/** The research grid's page: 50 rows at most, 25 with twelve months of volume each (`trend`). */
export const GRID_ROWS_MAX = 50;
export const TREND_ROWS_MAX = 25;

const trendAsked = (args: Obj) => args.trend === true || args.trend === 'true';
/** Competitor sightings kept per answer: the newest, with the count of all. */
export const SIGHTINGS_MAX = 30;
/** Discovery keywords kept per source. */
export const DISCOVERY_MAX = 25;

/** `location_code` is the research tools' name for the room's `market`; either is accepted (backlog 108). */
export function withMarket(args: Obj): Obj {
  if (args.market == null && args.location_code != null) return { ...args, market: args.location_code };
  return args;
}

/** A page of room rows cut to `limit`, with a cursor that continues where the cut stopped. */
export function roomPage(room: Obj, args: Obj): Obj {
  const rows = Array.isArray(room.rows) ? (room.rows as Rows) : [];
  const offset = decodeCursor(args.cursor);
  const max = trendAsked(args) ? TREND_ROWS_MAX : ROOM_PAGE;
  const limit = readLimit(args.limit, max, max);
  const cut = rows.length > limit;
  const page = rows.slice(0, limit);
  const nextCursor = cut ? encodeCursor(offset + limit) : (typeof room.next === 'string' ? room.next : null);
  return { rows: page, truncated: nextCursor !== null, next_cursor: nextCursor, next: nextCursor };
}

const ALWAYS_DROP_WHEN_NULL = ['gscAvgPosition', 'gscDate', 'gapQuery', 'volumeFrom', 'volumeOn'];

/** One keyword row as the door serves it (backlog 17, 61, 108). */
export function tidyKeywordRow(row: Obj, opts: { refreshedAt: unknown; gscPulled: boolean }): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(row)) {
    if (ALWAYS_DROP_WHEN_NULL.includes(k) && v == null) continue;
    if (k === 'refreshedAt' && (v == null || String(v) === String(opts.refreshedAt))) continue;
    if (k === 'pageUrl') { out.page_url = v; continue; }
    if ((k === 'gscImpressions' || k === 'gscClicks') && !opts.gscPulled) { out[k] = null; continue; }
    out[k] = v;
  }
  return out;
}

/** A competitor row without the `reason` sentence that restates its own counts (backlog 17). */
export function tidyCompetitorRow(row: Obj): Obj {
  const { reason: _reason, ...rest } = row;
  return rest;
}

/** An opportunity row with `page_url` (backlog 108). */
export function tidyOpportunityRow(row: Obj): Obj {
  const { pageUrl, ...rest } = row;
  return { ...rest, page_url: pageUrl ?? null };
}

/** The provider's estimates in an SEO reading, named as modelled (backlog 65). */
export const estimates = (fields: string[]) => ({
  evidence: 'modelled' as const,
  fields,
  owner: 'the search-data provider',
  note: 'These figures are the search-data provider’s estimates, not counts: say "estimated".',
});

/** CVL-463 (review of #1898): a row's `intent` is the provider's estimate only where intentSource is 'provider'. */
export const keywordEstimates = (fields: string[]) => ({
  ...estimates([...fields, 'providerIntent']),
  note: `${estimates([]).note} intent is the provider’s estimate only where intentSource is "provider"; where it is "results_page" it was read off this site’s stored results page (indexed, not an estimate), and providerIntent keeps the provider’s label.`,
});

/** Review r2 of #1898: an opportunity row has no intentSource; gap and expansion rows take the keyword's results-page label first. */
export const opportunityEstimates = (fields: string[]) => ({
  ...estimates(fields),
  note: `${estimates([]).note} On a gap or expansion row, intent is the keyword’s results-page label where cvl_seo_keyword shows intentSource "results_page" (indexed, not an estimate); otherwise it is the provider’s estimate.`,
});

/** The stored keyword blob, with its big lists paged (backlog 7, 64). */
export function keywordsBlob(read: Obj, args: Obj): Obj {
  const out: Obj = { ...read };
  const latest = read.latest && typeof read.latest === 'object' ? (read.latest as Obj) : null;
  if (latest) {
    const results = Array.isArray(latest.results) ? (latest.results as unknown[]) : [];
    // The grid has its own cursor: `cursor` pages the room rows beside it.
    const trend = trendAsked(args);
    const page = slice(results, { limit: args.limit, cursor: args.grid_cursor }, BLOB_ROWS, trend ? TREND_ROWS_MAX : GRID_ROWS_MAX);
    // Backlog 115: a stored grid row keeps the provider's whole item (`raw`) for
    // later columns; the door sends the columns, and the twelve months only on `trend`.
    const rows = page.rows.map((r) => {
      if (!r || typeof r !== 'object') return r;
      const { raw: _raw, foreignIntent: _fi, monthlySearches, ...rest } = r as Obj;
      return trend ? { ...rest, monthlySearches: monthlySearches ?? null } : rest;
    });
    out.latest = { ...latest, results: rows, results_count: page.total, results_truncated: page.truncated, grid_next_cursor: page.next_cursor };
  }
  if (Array.isArray(read.discovery)) {
    out.discovery = (read.discovery as Rows).map((d) => {
      const kws = Array.isArray(d.keywords) ? (d.keywords as unknown[]) : [];
      return kws.length > DISCOVERY_MAX ? { ...d, keywords: kws.slice(0, DISCOVERY_MAX), keywords_count: kws.length } : d;
    });
  }
  return out;
}

/** The stored competitor blob, its list cut to `limit`; sightings cut to the newest (backlog 7). */
export function competitorsBlob(read: Obj, args: Obj): Obj {
  const out: Obj = { ...read };
  if (Array.isArray(read.competitors)) {
    const page = slice(read.competitors as unknown[], { limit: args.limit }, BLOB_ROWS, BLOB_ROWS_MAX);
    Object.assign(out, { competitors: page.rows, competitors_count: page.total, competitors_truncated: page.truncated });
  }
  if (Array.isArray(read.sightings) && read.sightings.length > SIGHTINGS_MAX) {
    out.sightings_count = read.sightings.length;
    out.sightings = read.sightings.slice(0, SIGHTINGS_MAX);
  }
  // Backlog 62: empty is a state with a cause, not "no competitors".
  if (Array.isArray(read.competitors) && read.competitors.length === 0) {
    out.competitors_note = 'No rival is tiered yet: this list fills from keyword research suggestions and the rivals you pin. rows holds the competitors scored from search results.';
  }
  if (Array.isArray(read.sightings) && read.sightings.length === 0) {
    out.sightings_note = 'No sightings in the last 30 days: they come from rank checks of tracked searches.';
  }
  return out;
}

/**
 * CVL-399 #10c: a rank history's points ({ d, pos, status, depth }, in date order) with `unconfirmed: true` on a
 * position seen on one check only: the check before it read that deep and missed it, and the check after it (when
 * there is one) missed it too — position 3 one day, not seen the next. A weekly position carried over a daily miss
 * (from: 'weekly') is the deep check's own reading, never marked. The rows' `unconfirmed` (seo-rank-carry.mjs) is
 * the same rule on the latest reading.
 */
export function markOneDayJumps(points: unknown[]): unknown[] {
  const missed = (p: unknown, at: unknown) => {
    const x = p as Obj | undefined;
    return !!x && x.status === 'not_seen' && Number(at) <= Number(x.depth);
  };
  return points.map((raw, i) => {
    const p = raw as Obj | null;
    return p && p.status === 'ranked' && p.pos != null && p.from !== 'weekly'
      && missed(points[i - 1], p.pos) && (i === points.length - 1 || missed(points[i + 1], p.pos)) ? { ...p, unconfirmed: true } : raw;
  });
}

/** CVL-790: the stored failure's fixed sentence (readBrief's suggestionsFailure; never the error) and whether a retry is coming. */
function failedReason(b: StageArgs): string {
  const f = (b.suggestionsFailure ?? null) as { kind?: string; reason?: string; retriesLeft?: number } | null;
  const said = f?.reason ?? 'Not written: the writing step failed.';
  if (f?.kind === 'off_target') return said;
  return Number(f?.retriesLeft ?? 0) > 0 ? `${said} It tries again by itself within a few minutes.` : `${said} Its automatic retries are used: press Try again on the brief to write it again.`;
}

// CVL-446 #9: moved here from seo-draft.ts so cvl_seo_make_brief (seo-room.ts) can say it too.
type StageArgs = Record<string, unknown>;
/** The brief's state in one word an agent can branch on, the stage in words, and when to look again. */
export function stageOf(b: StageArgs | null): { status: string; stage: string; poll_after_s: number | null; est_ready_s: number | null; reason: string | null } {
  const s = String(b?.status ?? 'none');
  const sug = String(b?.suggestionsStatus ?? '');
  if (!b || s === 'none') return { status: 'none', stage: 'No brief for this search yet.', poll_after_s: null, est_ready_s: null, reason: null };
  if (s === 'queued') return { status: 'queued', stage: 'Waiting to read the top results.', poll_after_s: 60, est_ready_s: 720, reason: null };
  if (s === 'crawling') return { status: 'crawling', stage: 'Reading the top pages.', poll_after_s: 60, est_ready_s: 600, reason: null };
  if (s === 'failed') return { status: 'failed', stage: 'The brief did not finish.', poll_after_s: null, est_ready_s: null, reason: (b.reason as string) ?? null };
  if (sug === 'pending') return { status: 'writing', stage: 'Writing the page.', poll_after_s: 30, est_ready_s: 120, reason: null };
  if (sug === 'failed' || sug === 'credits-out') return { status: 'failed', stage: 'The page could not be written.', poll_after_s: null, est_ready_s: null, reason: sug === 'credits-out' ? 'This site reached its limit; it writes again when the limit resets.' : failedReason(b) };
  return { status: s === 'not-enough-evidence' ? 'not_enough_evidence' : 'ready', stage: 'Ready.', poll_after_s: null, est_ready_s: null, reason: s === 'not-enough-evidence' ? ((b.reason as string) ?? 'Too few top pages could be read.') : null };
}

