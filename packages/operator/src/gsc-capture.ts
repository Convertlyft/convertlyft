/**
 * Search Console, persisted — metrics-layer S1, the GSC part.
 *
 * Every connected Search Console property, every search type, page × day, into
 * `gsc_page_day` (migration 0175). The first run for a property backfills the
 * sixteen months Google keeps; every run after asks again from a week before
 * the last day it holds, so a day Google revises late is rewritten, never
 * duplicated (the table's key makes the write an upsert).
 *
 * WINDOW ENDS FOUR DAYS AGO. The read asks for `dataState: 'final'`, and a day
 * Google has not finalised comes back empty — which, recorded as covered, would
 * read as "zero clicks" forever. Four days back is past Google's settling lag;
 * the week of overlap on the next run re-asks anything that settled late.
 * CVL-969: the days after it, up to yesterday, are read apart with dataState 'all' into the *_fresh tables (0597),
 * provisional and never coverage (captureFresh).
 *
 * COVERAGE, NOT JUST ROWS. Google omits a page with no impressions, so a
 * missing row is zero only for a day we asked about. `gsc_capture_coverage`
 * says which days those are, and carries the error when a search type is
 * refused — a refusal advances nothing.
 */
import { createHash } from 'node:crypto';
import type { PgDriver } from '../../db/src/driver';
import { GSC_REFUSED_ERROR } from '../../db/src/gsc-refused.mjs';
import type { GoogleTransport } from './google-transport';
import { gscPageDayRequest } from './gsc-client';

export const GSC_SEARCH_TYPES = ['web', 'image', 'video', 'news', 'discover', 'googleNews'] as const;

/** Google keeps sixteen months of Search Console history. */
const HISTORY_MONTHS = 16;
/** Days behind today (GSC clock) the window ends — past the finalisation lag. */
const SETTLE_DAYS = 4;
/** CVL-534: a query history this far behind the settled end is a backfill still to finish (a run the window closed on
 *  mid-property), not a day or two of lag: it waits for the window like a first backfill, and --new-only takes it. */
export const BACKFILL_LAG_DAYS = 31;
/** How far behind what it already holds each run re-asks. */
const OVERLAP_DAYS = 6;

/** CVL-533: thrown by a heartbeat to end the whole run (its lease is gone); never counted as a property's failure. */
export class StopRun extends Error {}
/** CVL-534: the backfill window closed mid-property: the run stops cleanly where it is (coverage is kept per window, so
 *  the next run resumes), and counts what it left. */
export class WindowClosed extends StopRun {}

export interface CaptureGscOptions {
  environment: 'production' | 'development';
  /** Today on the Search Console clock (America/Los_Angeles), YYYY-MM-DD. */
  today: string;
  /** The code writing the rows; stamped on every one. */
  sha: string;
  types?: readonly string[];
  /** Rows per request. Google's maximum, 25000, unless a test says otherwise. */
  pageSize?: number;
  /** Days per request window. */
  chunkDays?: number;
  /** Also capture date × query × page into seo_gsc_query_day (CVL-388 S24; the seo_gsc_queries view reads it). */
  queries?: boolean;
  /** S24-1: may a property with no query history get its sixteen months now? The script allows it 02–04 UTC
   *  only; outside, such a property is deferred (nothing fetched, no coverage), so its snapshot still answers. */
  backfill?: boolean;
  /** S24-1: pause after every write batch and every window of the query capture (the script: 200 ms). */
  pauseMs?: number;
  /** CVL-534: only the properties whose query history is missing or still being backfilled (none, or more than
   *  BACKFILL_LAG_DAYS behind the settled end), so a property connected since the last window, or one a closed window
   *  left half done, gets its searches in the next window (the --new-only run, 02–04 UTC). A caught-up property is
   *  never read. */
  newOnly?: boolean;
  /** CVL-533: called before each property and before every Google request, so a long run renews its lease while
   *  it works (a short lease, so a killed run's is free again in minutes). It throws to stop the run. */
  heartbeat?: () => Promise<void>;
  /** CVL-969: after the final capture, read web's days from the day after its end to yesterday with dataState 'all'
   *  into the *_fresh tables (0597): provisional, replaced whole each run, never coverage. The daily run sets it. */
  fresh?: boolean;
  /** CVL-534: asked before each property and before every Google request; false stops the run cleanly (stoppedEarly:
   *  the properties not finished). The --new-only run asks whether the backfill window is still open, so a backfill
   *  begun at 03:58 never runs on into the day. */
  mayContinue?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  /** CVL-839 P4: after the properties, delete the history Google no longer keeps (sweepHistory). Off unless asked:
   *  the script turns it on with CVL_GSC_SWEEP=on, once cvl_cron may delete (0599) and the owner has said go. */
  sweep?: boolean;
}

/** CVL-839 P4: what the sweep deleted; `stopped` when the window closed before it was through. */
interface Swept { properties: number; pageDays: number; queryDays: number; stopped?: true }
/* [removed when published: a note that named a real site or a private business detail]
 *  of 21 days, goes in transactions of about 61k). */
const SWEEP_CHUNK_DAYS = 7;

export interface CaptureGscResult {
  properties: number;
  requests: number;
  rows: number;
  /** Failed requests, permission refusals (`refused`) apart. */
  failed: number;
  /** CVL-1019: requests Google refused because the connected account has no sufficient permission on the property
   *  (isPermissionRefusal): the customer's to fix, so never in `failed`; each is still in `failures`. */
  refused: number;
  /** CVL-1019: properties with at least one such refusal. */
  refusedProperties: number;
  /** Properties whose query backfill waits for the off-peak window. */
  deferred: number;
  /** CVL-534: the run stopped before these properties because mayContinue said no. */
  stoppedEarly?: number;
  /** CVL-839 P4: what the sweep deleted, when it ran. */
  swept?: Swept;
  /** CVL-1013: each failure (failureOf): the property masked, the search type, the error kind; never the address. */
  failures: CaptureFailure[];
}

/**
 * CVL-1013: what kind of failure, never its text (a message can hold the property's address). The proxy's own answer
 * (pipedream.ts: "Pipedream proxy responded <status> (<vendor token>)") gives its status and token; anything else its
 * error name and, when present, its cause's code. Identifiers only; anything else is "?".
 */
export function errorKind(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const proxy = /^Pipedream proxy responded (\d{3})(?: \(([A-Z][A-Z0-9_]{0,63})\))?/.exec(message);
  if (proxy) return proxy[2] ? `${proxy[1]} ${proxy[2]}` : proxy[1]!;
  const ident = (v: unknown) => (typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(v) ? v : '?');
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
  return `${ident((error as { name?: unknown } | null)?.name)}${typeof code === 'string' && /^[A-Z0-9][A-Z0-9_]{0,63}$/.test(code) ? ` ${code}` : ''}`;
}

/** CVL-1013: one failed capture: `property` is "<workspace 8> <property md5 8>" (as the Q63 read masks it), `type` the
 *  search type ('query' for the query set, 'fresh' for the provisional pass), `kind` errorKind plus what the upstream
 *  said, masked. */
export interface CaptureFailure { property: string; type: string; kind: string }

/**
 * CVL-1013: what the upstream said (the error's `upstream`, pipedream.ts upstreamText), safe to log: the property as
 * sent is "<site as sent>" and any other address "<another address>", so a site Google names differently shows its
 * form ('https:' stays 'https:') but never an address; emails and long tokens masked; at most 160 characters.
 */
function maskUpstream(text: string, site: string): string {
  return (site ? text.split(site).join('\u0000') : text)
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b|(?<![0-9a-z:])(?=[0-9a-f:]*::)[0-9a-f:]{3,}|(?<![0-9a-z:])[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){7}(?![0-9a-z])/gi, '<ip>')
    .replace(/\b(?:https?:\/\/|sc-domain:)(?:[^\s'"<>)]*[^\s'"<>).,;:!?])?/gi, '<another address>')
    .replace(/\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi, '<another address>')
    .replace(/[A-Za-z0-9_-]{24,}/g, '<token>')
    .replace(/\u0000/g, '<site as sent>')
    .slice(0, 160);
}

/**
 * CVL-1019: Google refused the connected account on this property: the proxy's own 403 (with or without a token) AND
 * Google's Search Console words for it ("User does not have sufficient permission for site …") at the start of what it
 * said. Any other 403 (an API not enabled, a rate limit, missing scopes, the proxy's own refusal), the same words on
 * another status, or an error that is not the proxy's answer is not: it stays a failure. Reworded by Google, it falls
 * back to a failure too, which is safe.
 */
export function isPermissionRefusal(error: unknown): boolean {
  const up = (error as { upstream?: unknown } | null)?.upstream;
  return error instanceof Error && /^Pipedream proxy responded 403(?: \(|$)/.test(error.message)
    && typeof up === 'string' && up.startsWith('User does not have sufficient permission for site');
}

/** CVL-1019: what coverage's last_error keeps: the fixed refusal text (never Google's words, which name the property),
 *  else the error's message as before. */
const lastErrorOf = (error: unknown): string =>
  isPermissionRefusal(error) ? GSC_REFUSED_ERROR : error instanceof Error ? error.message : String(error);

/**
 * CVL-1019 (Q76): whether the run is recorded failed: any failure that is not a permission refusal, or every property
 * it tried refused when it tried at least two (that points at our side). One refused property alone is the customer's,
 * so the --new-only run, whose only target is often that property, does not fail on it night after night.
 */
export function captureRunFailed(r: Pick<CaptureGscResult, 'properties' | 'failed' | 'refusedProperties'>): boolean {
  return r.failed > 0 || (r.properties >= 2 && r.refusedProperties === r.properties);
}

const failureOf = (t: { workspace_id: string; site_url: string }, type: string, error: unknown): CaptureFailure => {
  const up = (error as { upstream?: unknown } | null)?.upstream;
  const said = typeof up === 'string' && up ? ` — "${maskUpstream(up, t.site_url)}"` : '';
  return { property: `${t.workspace_id.slice(0, 8)} ${createHash('md5').update(t.site_url).digest('hex').slice(0, 8)}`, type, kind: `${errorKind(error)}${said}` };
};

/** CVL-1013: the run's detail when something failed: the count, then each property and kind once with its search types
 *  (one property refused on everything is one entry); at most 20 entries, the rest counted. */
export function failureDetail(failures: CaptureFailure[]): string | null {
  if (failures.length === 0) return null;
  const groups = new Map<string, { property: string; kind: string; types: string[] }>();
  for (const f of failures) {
    const key = `${f.property}\n${f.kind}`;
    const g = groups.get(key) ?? groups.set(key, { property: f.property, kind: f.kind, types: [] }).get(key)!;
    g.types.push(f.type);
  }
  const all = [...groups.values()].map((g) => `${g.property} ${g.types.join(', ')}: ${g.kind}`);
  const more = all.length > 20 ? `; and ${all.length - 20} more` : '';
  return `${failures.length} failed: ${all.slice(0, 20).join('; ')}${more}`;
}

interface Target { workspace_id: string; site_url: string; account_id: string }
interface ApiRow { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number }

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Same day of the month, `n` months earlier, clamped to the month's last day. */
function minusMonths(day: string, n: number): string {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  const d = Number(day.slice(8, 10));
  const first = new Date(Date.UTC(y, m - 1 - n, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, lastDay));
  return first.toISOString().slice(0, 10);
}

/** S24-1: the query backfill's off-peak window, 02:00–04:00 UTC (the house rule for heavy prod writes). */
export const backfillWindowOpen = (now = new Date()): boolean => now.getUTCHours() >= 2 && now.getUTCHours() < 4;

/** Today on the Search Console clock. */
export function gscToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(now);
}

async function upsertRows(
  db: PgDriver, t: Target, searchType: string, rows: ApiRow[], sha: string,
): Promise<void> {
  // 10 parameters a row, 1000 rows a statement: well inside Postgres's 65535.
  for (let i = 0; i < rows.length; i += 1000) {
    const batch = rows.slice(i, i + 1000);
    const params: unknown[] = [];
    const values = batch.map((r) => {
      params.push(
        t.workspace_id, t.site_url, searchType, r.keys?.[0], r.keys?.[1],
        r.clicks ?? 0, r.impressions ?? 0, r.ctr ?? 0, r.position ?? 0, sha,
      );
      const b = params.length - 10;
      return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}::date, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10})`;
    });
    await db.exec(
      `INSERT INTO gsc_page_day
         (workspace_id, site_url, search_type, day, page, clicks, impressions, ctr, position, fetched_by_sha)
       VALUES ${values.join(', ')}
       ON CONFLICT (workspace_id, site_url, search_type, day, page) DO UPDATE SET
         clicks = excluded.clicks, impressions = excluded.impressions, ctr = excluded.ctr,
         position = excluded.position, fetched_by_sha = excluded.fetched_by_sha, fetched_at = now()`,
      params,
    );
  }
}

async function markCovered(db: PgDriver, t: Target, searchType: string, from: string, through: string): Promise<void> {
  await db.exec(
    `INSERT INTO gsc_capture_coverage (workspace_id, site_url, search_type, covered_from, covered_through, last_error)
     VALUES ($1, $2, $3, $4::date, $5::date, NULL)
     ON CONFLICT (workspace_id, site_url, search_type) DO UPDATE SET
       covered_from = least(coalesce(gsc_capture_coverage.covered_from, excluded.covered_from), excluded.covered_from),
       covered_through = greatest(coalesce(gsc_capture_coverage.covered_through, excluded.covered_through), excluded.covered_through),
       last_attempt_at = now(), last_error = NULL`,
    [t.workspace_id, t.site_url, searchType, from, through],
  );
}

async function markFailed(db: PgDriver, t: Target, searchType: string, message: string): Promise<void> {
  await db.exec(
    `INSERT INTO gsc_capture_coverage (workspace_id, site_url, search_type, last_error)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (workspace_id, site_url, search_type) DO UPDATE SET
       last_attempt_at = now(), last_error = excluded.last_error`,
    [t.workspace_id, t.site_url, searchType, message],
  );
}

/** Days the `seo_gsc_queries` view sums (the room's "last 28 days"). */
export const QUERY_WINDOW_DAYS = 28;
/** gsc_capture_coverage's key for the date × query × page capture (CVL-388 S24). */
export const QUERY_COVERAGE_TYPE = 'query';

/** Upsert date × query × page rows into seo_gsc_query_day, 1,000 a statement. */
async function upsertQueryDays(db: PgDriver, t: Target, rows: ApiRow[], sha: string, pause: () => Promise<void>): Promise<void> {
  for (let i = 0; i < rows.length; i += 1000) {
    const params: unknown[] = [];
    const values = rows.slice(i, i + 1000).map((r) => {
      params.push(t.workspace_id, t.site_url, r.keys?.[0], r.keys?.[1] ?? '', r.keys?.[2] ?? '', r.clicks ?? 0, r.impressions ?? 0, r.position ?? 0, sha);
      const b = params.length - 9;
      return `($${b + 1}, $${b + 2}, $${b + 3}::date, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9})`;
    });
    await db.exec(
      `INSERT INTO seo_gsc_query_day (workspace_id, site_url, day, query, page, clicks, impressions, position, fetched_by_sha)
       VALUES ${values.join(', ')}
       ON CONFLICT (workspace_id, site_url, day, query, page) DO UPDATE SET
         clicks = excluded.clicks, impressions = excluded.impressions, position = excluded.position,
         fetched_by_sha = excluded.fetched_by_sha, fetched_at = now()`,
      params,
    );
    await pause();
  }
}

/**
 * CVL-388 S24: date × query × page (web) into seo_gsc_query_day — sixteen months on a property's first
 * run, then from a week before what it holds, in `chunkDays` windows, coverage advanced per window so a
 * run that dies mid-backfill resumes. A refusal records the error and deletes nothing.
 */
async function captureQueryDays(
  db: PgDriver, t: Target, transport: GoogleTransport, today: string, end: string, pageSize: number, chunkDays: number, sha: string,
  backfill: boolean, pause: () => Promise<void>, heartbeat?: () => Promise<void>,
): Promise<{ requests: number; rows: number; deferred: boolean }> {
  const out = { requests: 0, rows: 0, deferred: false };
  const held = await db.query<{ through: string | null }>(
    `SELECT covered_through::text AS through FROM gsc_capture_coverage
      WHERE workspace_id = $1 AND site_url = $2 AND search_type = $3`,
    [t.workspace_id, t.site_url, QUERY_COVERAGE_TYPE],
  );
  const through = held[0]?.through ?? null;
  // S24-1: no history and outside the window: nothing now. A partial week here would end the view's snapshot
  // fallback and show 7 days as the 28. CVL-534: nor a backfill a closed window left half done (its history more than
  // BACKFILL_LAG_DAYS behind): its remaining windows run in the next window, never at 05:15.
  if ((!through || through < addDays(end, -BACKFILL_LAG_DAYS)) && !backfill) return { ...out, deferred: true };
  // Never before the sixteen months Google keeps, however old the history it resumes from.
  const floor = minusMonths(today, HISTORY_MONTHS);
  const resumeAt = through ? addDays(through, -OVERLAP_DAYS) : floor;
  const start = resumeAt < floor ? floor : resumeAt;
  try {
    for (let from = start; from <= end; from = addDays(from, chunkDays)) {
      const to = addDays(from, chunkDays - 1) < end ? addDays(from, chunkDays - 1) : end;
      for (let startRow = 0; ; ) {
        await heartbeat?.();
        out.requests += 1;
        const req = gscPageDayRequest(t.site_url, { startDate: from, endDate: to }, 'web', startRow, pageSize);
        const body = await transport.send<{ rows?: ApiRow[] }>({ ...req, data: { ...(req.data as object), dimensions: ['date', 'query', 'page'] } });
        const rows = body.rows ?? [];
        await upsertQueryDays(db, t, rows, sha, pause);
        out.rows += rows.length;
        if (rows.length < pageSize) break;
        startRow += rows.length;
      }
      await markCovered(db, t, QUERY_COVERAGE_TYPE, start, to);
      await pause();
    }
  } catch (error) {
    // CVL-534: a stopped property's requests and rows still count in the run's totals.
    if (error instanceof StopRun) { Object.assign(error, { requests: out.requests, rows: out.rows }); throw error; }
    await markFailed(db, t, QUERY_COVERAGE_TYPE, lastErrorOf(error));
    throw error;
  }
  return out;
}

/**
 * CVL-839 P4: keep the sixteen months Google keeps, no more. For every property held (its coverage rows, connected or
 * not), from its oldest coverage start to the line, SWEEP_CHUNK_DAYS at a time, oldest first (BL #2644: a property's first
 * sweep is weeks of rows): one transaction deletes that chunk's page × day rows (per search type, on the primary key's
 * range) and query × day rows, and moves covered_from up to the chunk's end, so a day before it reads "not asked", never
 * zero, at every commit. The capture is the only writer of both tables, so no row is older than its property's coverage start.
 * Counts go into `out` as each month commits, so a window that closes mid-sweep (WindowClosed) leaves them true.
 */
async function sweepHistory(db: PgDriver, today: string, beat: () => Promise<void>, out: Swept): Promise<void> {
  const line = minusMonths(today, HISTORY_MONTHS);
  const held = await db.query<{ workspace_id: string; site_url: string; lo: string }>(
    `SELECT workspace_id, site_url, min(covered_from)::text AS lo FROM gsc_capture_coverage
      WHERE covered_from < $1::date GROUP BY 1, 2 ORDER BY 1, 2`, [line]);
  for (const p of held) {
    for (let lo = p.lo; lo < line; ) {
      await beat();
      const hi = addDays(lo, SWEEP_CHUNK_DAYS) < line ? addDays(lo, SWEEP_CHUNK_DAYS) : line;
      const args = [p.workspace_id, p.site_url, lo, hi];
      await db.transaction(async (tx) => {
        const [a] = await tx.query<{ n: number }>(`WITH d AS (DELETE FROM gsc_page_day WHERE workspace_id = $1 AND site_url = $2
            AND search_type = ANY($5::text[]) AND day >= $3::date AND day < $4::date RETURNING 1) SELECT count(*)::int AS n FROM d`, [...args, [...GSC_SEARCH_TYPES]]);
        const [b] = await tx.query<{ n: number }>(`WITH d AS (DELETE FROM seo_gsc_query_day WHERE workspace_id = $1 AND site_url = $2
            AND day >= $3::date AND day < $4::date RETURNING 1) SELECT count(*)::int AS n FROM d`, args);
        await tx.exec(`UPDATE gsc_capture_coverage SET covered_from = $4::date
            WHERE workspace_id = $1 AND site_url = $2 AND covered_from < $4::date AND $3::date IS NOT NULL`, args);
        out.pageDays += a?.n ?? 0;
        out.queryDays += b?.n ?? 0;
      });
      lo = hi;
    }
    out.properties += 1;
  }
}

/** Plain multi-row INSERTs, 1,000 rows a statement (9 parameters a row). */
async function insertRows(tx: PgDriver, table: string, cols: string, rows: unknown[][]): Promise<void> {
  for (let i = 0; i < rows.length; i += 1000) {
    const batch = rows.slice(i, i + 1000);
    const values = batch.map((r, j) => `(${r.map((_, k) => `$${j * r.length + k + 1}`).join(', ')})`);
    await tx.exec(`INSERT INTO ${table} (${cols}) VALUES ${values.join(', ')}`, batch.flat());
  }
}

/**
 * CVL-969: the days Search Console already shows that the final capture does not hold yet — from the day after `end`
 * to yesterday (GSC clock), web, dataState 'all' — page × day and, with `queries`, date × query × page. Read first,
 * then each table's rows for the property are replaced in one transaction: a day that has gone final since, or a row
 * Google has dropped, never lingers, and a failed read leaves the last good set. Never touches coverage, so a
 * provisional day is never counted as captured; the final pass re-asks these days until they settle (its overlap).
 */
async function captureFresh(
  db: PgDriver, t: Target, transport: GoogleTransport, today: string, end: string, pageSize: number, sha: string,
  queries: boolean, beat: () => Promise<void>,
): Promise<{ requests: number; rows: number }> {
  const out = { requests: 0, rows: 0 };
  const from = addDays(end, 1);
  const to = addDays(today, -1);
  const read = async (dimensions: string[]): Promise<ApiRow[]> => {
    const all: ApiRow[] = [];
    for (let startRow = 0; ; ) {
      await beat();
      out.requests += 1;
      const req = gscPageDayRequest(t.site_url, { startDate: from, endDate: to }, 'web', startRow, pageSize);
      const body = await transport.send<{ rows?: ApiRow[] }>({ ...req, data: { ...(req.data as object), dimensions, dataState: 'all' } });
      const rows = body.rows ?? [];
      all.push(...rows);
      if (rows.length < pageSize) return all;
      startRow += rows.length;
    }
  };
  const pages = await read(['date', 'page']);
  const searches = queries ? await read(['date', 'query', 'page']) : null;
  const key = [t.workspace_id, t.site_url];
  await db.transaction(async (tx) => {
    await tx.exec(`DELETE FROM gsc_page_day_fresh WHERE workspace_id = $1 AND site_url = $2`, key);
    await insertRows(tx, 'gsc_page_day_fresh', 'workspace_id, site_url, day, page, clicks, impressions, ctr, position, fetched_by_sha',
      pages.map((r) => [...key, r.keys?.[0], r.keys?.[1] ?? '', r.clicks ?? 0, r.impressions ?? 0, r.ctr ?? 0, r.position ?? 0, sha]));
    if (!searches) return;
    await tx.exec(`DELETE FROM seo_gsc_query_day_fresh WHERE workspace_id = $1 AND site_url = $2`, key);
    await insertRows(tx, 'seo_gsc_query_day_fresh', 'workspace_id, site_url, day, query, page, clicks, impressions, position, fetched_by_sha',
      searches.map((r) => [...key, r.keys?.[0], r.keys?.[1] ?? '', r.keys?.[2] ?? '', r.clicks ?? 0, r.impressions ?? 0, r.position ?? 0, sha]));
  });
  out.rows = pages.length + (searches?.length ?? 0);
  return out;
}

export async function captureGsc(
  db: PgDriver,
  transportFor: (workspaceId: string, accountId: string) => GoogleTransport,
  opts: CaptureGscOptions,
): Promise<CaptureGscResult> {
  const pageSize = opts.pageSize ?? 25000;
  const chunkDays = opts.chunkDays ?? 30;
  const types = opts.types ?? GSC_SEARCH_TYPES;
  const end = addDays(opts.today, -SETTLE_DAYS);
  const result: CaptureGscResult = { properties: 0, requests: 0, rows: 0, failed: 0, refused: 0, refusedProperties: 0, deferred: 0, failures: [] };
  // CVL-1019: every failure is named; a permission refusal is counted apart, per request and per property.
  const refusedBy = new Set<string>();
  const fail = (t: Target, type: string, error: unknown) => {
    result.failures.push(failureOf(t, type, error));
    if (!isPermissionRefusal(error)) { result.failed += 1; return; }
    result.refused += 1;
    refusedBy.add(`${t.workspace_id}\n${t.site_url}`);
    result.refusedProperties = refusedBy.size;
  };
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pause = () => (opts.pauseMs ? sleep(opts.pauseMs) : Promise.resolve());

  // The same "connected with a property" test seo-connectors.ts and
  // connect-vault.ts apply: connected, a property picked, an account bound.
  const targets = await db.query<Target>(
    `SELECT workspace_id, asset_ref AS site_url, pipedream_account_id AS account_id
       FROM connections
      WHERE provider = 'google_search_console' AND environment = $1 AND status = 'connected'
        AND asset_ref IS NOT NULL AND pipedream_account_id IS NOT NULL
        AND (NOT $2::boolean OR NOT EXISTS (SELECT 1 FROM gsc_capture_coverage g
              WHERE g.workspace_id = connections.workspace_id AND g.site_url = connections.asset_ref
                AND g.search_type = $3 AND g.covered_through >= $4::date))
      ORDER BY workspace_id`,
    [opts.environment, opts.newOnly ?? false, QUERY_COVERAGE_TYPE, addDays(end, -BACKFILL_LAG_DAYS)],
  );

  // CVL-534: the window is checked with the heartbeat, before every request too.
  const beat = async () => {
    if (opts.mayContinue && !opts.mayContinue()) throw new WindowClosed('the backfill window closed');
    await opts.heartbeat?.();
  };
  for (const [i, t] of targets.entries()) {
    try {
      await runProperty(t);
    } catch (error) {
      if (error instanceof WindowClosed) { result.stoppedEarly = targets.length - i; break; }
      throw error;
    }
  }
  if (opts.sweep && !result.stoppedEarly) {
    const swept: Swept = { properties: 0, pageDays: 0, queryDays: 0 };
    result.swept = swept;
    try {
      await sweepHistory(db, opts.today, beat, swept);
    } catch (error) {
      if (!(error instanceof WindowClosed)) throw error;
      swept.stopped = true; // BL #2644: what it swept stands; the rest waits for the next run
    }
  }
  return result;

  async function runProperty(t: Target): Promise<void> {
    await beat();
    result.properties += 1;
    const transport = transportFor(t.workspace_id, t.account_id);
    if (opts.queries) {
      try {
        const q = await captureQueryDays(db, t, transport, opts.today, end, pageSize, chunkDays, opts.sha, opts.backfill ?? true, pause, beat);
        result.requests += q.requests;
        result.rows += q.rows;
        if (q.deferred) result.deferred += 1;
      } catch (error) {
        if (error instanceof StopRun) {
          const part = error as StopRun & { requests?: number; rows?: number };
          result.requests += part.requests ?? 0;
          result.rows += part.rows ?? 0;
          throw error;
        }
        fail(t, QUERY_COVERAGE_TYPE, error); // every stored day stays; coverage carries the error
      }
    }
    for (const searchType of types) {
      const held = await db.query<{ through: string | null }>(
        `SELECT covered_through::text AS through FROM gsc_capture_coverage
          WHERE workspace_id = $1 AND site_url = $2 AND search_type = $3`,
        [t.workspace_id, t.site_url, searchType],
      );
      const through = held[0]?.through ?? null;
      const start = through ? addDays(through, -OVERLAP_DAYS) : minusMonths(opts.today, HISTORY_MONTHS);
      try {
        for (let from = start; from <= end; from = addDays(from, chunkDays)) {
          const to = addDays(from, chunkDays - 1) < end ? addDays(from, chunkDays - 1) : end;
          for (let startRow = 0; ; ) {
            await beat();
            result.requests += 1;
            const body = await transport.send<{ rows?: ApiRow[] }>(
              gscPageDayRequest(t.site_url, { startDate: from, endDate: to }, searchType, startRow, pageSize),
            );
            const rows = body.rows ?? [];
            await upsertRows(db, t, searchType, rows, opts.sha);
            result.rows += rows.length;
            if (rows.length < pageSize) break;
            startRow += rows.length;
          }
          // Per window, so a run that dies mid-backfill resumes where it stopped.
          await markCovered(db, t, searchType, start, to);
        }
      } catch (error) {
        if (error instanceof StopRun) throw error;
        fail(t, searchType, error);
        await markFailed(db, t, searchType, lastErrorOf(error));
      }
    }
    if (opts.fresh) {
      try {
        const f = await captureFresh(db, t, transport, opts.today, end, pageSize, opts.sha, opts.queries ?? false, beat);
        result.requests += f.requests;
        result.rows += f.rows;
      } catch (error) {
        if (error instanceof StopRun) throw error;
        fail(t, 'fresh', error); // the last good provisional set stays; coverage is never touched
      }
    }
  }
}
