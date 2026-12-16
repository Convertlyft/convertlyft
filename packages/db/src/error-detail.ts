/**
 * ONE ISSUE, COMPOSED (docs/design/errors-room-2026-09-25.md §9.2, §10, §11, §14 "Stacks with source";
 * Task 15) — what the detail page, the signed brief link and the `cvl_error_brief` tool all read, so the
 * three doors hand out one brief rather than three.
 *
 *   issue          the stored row: kind / owner / status as the classifier and lifecycle wrote them
 *   activity       the timeline (`issue_activity`), newest first
 *   latestEvent    the newest event the SITE had, with its stack resolved against a source map
 *   counts         events / sessions / people over the window the page was opened with — the Errors list's
 *                  own range, in the workspace's timezone, its rule exactly (apps/web/errors-sql.mjs) — or,
 *                  asked for none, the last 30 of the workspace's days; in the kind's unit (§5.3, C3).
 *                  Fix batch m3–4, #3: it was always 30 UTC days, so one error read 8 on the list and 4 here.
 *   brief          `cvl.fix-brief/1` (./fix-brief.ts), and its four renderings
 *   changeMarkers  the markers inside the counts' window — the chart's deploy lines (§9.2)
 *   siteHosts      the site's own hosts — the room never offers a rule that would set them aside (Task 19)
 *   fixProposal    Task 16's drafted fix still waiting on the owner, so the room shows it (Task 19)
 *
 * WHAT NEVER COUNTS, the same rules `errors.ts` states for every reader (Ruling R9): an own visit is
 * stamped `'own:' || fingerprint` (Ruling R1) and the bare-fingerprint match below cannot reach it;
 * internal events are dropped; a group merged INTO this one counts here, one hop, as ingest counts it.
 *
 * THE BRIEF'S TWO REVIEW NOTES (Task 14), honoured: `status` is passed only as the stored enum, and
 * `counts.window` is built here from dates — never from anything a request sent — because both are
 * rendered outside the data fence.
 *
 * STACKS WITH SOURCE: the map uploaded for the event's release first (`source_maps`, the table
 * `db.ts` `putSourceMap` / `getSourceMap` write and read, keyed by basename the same way), then the
 * site's own public map (`fetchPublicSourceMap`, SSRF-guarded, site hosts only), and otherwise the frame
 * says "No source map for this file". At most three files per stack are looked up, all of them inside
 * ONE `SCRAPE_BUDGET_MS` deadline (fix round 1): a hostile stack of sixteen files, or a tarpit on the
 * owner's host, must not turn one page view into minutes of outbound fetches. A file the deadline
 * stopped says so ("Not checked…") and is not remembered as having no map.
 */
import { howSure, laneOf, type ErrorLane, type HowSure } from './error-lane';
import type { PgDriver } from './driver';
import { listChangeMarkers, type ChangeMarkerRow } from './change-markers';
import { DEFAULT_TIMEZONE } from './workspace-timezone';
import { siteHostsFor, type ErrorKind, type ErrorOwner, type OwnerFrame } from './error-owner';
import { isSetAsideIssue } from './error-doors';
import { buildFixBrief, renderAiFull, renderAiShort, renderAppMaker, renderTicket, type FixBrief } from './fix-brief';
import { notBotVisit } from './error-bots';
import { fetchPublicSourceMap, type SourceMapFetchDeps } from './source-map-fetch';
import { publicActivity, publicOwnerSource } from './public-names';
import { basename, markUnsymbolicated, symbolicateException, type MinFrame, type SymFrame } from './symbolicate';

export const NO_SOURCE_MAP_REASON = 'No source map for this file';
export const NOT_CHECKED_REASON = 'Not checked for a source map: each stack gets at most 3 files and a few seconds of looking.';
/**
 * The whole public-map scrape of one stack, every file together (fix round 1, IMPORTANT 2). It sits on
 * the critical path of the detail page, the ungated brief read and `cvl_error_brief` — the last behind
 * the archived `/api/mcp`, whose function has 60 s in all.
 */
export const SCRAPE_BUDGET_MS = 4_000;

const DAY = 86_400_000;
const WINDOW_DAYS = 30;
const STACK_FRAMES = 16;
const MAX_MAP_FILES = 3;
const ACTIVITY_LIMIT = 50;
const MARKER_LIMIT = 100;
const MAX_FINGERPRINT = 200;
const REF_RE = /^CVL-E([0-9a-f]{8})$/i;

export interface IssueDetailRow {
  fingerprint: string;
  ref: string;
  kind: ErrorKind;
  owner: ErrorOwner;
  ownerReason: string | null;
  ownerSource: string;
  status: string;
  substatus: string | null;
  title: string;
  culprit: string | null;
  level: string | null;
  /** CVL-388 S20: the lane it sits in, and how sure we are where it came from (error-lane.ts). */
  lane: ErrorLane;
  howSure: HowSure | null;
  /** issue_groups.has_stack (0388); null = not known yet. */
  hasStack: boolean | null;
  /** CVL-388 S20-3: the reports joined into this one, oldest first; `auto` when we joined them (error-join.ts). */
  joined: Array<{ fingerprint: string; ref: string; auto: boolean }>;
  firstSeen: string;
  lastSeen: string;
  fixMarkedAt: string | null;
  fixMarkerSource: string | null;
  mergedInto: string | null;
  /** A set-aside `until_condition`: the date it comes back, and the event count that brings it back sooner. */
  snoozeUntil: string | null;
  snoozeEvents: number | null;
  setAside: boolean;
  /** Fix batch m3–4, #6: ongoing and not seen for more than 7 days (TRANSITION_AFTER_DAYS) — how it reads, not a stored state. */
  quiet: boolean;
}

/** Task 16's drafted fix for this issue, queued for the owner's approval (Task 19 fix round 1). */
export interface FixProposalView {
  id: string;
  title: string;
  files: string[];
  changedLines: number | null;
  /** The unified diff as drafted: shown as text, never applied here. */
  diff: string;
}

export interface ActivityRow {
  at: string;
  actor: string;
  kind: string;
  from: string | null;
  to: string | null;
  detail: Record<string, unknown>;
}

export interface LatestEvent {
  occurredAt: string;
  /** The page it happened on: an exception's own path, a resource's or request's session page (C4). */
  page: string | null;
  browser: string | null;
  release: string | null;
  /** What failed to load — a resource's or request's URL. Null for an exception. */
  url: string | null;
  requestStatus: number | null;
  frames: SymFrame[];
  breadcrumbs: FixBrief['breadcrumbs'];
}

export interface IssueCounts {
  value: number;
  unit: 'times' | 'page_loads';
  sessions: number;
  people: number;
  /** CVL-399: the distinct pages it happened on in the window — over one, it is site-wide (as cvl_issue_detail's site_wide). */
  pages: number;
  window: string;
  /** The window's first instant (the workspace's midnight), and its end — now, if the window runs past it. */
  from: string;
  to: string;
  /** The window's first and last day, in `timezone` — what the page names. */
  fromDay: string;
  toDay: string;
  timezone: string;
  daily: Array<{ d: string; n: number }>;
}

export interface IssueDetail {
  issue: IssueDetailRow;
  activity: ActivityRow[];
  latestEvent: LatestEvent | null;
  counts: IssueCounts;
  brief: FixBrief;
  renderings: { aiShort: string; aiFull: string; ticket: string; appMaker: string };
  changeMarkers: ChangeMarkerRow[];
  /** The site's own hosts (apex and www): the room never offers a rule that would set them aside. */
  siteHosts: string[];
  fixProposal: FixProposalView | null;
}

export interface ComposeOptions {
  nowMs: number;
  /** Public map scraping; null reads uploaded maps only. */
  scrape: SourceMapFetchDeps | null;
  /** The scrape's one deadline, every file together. `SCRAPE_BUDGET_MS` unless a test shortens it. */
  scrapeBudgetMs?: number;
  /** The days to count, `YYYY-MM-DD` in the workspace's timezone (the route checks the shape). None: the last 30. */
  window?: { from: string; to: string } | null;
  /** The zone days are counted in. Omitted: the site's report zone (the room). API/MCP pass 'UTC' (owner 2026-10-16). */
  zone?: string | null;
}

const ISO = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
/** The group and every group merged into it, one hop. $1 workspace, $2 fingerprint. */
const SOURCES = `(SELECT g.fingerprint FROM issue_groups g WHERE g.workspace_id = $1 AND (g.fingerprint = $2 OR g.merged_into = $2))`;

async function readIssue(driver: PgDriver, workspaceId: string, fingerprint: string, nowMs: number): Promise<IssueDetailRow | null> {
  const [row] = await driver.query<Omit<IssueDetailRow, 'ref' | 'setAside' | 'lane' | 'howSure' | 'joined'> & { joined: Array<{ fingerprint: string; auto: boolean }> }>(
    `SELECT fingerprint, kind, owner, owner_reason AS "ownerReason", owner_source AS "ownerSource", status, substatus,
            title, culprit, level, has_stack AS "hasStack", ${ISO('first_seen')} AS "firstSeen", ${ISO('last_seen')} AS "lastSeen",
            ${ISO('fix_marked_at')} AS "fixMarkedAt", fix_marker_source AS "fixMarkerSource", merged_into AS "mergedInto",
            ${ISO('snooze_until')} AS "snoozeUntil",
            CASE WHEN jsonb_typeof(snooze_condition->'events') = 'number' THEN (snooze_condition->>'events')::int END AS "snoozeEvents",
            (status = 'ongoing' AND last_seen < $3::timestamptz - interval '7 days') AS quiet,
            (SELECT coalesce(json_agg(json_build_object('fingerprint', s.fingerprint, 'auto', EXISTS (SELECT 1 FROM issue_activity a
                 WHERE a.workspace_id = $1 AND a.fingerprint = s.fingerprint AND a.kind = 'merge' AND a.actor = 'system'))
               ORDER BY s.first_seen, s.fingerprint), '[]'::json)
               FROM issue_groups s WHERE s.workspace_id = $1 AND s.merged_into = $2) AS joined
       FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`,
    [workspaceId, fingerprint, new Date(nowMs).toISOString()],
  );
  if (!row) return null;
  // Every reader of this row is outside (the page, the signed link, the MCP tool): no internal name.
  return {
    ...row, ownerSource: publicOwnerSource(row.ownerSource), ownerReason: publicOwnerSource(row.ownerReason),
    ref: `CVL-E${row.fingerprint.toLowerCase().slice(0, 8)}`, setAside: isSetAsideIssue(row),
    lane: laneOf(row), howSure: howSure(row),
    joined: row.joined.map((j) => ({ ...j, ref: `CVL-E${j.fingerprint.toLowerCase().slice(0, 8)}` })),
  };
}

/** The newest error-fix proposal for this issue still waiting on the owner. Its detail is read defensively. */
async function readFixProposal(driver: PgDriver, workspaceId: string, fingerprint: string): Promise<FixProposalView | null> {
  const [row] = await driver.query<{ id: string; title: string; detail: unknown }>(
    `SELECT id, title, detail FROM proposals
      WHERE workspace_id = $1 AND fix_identity = $2 AND status = 'queued_for_approval' AND detail->>'source' = 'error_fix'
      ORDER BY created_at DESC LIMIT 1`,
    [workspaceId, `error:${fingerprint}`],
  );
  if (!row) return null;
  const d = record(row.detail) ?? {};
  return {
    id: row.id,
    title: row.title,
    files: Array.isArray(d.files) ? d.files.filter((f): f is string => typeof f === 'string') : [],
    changedLines: typeof d.changed_lines === 'number' && Number.isInteger(d.changed_lines) ? d.changed_lines : null,
    diff: typeof d.diff === 'string' ? d.diff : '',
  };
}

async function readActivity(driver: PgDriver, workspaceId: string, fingerprint: string): Promise<ActivityRow[]> {
  const rows = await driver.query<ActivityRow>(
    `SELECT ${ISO('at')} AS at, actor, kind, from_value AS "from", to_value AS "to", detail
       FROM issue_activity WHERE workspace_id = $1 AND fingerprint = $2
      ORDER BY at DESC, id LIMIT ${ACTIVITY_LIMIT}`,
    [workspaceId, fingerprint],
  );
  return rows.map(publicActivity);
}

/**
 * The partition floor, from the window's first day alone so the planner can see it (errors-sql.mjs's
 * RECEIVED_FLOOR, the same reasoning): the UTC midnight before it is earlier than that day's midnight in
 * any zone, and ingest clamps `occurred_at` to at most 5 minutes after `received_at`, so it drops no row.
 * With no window, 32 days back covers the last 30 of any zone's days.
 */
function receivedFloor(window: ComposeOptions['window'], nowMs: number): string {
  const from = window ? Date.parse(`${window.from}T00:00:00.000Z`) : NaN;
  return new Date(Number.isFinite(from) ? from - DAY : nowMs - (WINDOW_DAYS + 2) * DAY).toISOString();
}

/** Counted the way the Errors list counts (apps/web/errors-sql.mjs): half-open on `occurred_at`, the workspace's days. */
async function readCounts(
  driver: PgDriver, workspaceId: string, fingerprint: string, kind: ErrorKind, nowMs: number, window: ComposeOptions['window'],
  zone: string | null = null,
): Promise<IssueCounts> {
  // CVL-516: likely-bot visits left out, as the room counts (error-bots.ts; off, the old statement).
  const bots = notBotVisit('e', { startedFrom: "$5::timestamptz - interval '1 day'" });
  const [row] = await driver.query<{
    value: number; sessions: number; people: number; pages: number; daily: Array<{ d: string; n: number }>;
    from_day: string; to_day: string; timezone: string; lo: string; hi: string;
  }>(
    `WITH tz AS (SELECT coalesce($7::text, (SELECT w.report_timezone FROM workspaces w WHERE w.id = $1), '${DEFAULT_TIMEZONE}') AS name),
     d AS (SELECT tz.name, coalesce($4::date, ($6::timestamptz AT TIME ZONE tz.name)::date) AS to_d FROM tz),
     b AS (SELECT d.name, coalesce($3::date, d.to_d - ${WINDOW_DAYS - 1}) AS from_d, d.to_d FROM d),
     w AS (SELECT b.*, b.from_d::timestamp AT TIME ZONE b.name AS lo, (b.to_d + 1)::timestamp AT TIME ZONE b.name AS hi FROM b),
     ev AS (
       SELECT e.session_id, e.visitor_id, e.occurred_at, e.path FROM events_v2 e CROSS JOIN w${bots.join}
        WHERE e.workspace_id = $1 AND e.issue_fingerprint IN ${SOURCES} AND NOT e.is_internal
          AND e.occurred_at >= w.lo AND e.occurred_at < w.hi AND e.received_at >= $5::timestamptz${bots.where})
     SELECT (SELECT count(*) FROM ev)::int AS value, (SELECT count(DISTINCT session_id) FROM ev)::int AS sessions,
            (SELECT count(DISTINCT visitor_id) FROM ev)::int AS people,
            (SELECT count(DISTINCT path) FROM ev)::int AS pages,
            COALESCE((SELECT json_agg(json_build_object('d', z.d, 'n', z.n) ORDER BY z.d)
                        FROM (SELECT to_char((ev.occurred_at AT TIME ZONE w.name)::date, 'YYYY-MM-DD') AS d, count(*)::int AS n
                                FROM ev GROUP BY 1) z), '[]'::json) AS daily,
            to_char(w.from_d, 'YYYY-MM-DD') AS from_day, to_char(w.to_d, 'YYYY-MM-DD') AS to_day, w.name AS timezone,
            ${ISO('w.lo')} AS lo, ${ISO('w.hi')} AS hi
       FROM w`,
    [workspaceId, fingerprint, window?.from ?? null, window?.to ?? null, receivedFloor(window, nowMs), new Date(nowMs).toISOString(), zone],
  );
  const hi = Date.parse(row!.hi);
  return {
    value: row?.value ?? 0,
    unit: kind === 'exception' ? 'times' : 'page_loads',
    sessions: row?.sessions ?? 0,
    people: row?.people ?? 0,
    pages: row?.pages ?? 0,
    window: `${row!.from_day} to ${row!.to_day} ${row!.timezone}`,
    from: row!.lo,
    to: new Date(Math.min(hi, nowMs)).toISOString(),
    fromDay: row!.from_day,
    toDay: row!.to_day,
    timezone: row!.timezone,
    daily: row?.daily ?? [],
  };
}

interface RawEvent {
  event_key: string; occurred_at: string; path: string | null; session_page: string | null; properties: Record<string, unknown> | null;
  /** A resource's or request's browser, from the same page view as its page: those events carry none (story 11). */
  session_browser?: string | null;
}

/** How far before `last_seen` the latest event is looked for: ingest clamps occurred_at to 5 minutes after received_at. */
const LATEST_SLACK_MS = 5 * 60_000;

/**
 * The newest event of this issue and every group merged into it (error-detail redesign, change 11). Read
 * from the issue's literal fingerprints, and first only from `last_seen` − 5 minutes on, on both occurred_at
 * and received_at — ingest advances `last_seen` to each event's time (a merge target's too), so the newest
 * event is there — instead of sorting every partition to keep one row. An unmerge can leave `last_seen`
 * ahead of the group's own events; then the bounded read finds nothing and the whole history is read.
 */
async function readLatestRaw(driver: PgDriver, workspaceId: string, fingerprint: string, lastSeen: string): Promise<RawEvent | null> {
  const sources = (await driver.query<{ fingerprint: string }>(
    `SELECT g.fingerprint FROM issue_groups g WHERE g.workspace_id = $1 AND (g.fingerprint = $2 OR g.merged_into = $2)`,
    [workspaceId, fingerprint],
  )).map((r) => r.fingerprint);
  if (sources.length === 0) return null;
  const read = async (floor: string | null) => {
    const [row] = await driver.query<RawEvent>(
      `SELECT e.event_key, ${ISO('e.occurred_at')} AS occurred_at, e.path, e.properties,
              pv.path AS session_page,
              nullif(trim(concat(pv.properties->>'browser', ' ', pv.properties->>'browser_version')), '') AS session_browser
         FROM events_v2 e
         LEFT JOIN LATERAL (
           SELECT pv.path, pv.properties FROM events_v2 pv
            WHERE e.event_key <> 'exception'
              AND pv.workspace_id = e.workspace_id AND pv.session_id = e.session_id AND pv.event_key = 'pageview'
              AND pv.occurred_at <= e.occurred_at
            ORDER BY pv.occurred_at DESC LIMIT 1) pv ON true
        WHERE e.workspace_id = $1 AND e.issue_fingerprint = ANY($2::text[]) AND NOT e.is_internal
          AND ($3::timestamptz IS NULL OR (e.occurred_at >= $3::timestamptz AND e.received_at >= $3::timestamptz))
        ORDER BY e.occurred_at DESC, e.event_id DESC LIMIT 1`,
      [workspaceId, sources, floor],
    );
    return row ?? null;
  };
  const seen = Date.parse(lastSeen);
  const near = Number.isFinite(seen) ? await read(new Date(seen - LATEST_SLACK_MS).toISOString()) : null;
  return near ?? read(null);
}

/** The page an event happened on and the browser it happened in (C4; story 11: a resource's or request's from its page view). */
function placeOf(raw: RawEvent): { page: string | null; browser: string | null } {
  const p = record(raw.properties) ?? {};
  const exception = raw.event_key === 'exception';
  const browser = text(p.browser, 80);
  const version = text(p.browser_version, 40);
  return {
    page: exception ? raw.path : raw.session_page,
    browser: browser ? (version ? `${browser} ${version}` : browser) : exception ? null : text(raw.session_browser, 80),
  };
}

/** Where, and in which browser, an issue last happened — for a reader that needs only that (cvl_issue_detail). */
export async function latestPlace(
  driver: PgDriver, workspaceId: string, fingerprint: string, lastSeen: string,
): Promise<{ page: string | null; browser: string | null } | null> {
  const raw = await readLatestRaw(driver, workspaceId, fingerprint, lastSeen);
  return raw ? placeOf(raw) : null;
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v !== '' ? v.slice(0, max) : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const record = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** A stored stack's frames, every field type-checked: the tag sits behind a PUBLIC key. */
function framesOf(properties: Record<string, unknown>): MinFrame[] {
  const raw = record(properties.exception)?.frames;
  if (!Array.isArray(raw)) return [];
  const out: MinFrame[] = [];
  for (const item of raw.slice(0, STACK_FRAMES)) {
    const f = record(item);
    if (!f) continue;
    const fn = text(f.fn, 500);
    const file = text(f.file, 2000);
    const line = num(f.line);
    const col = num(f.col);
    out.push({ ...(fn ? { fn } : {}), ...(file ? { file } : {}), ...(line !== null ? { line } : {}), ...(col !== null ? { col } : {}), in_app: f.in_app === true });
  }
  return out;
}

/** The tracker's ring is `{k, t, d}` (tracker.ts `pushCrumb`); `at` becomes seconds before the error. */
function breadcrumbsOf(properties: Record<string, unknown>, occurredMs: number): Array<{ at: string; kind: string; text: string }> {
  const raw = properties.breadcrumbs;
  if (!Array.isArray(raw)) return [];
  const out: Array<{ at: string; kind: string; text: string }> = [];
  for (const item of raw) {
    const c = record(item);
    if (!c) continue;
    const t = num(c.t);
    out.push({
      at: t !== null && Number.isFinite(occurredMs) ? `${((t - occurredMs) / 1000).toFixed(1)}s` : '',
      kind: text(c.k, 60) ?? '',
      text: text(c.d, 500) ?? '',
    });
  }
  return out;
}

/** The map uploaded for a release — the row `db.ts` `putSourceMap` writes, keyed by the file's basename. */
async function uploadedSourceMap(driver: PgDriver, workspaceId: string, release: string, file: string): Promise<string | null> {
  const [row] = await driver.query<{ map: string }>(
    `SELECT map FROM source_maps WHERE workspace_id = $1 AND release = $2 AND file = $3`,
    [workspaceId, release, basename(file)],
  );
  return row?.map ?? null;
}

async function symbolicateStack(
  driver: PgDriver, workspaceId: string, frames: MinFrame[], release: string | null, siteHosts: string[],
  scrape: SourceMapFetchDeps | null, budgetMs: number,
): Promise<SymFrame[]> {
  const allowed = new Set<string>();
  const urlOf = new Map<string, string>();
  for (const fr of frames) {
    const b = basename(fr.file ?? '');
    if (!b) continue;
    if (!urlOf.has(b)) urlOf.set(b, fr.file!);
    if (allowed.size < MAX_MAP_FILES) allowed.add(b);
  }
  const checked: number[] = [];
  frames.forEach((fr, i) => {
    const b = basename(fr.file ?? '');
    if (!b || allowed.has(b)) checked.push(i);
  });
  // One deadline for every file's scrape (fix round 1, IMPORTANT 2): files are looked up one after
  // another, and without it each could spend two fetches × five hops × a fresh 5 s timer.
  const deadline = scrape ? AbortSignal.timeout(budgetMs) : null;
  const notReached = new Set<string>();
  const resolved = await symbolicateException(
    checked.map((i) => frames[i]!),
    `${workspaceId}:${release ?? ''}`,
    async (file) => {
      if (release) {
        const uploaded = await uploadedSourceMap(driver, workspaceId, release, file);
        if (uploaded) return uploaded;
      }
      // `undefined` = "not looked up": never cached as a miss, so the next read looks again.
      if (!scrape || !deadline) return undefined;
      const url = urlOf.get(file);
      if (!url) return null;
      if (deadline.aborted) { notReached.add(file); return undefined; }
      const found = await fetchPublicSourceMap(url, siteHosts, { ...scrape, signal: deadline });
      if (found.ok) return found.map;
      if (deadline.aborted) { notReached.add(file); return undefined; }
      return null;
    },
    NO_SOURCE_MAP_REASON,
  );
  const out = markUnsymbolicated(frames, NOT_CHECKED_REASON);
  checked.forEach((i, k) => {
    if (!notReached.has(basename(frames[i]!.file ?? ''))) out[i] = resolved[k]!;
  });
  return out;
}

/**
 * The frame a person fixing it opens: the original position where a map resolved one, the raw frame otherwise.
 * With the source lines the page shows around it, numbered and the failing line marked › (error-detail
 * redesign, change 10), so the write-up matches the screen. fix-brief.ts scrubs and fences them.
 */
function briefFrame(fr: SymFrame): OwnerFrame & { source?: string[] } {
  if (!fr.orig) return { fn: fr.fn, file: fr.file, line: fr.line, in_app: fr.in_app };
  const ctx = fr.orig.context;
  const source = ctx && Array.isArray(ctx.lines)
    ? ctx.lines.map((text, i) => `${ctx.start + i}${ctx.start + i === fr.orig!.line ? ' ›' : ''} ${text}`)
    : undefined;
  return { fn: fr.orig.name ?? fr.fn, file: fr.orig.source, line: fr.orig.line, in_app: fr.in_app, ...(source ? { source } : {}) };
}

export async function composeIssueDetail(
  driver: PgDriver, workspaceId: string, fingerprint: string, opts: ComposeOptions,
): Promise<IssueDetail | null> {
  const issue = await readIssue(driver, workspaceId, fingerprint, opts.nowMs);
  if (!issue) return null;
  const [activity, counts, raw, markers, site, fixProposal] = await Promise.all([
    readActivity(driver, workspaceId, fingerprint),
    readCounts(driver, workspaceId, fingerprint, issue.kind, opts.nowMs, opts.window ?? null, opts.zone ?? null),
    readLatestRaw(driver, workspaceId, fingerprint, issue.lastSeen),
    listChangeMarkers(driver, workspaceId, MARKER_LIMIT),
    driver.query<{ site_url: string | null }>(`SELECT site_url FROM workspaces WHERE id = $1`, [workspaceId]),
    readFixProposal(driver, workspaceId, fingerprint),
  ]);
  const siteHosts = siteHostsFor(site[0]?.site_url);

  let latestEvent: LatestEvent | null = null;
  let rawBreadcrumbs: Array<{ at: string; kind: string; text: string }> | null = null;
  if (raw) {
    const p = record(raw.properties) ?? {};
    const exception = raw.event_key === 'exception';
    const release = text(p.release, 200);
    rawBreadcrumbs = breadcrumbsOf(p, Date.parse(raw.occurred_at));
    latestEvent = {
      occurredAt: raw.occurred_at,
      ...placeOf(raw),
      release,
      url: exception ? null : text(p.url, 2000),
      requestStatus: exception ? null : num(p.status),
      frames: await symbolicateStack(
        driver, workspaceId, framesOf(p), release, siteHosts, opts.scrape, opts.scrapeBudgetMs ?? SCRAPE_BUDGET_MS,
      ),
      // Filled from the brief below: the room shows the same scrubbed, capped trail the brief carries.
      breadcrumbs: [],
    };
  }

  const brief = buildFixBrief({
    issue: {
      fingerprint: issue.fingerprint, kind: issue.kind, owner: issue.owner, ownerSource: issue.ownerSource, title: issue.title,
      culprit: issue.culprit, status: issue.status, firstSeen: issue.firstSeen, lastSeen: issue.lastSeen,
    },
    latestEvent: {
      frames: latestEvent ? latestEvent.frames.map(briefFrame) : null,
      breadcrumbs: rawBreadcrumbs,
      url: latestEvent?.page ?? null,
      browser: latestEvent?.browser ?? null,
    },
    counts: { value: counts.value, unit: counts.unit, sessions: counts.sessions, people: counts.people, window: counts.window, pages: counts.pages },
    // No platform is stored anywhere a read can reach; the brief says nothing rather than guess one.
    platform: null,
  });
  if (latestEvent) latestEvent.breadcrumbs = brief.breadcrumbs;
  // CVL-399: the site's own stack, but no map placed any frame of it — we can see the file, not the exact spot.
  const howSure = issue.howSure === 'exact_spot' && issue.kind === 'exception' && latestEvent !== null
    && latestEvent.frames.length > 0 && !latestEvent.frames.some((fr) => fr.orig) ? 'file_only' : issue.howSure;

  return {
    issue: { ...issue, howSure },
    activity,
    latestEvent,
    counts,
    brief,
    renderings: { aiShort: renderAiShort(brief), aiFull: renderAiFull(brief), ticket: renderTicket(brief), appMaker: renderAppMaker(brief) },
    changeMarkers: markers.filter((m) => Date.parse(m.marked_at) >= Date.parse(counts.from)),
    siteHosts,
    fixProposal,
  };
}

export type IssueRefResult =
  | { ok: true; fingerprint: string }
  | { ok: false; reason: 'missing' | 'bad_ref' | 'not_found' | 'ambiguous' };

/**
 * An issue by fingerprint, or by its short ref `CVL-E` + the first 8 hex (Ruling R3) — the ref every
 * rendering prints, so the ref is what an agent handed a brief will send back. Two issues sharing the
 * 8 hex are refused as ambiguous rather than guessed between.
 */
export async function resolveIssueRef(
  driver: PgDriver, workspaceId: string, args: { ref?: unknown; fingerprint?: unknown },
): Promise<IssueRefResult> {
  const fingerprint = typeof args.fingerprint === 'string' ? args.fingerprint.trim() : '';
  if (fingerprint !== '') {
    if (fingerprint.length > MAX_FINGERPRINT) return { ok: false, reason: 'not_found' };
    const rows = await driver.query<{ fingerprint: string }>(
      `SELECT fingerprint FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`, [workspaceId, fingerprint],
    );
    return rows[0] ? { ok: true, fingerprint: rows[0].fingerprint } : { ok: false, reason: 'not_found' };
  }
  const ref = typeof args.ref === 'string' ? args.ref.trim() : '';
  if (ref === '') return { ok: false, reason: 'missing' };
  const m = REF_RE.exec(ref);
  if (!m) return { ok: false, reason: 'bad_ref' };
  const rows = await driver.query<{ fingerprint: string }>(
    `SELECT fingerprint FROM issue_groups WHERE workspace_id = $1 AND lower(left(fingerprint, 8)) = $2 ORDER BY fingerprint LIMIT 2`,
    [workspaceId, m[1]!.toLowerCase()],
  );
  if (rows.length === 0) return { ok: false, reason: 'not_found' };
  if (rows.length > 1) return { ok: false, reason: 'ambiguous' };
  return { ok: true, fingerprint: rows[0]!.fingerprint };
}
