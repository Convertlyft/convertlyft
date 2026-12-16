import { ATTRIBUTION_MIGRATION_VERSION } from './migrate';
import { OCCURRED_AT_MAX_BEHIND_MS } from './ingest-caps';
import type { PgDriver } from './driver';

/**
 * Analytics read queries (report + drill-down). Plain async Postgres over a
 * PgDriver; ConvertlyftDb exposes thin delegating methods.
 *
 * Shared rules: mapped events only (stage_id NOT NULL), internal traffic
 * excluded unless includeInternal, window compares occurred_at (and received_at, windowFilters), optional
 * exact (case-insensitive) utm_source/utm_campaign filters — events lacking
 * the property never match an active filter. Stage order is NOT enforced.
 */

export interface AnalyticsWindow {
  from: string | null;
  to: string | null;
  includeInternal: boolean;
  source?: string | null;
  campaign?: string | null;
  /** S3: 'first' substitutes the visitor's stored first_touch UTM for the
   *  filter compare (falling back to the event's own UTM when none stored);
   *  'last'/absent keeps event-level (session-entry-backfilled) semantics. */
  attribution?: 'first' | 'last' | null;
}

/** Arg order matches windowFilters(alias, start) with start = leading + 1.
 *  Exported for reports.ts (S4) so the dashboard sections and the funnel
 *  report can never drift on what a filter means. */
export function windowArgs(opts: AnalyticsWindow): Array<string | number | null> {
  return [
    opts.includeInternal ? 1 : 0,
    opts.from,
    opts.to,
    opts.source ?? null,
    opts.campaign ?? null,
  ];
}

/** UTM source/campaign predicates at $start (source) and $start+1 (campaign).
 *  First-touch mode compares the visitor's stored snapshot, falling back to
 *  the event's own UTM for visitors with no first_touch (surfaced separately
 *  via stageFallbackCounts — never silently blended without a count). */
function utmFilters(alias: string, start: number, opts?: Pick<AnalyticsWindow, 'attribution'>): string {
  if (opts?.attribution === 'first') {
    // Last-touch fallback applies ONLY to visitors with NO snapshot at all
    // (the population stageFallbackCounts surfaces). A snapshot that merely
    // lacks the key means the first touch was direct/organic — it must NOT
    // match a campaign filter, or first-touch mode silently degrades to
    // last-touch for exactly the visitors it exists to reclassify.
    const ft = (key: string) =>
      `(SELECT CASE WHEN v.first_touch IS NULL THEN ${alias}.${key} ELSE v.first_touch->>'${key}' END FROM visitors v WHERE v.id = ${alias}.visitor_id)`;
    return `
  AND ($${start}::text IS NULL OR LOWER(${ft('utm_source')}) = $${start}::text)
  AND ($${start + 1}::text IS NULL OR LOWER(${ft('utm_campaign')}) = $${start + 1}::text)`;
  }
  return `
  AND ($${start}::text IS NULL OR LOWER(${alias}.utm_source) = $${start}::text)
  AND ($${start + 1}::text IS NULL OR LOWER(${alias}.utm_campaign) = $${start + 1}::text)`;
}

/** Days after a window's end an event of the window can still be received: ingest's occurred_at floor, plus a day. */
const RECEIVED_AFTER_DAYS = OCCURRED_AT_MAX_BEHIND_MS / 86_400_000 + 1;

/** Full scope predicates (internal flag, window, UTM) at $start..$start+4, on an events_v2 alias.
 *  All params are explicitly cast — pglite cannot infer untyped NULLs.
 *  Exported for reports.ts (S4) — see windowArgs.
 *
 *  CVL-637, then CVL-863 C1 for every caller: a received_at twin of each occurred_at bound. events_v2 is partitioned
 *  on received_at, so on occurred_at alone every retained month is read; with the twins the months outside the window
 *  are pruned. Both are lossless. Ingest clamps occurred_at to [received_at - 30 days, received_at + 5 minutes]
 *  (ingest-caps.ts OCCURRED_AT_MAX_BEHIND_MS, OCCURRED_AT_MAX_AHEAD_MS), so every event of the window was received
 *  between a day before it and RECEIVED_AFTER_DAYS after it (a day of slack each side). A past window reads its month
 *  and the next. ponytail: the day before holds only while OCCURRED_AT_MAX_AHEAD_MS is under a day (a test pins it). */
export function windowFilters(alias: string, start: number, opts?: Pick<AnalyticsWindow, 'attribution'>): string {
  return `
  AND ($${start}::int = 1 OR ${alias}.is_internal = false)
  AND ($${start + 1}::timestamptz IS NULL OR ${alias}.occurred_at >= $${start + 1}::timestamptz)
  AND ($${start + 2}::timestamptz IS NULL OR ${alias}.occurred_at <= $${start + 2}::timestamptz)
  AND ($${start + 1}::timestamptz IS NULL OR ${alias}.received_at >= $${start + 1}::timestamptz - interval '1 day')
  AND ($${start + 2}::timestamptz IS NULL OR ${alias}.received_at <= $${start + 2}::timestamptz + interval '${RECEIVED_AFTER_DAYS} days')
  ${utmFilters(alias, start + 3, opts)}`;
}

/**
 * CVL-521 (owner 10-27, keeping the 10-17 ruling CVL-340): `(path, n)` rows, one view of each entry page for every
 * visit whose page view was lost, in windowFilters' scope at $start..$start+4 (the visit's start and its entry UTM).
 * The same visits apps/web/lost-views-sql.mjs counts for Pages; held equal by apps/web/tests/lost-views-agree.test.ts.
 */
export function lostViewsSql(start: number): string {
  return `SELECT path, 1 AS n FROM (${lostVisitsSql(start)}) lv`;
}

/** The same visits as `(session_id, path, converted)`: the visit, its entry page and whether it reached the goal. */
export function lostVisitsSql(start: number): string {
  return `SELECT s.session_id, s.entry_path AS path, s.converted FROM sessions s
   WHERE s.workspace_id = $1 AND s.is_visit AND NOT s.had_pageview AND NOT s.likely_bot AND s.entry_path IS NOT NULL
     AND s.entry_path NOT LIKE '/checkouts/%'
     AND ($${start}::int = 1 OR s.is_internal = false)
     AND ($${start + 1}::timestamptz IS NULL OR s.started_at >= $${start + 1}::timestamptz)
     AND ($${start + 2}::timestamptz IS NULL OR s.started_at <= $${start + 2}::timestamptz)
     AND ($${start + 3}::text IS NULL OR LOWER(s.entry_utm_source) = $${start + 3}::text)
     AND ($${start + 4}::text IS NULL OR LOWER(s.entry_utm_campaign) = $${start + 4}::text)`;
}

/** Render occurred_at as canonical UTC ISO text (drivers return timestamptz
 *  as Date objects; route code does string ops on this field). */
const OCC = `to_char(%ALIAS%.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
function occ(alias: string): string {
  return OCC.replace('%ALIAS%', alias);
}

/** Per stage, COUNT(DISTINCT visitor_id) — the exact conversion input.
 *  CVL-631: every funnel read below names the workspace as well as the funnel; on funnel_id alone no
 *  workspace-leading index applied (one call read 465k blocks; a 30-day funnel report timed out). */
export async function stageVisitorCounts(
  db: PgDriver,
  workspaceId: string,
  funnelId: string,
  opts: AnalyticsWindow,
): Promise<Map<string, number>> {
  const rows = await db.query<{ stage_id: string; visitors: number }>(
    `SELECT stage_id, COUNT(DISTINCT visitor_id)::int AS visitors
     FROM events_v2 e
     WHERE e.workspace_id = $1 AND e.funnel_id = $2
       AND e.stage_id IS NOT NULL
       ${windowFilters('e', 3, opts)}
     GROUP BY stage_id`,
    [workspaceId, funnelId, ...windowArgs(opts)],
  );
  return new Map(rows.map((r) => [r.stage_id, r.visitors]));
}

export interface StageEventRow {
  visitor_id: string;
  event_key: string;
  occurred_at: string;
  utm_source: string | null;
  referrer: string | null;
  referring_path: string | null;
}

/** Raw per-event rows for one stage's drill-down; aggregation in the route. */
export async function stageEventRows(
  db: PgDriver,
  workspaceId: string,
  funnelId: string,
  stageId: string,
  opts: AnalyticsWindow,
): Promise<StageEventRow[]> {
  return db.query<StageEventRow>(
    `SELECT e.visitor_id, e.event_key, ${occ('e')} AS occurred_at,
            e.utm_source,
            e.properties->>'referrer' AS referrer,
            e.referring_path
     FROM events_v2 e
     WHERE e.workspace_id = $1 AND e.funnel_id = $2
       AND e.stage_id = $3
       ${windowFilters('e', 4, opts)}`,
    [workspaceId, funnelId, stageId, ...windowArgs(opts)],
  );
}

/**
 * Revenue per stage: SUM of numeric properties.revenue (event-level sum,
 * NOT per-visitor). Stages with no revenue-bearing events are absent;
 * revenue-less events contribute 0 by not matching the jsonb_typeof filter.
 */
export async function stageRevenueSums(
  db: PgDriver,
  workspaceId: string,
  funnelId: string,
  opts: AnalyticsWindow,
): Promise<Map<string, number>> {
  const rows = await db.query<{ stage_id: string; revenue: number }>(
    `SELECT stage_id, SUM((e.properties->>'revenue')::double precision)::float8 AS revenue
     FROM events_v2 e
     WHERE e.workspace_id = $1 AND e.funnel_id = $2
       AND e.stage_id IS NOT NULL
       AND jsonb_typeof(e.properties->'revenue') = 'number'
       ${windowFilters('e', 3, opts)}
     GROUP BY stage_id`,
    [workspaceId, funnelId, ...windowArgs(opts)],
  );
  return new Map(rows.map((r) => [r.stage_id, r.revenue]));
}

/**
 * Abandonment input: unique visitors at the intent stage, and the subset of
 * those ALSO at the purchase stage (same window/internal/filter rules).
 */
export async function intentPurchaseVisitorCounts(
  db: PgDriver,
  workspaceId: string,
  funnelId: string,
  intentStageId: string,
  purchaseStageId: string,
  opts: AnalyticsWindow,
): Promise<{ intentVisitors: number; purchasedVisitors: number }> {
  const args = windowArgs(opts);
  const intent = await db.query<{ n: number }>(
    `SELECT COUNT(DISTINCT e.visitor_id)::int AS n
     FROM events_v2 e
     WHERE e.workspace_id = $1 AND e.funnel_id = $2 AND e.stage_id = $3
       ${windowFilters('e', 4, opts)}`,
    [workspaceId, funnelId, intentStageId, ...args],
  );
  const purchased = await db.query<{ n: number }>(
    `SELECT COUNT(DISTINCT e.visitor_id)::int AS n
     FROM events_v2 e
     WHERE e.workspace_id = $1 AND e.funnel_id = $2 AND e.stage_id = $3
       ${windowFilters('e', 4, opts)}
       AND e.visitor_id IN (
         SELECT p.visitor_id FROM events_v2 p
         WHERE p.workspace_id = $1 AND p.funnel_id = $2 AND p.stage_id = $9
           ${windowFilters('p', 10, opts)}
       )`,
    [workspaceId, funnelId, intentStageId, ...args, purchaseStageId, ...args],
  );
  return { intentVisitors: intent[0]!.n, purchasedVisitors: purchased[0]!.n };
}

/**
 * S7 loyalty metrics: in-window purchase-stage events for IDENTIFIED
 * visitors (canonical rows with identified_email), oldest-first per visitor.
 */
export async function purchaseTimestampsByVisitor(
  db: PgDriver,
  workspaceId: string,
  funnelId: string,
  purchaseStageId: string,
  opts: AnalyticsWindow,
): Promise<Map<string, string[]>> {
  const rows = await db.query<{ visitor_id: string; occurred_at: string }>(
    `SELECT e.visitor_id, ${occ('e')} AS occurred_at
     FROM events_v2 e
     JOIN visitors v ON v.id = e.visitor_id AND v.identified_email IS NOT NULL
     WHERE e.workspace_id = $1 AND e.funnel_id = $2
       AND e.stage_id = $3
       ${windowFilters('e', 4, opts)}
     ORDER BY e.visitor_id ASC, e.occurred_at ASC, e.event_id ASC`,
    [workspaceId, funnelId, purchaseStageId, ...windowArgs(opts)],
  );
  const map = new Map<string, string[]>();
  for (const row of rows) {
    let list = map.get(row.visitor_id);
    if (!list) map.set(row.visitor_id, (list = []));
    list.push(row.occurred_at);
  }
  return map;
}

/**
 * S7 loyalty stage qualification: unique visitors with >=1 in-window,
 * non-internal loyalty-stage event whose identity has a NON-INTERNAL
 * purchase-stage event with occurred_at <= the loyalty event's (the purchase
 * itself may fall outside the window, but MUST match active filters).
 */
export async function qualifiedLoyaltyVisitorCount(
  db: PgDriver,
  workspaceId: string,
  funnelId: string,
  loyaltyStageId: string,
  purchaseStageId: string,
  opts: AnalyticsWindow,
): Promise<number> {
  const source = opts.source ?? null;
  const campaign = opts.campaign ?? null;
  const row = await db.query<{ n: number }>(
    `SELECT COUNT(DISTINCT l.visitor_id)::int AS n
     FROM events_v2 l
     WHERE l.workspace_id = $1 AND l.funnel_id = $2
       AND l.stage_id = $3
       ${windowFilters('l', 4, opts)}
       AND EXISTS (
         SELECT 1 FROM events_v2 p
         WHERE p.workspace_id = l.workspace_id AND p.funnel_id = l.funnel_id
           AND p.stage_id = $9
           AND p.visitor_id = l.visitor_id
           AND p.is_internal = false
           AND p.occurred_at <= l.occurred_at
           ${utmFilters('p', 10, opts)}
       )`,
    [
      workspaceId,
      funnelId,
      loyaltyStageId,
      ...windowArgs(opts),
      purchaseStageId,
      source,
      campaign,
    ],
  );
  return row[0]!.n;
}

/**
 * S4: ordered funnel — per-visitor stage sequence with a whole-journey
 * window. Chained CTEs: stage 0's earliest in-scope occurrence anchors the
 * journey; each later stage needs an occurrence strictly AFTER the previous
 * stage's qualifying occurrence and within windowDays of the anchor. The
 * earliest occurrence satisfying the constraint qualifies; repeats are
 * ignored. Guaranteed <= the unordered counts under identical filters.
 */
export async function orderedStageVisitorCounts(
  db: PgDriver,
  workspaceId: string,
  funnelId: string,
  stageIds: string[],
  windowDays: number,
  opts: AnalyticsWindow,
): Promise<Map<string, number>> {
  if (stageIds.length === 0) return new Map();
  const params: Array<string | number | null> = [workspaceId, funnelId, windowDays];
  const ctes: string[] = [];
  for (let i = 0; i < stageIds.length; i++) {
    const base = params.length + 1;
    params.push(stageIds[i]!, ...windowArgs(opts));
    if (i === 0) {
      ctes.push(`s0 AS (
        SELECT e.visitor_id, MIN(e.occurred_at) AS t, MIN(e.occurred_at) AS anchor
        FROM events_v2 e
        WHERE e.workspace_id = $1 AND e.funnel_id = $2 AND e.stage_id = $${base}
          ${windowFilters('e', base + 1, opts)}
        GROUP BY e.visitor_id)`);
    } else {
      ctes.push(`s${i} AS (
        SELECT e.visitor_id, MIN(e.occurred_at) AS t, p.anchor
        FROM events_v2 e
        JOIN s${i - 1} p ON p.visitor_id = e.visitor_id
        WHERE e.workspace_id = $1 AND e.funnel_id = $2 AND e.stage_id = $${base}
          AND e.occurred_at > p.t
          AND e.occurred_at <= p.anchor + make_interval(days => $3::int)
          ${windowFilters('e', base + 1, opts)}
        GROUP BY e.visitor_id, p.anchor)`);
    }
  }
  const counts = stageIds
    .map((_, i) => `SELECT ${i}::int AS idx, COUNT(*)::int AS visitors FROM s${i}`)
    .join(' UNION ALL ');
  const rows = await db.query<{ idx: number; visitors: number }>(
    `WITH ${ctes.join(', ')} ${counts}`,
    params,
  );
  return new Map(rows.map((r) => [stageIds[r.idx]!, r.visitors]));
}

/**
 * S3: per-stage count of visitors credited via last-touch FALLBACK in
 * attribution=first mode (no stored first_touch). Same scope predicates as
 * stageVisitorCounts so the fallback share of each stage count is exact.
 */
export async function stageFallbackCounts(
  db: PgDriver,
  workspaceId: string,
  funnelId: string,
  opts: AnalyticsWindow,
): Promise<Map<string, number>> {
  const rows = await db.query<{ stage_id: string; fallback: number }>(
    `SELECT stage_id, COUNT(DISTINCT e.visitor_id)::int AS fallback
     FROM events_v2 e
     WHERE e.workspace_id = $1 AND e.funnel_id = $2
       AND e.stage_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM visitors v WHERE v.id = e.visitor_id AND v.first_touch IS NOT NULL)
       ${windowFilters('e', 3, opts)}
     GROUP BY stage_id`,
    [workspaceId, funnelId, ...windowArgs(opts)],
  );
  return new Map(rows.map((r) => [r.stage_id, r.fallback]));
}

/**
 * S1: the attribution epoch — when session-level UTM attribution went live
 * (the 0019 migration's applied_at). Report consumers use it to mark the
 * pre-attribution range in trends; campaign-filtered counts before it are
 * undercounted by design (forward-only, no historical backfill).
 */
export async function attributionSince(db: PgDriver): Promise<string | null> {
  const rows = await db.query<{ applied_at: string }>(
    `SELECT to_char(applied_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS applied_at
     FROM schema_migrations WHERE version = $1`,
    [ATTRIBUTION_MIGRATION_VERSION],
  );
  return rows[0]?.applied_at ?? null;
}

/**
 * CVL-336 B1: the commerce data floor — the first moment this workspace has
 * [removed when published: a note that named a real site or a private business detail]
 * first add_to_cart landed (the web pixel wired 2026-08-15; the click tier
 * had captured nothing), so every conversion figure computed over a window
 * starting earlier silently mixes measured days with unmeasured ones. The
 * report declares the floor; backfill is impossible — the events were never
 * captured anywhere we may read. Null = no commerce event has ever landed.
 */
export async function commerceSince(db: PgDriver, workspaceId: string): Promise<string | null> {
  const rows = await db.query<{ first: string }>(
    `SELECT to_char(MIN(occurred_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS first
     FROM events_v2
     WHERE workspace_id = $1 AND event_key IN (${COMMERCE_KEYS})`,
    [workspaceId],
  );
  // CVL-582 S17c GATE 7b: a dropped (archived) month's commerce left events_v2; the daily rollups keep its days, so the
  // floor stays the site's first commerce day ever rather than moving up to the first live one.
  const [reg] = await db.query<{ ok: boolean }>(`SELECT to_regclass('public.events_archive_months') IS NOT NULL AS ok`, []);
  const [cold] = !reg?.ok ? [] : await db.query<{ first: string | null }>(
    `SELECT to_char(MIN(d.day), 'YYYY-MM-DD"T00:00:00Z"') AS first FROM rollup_daily_events d
       JOIN events_archive_months m ON m.workspace_id = d.workspace_id AND m.state = 'dropped'
        AND d.day >= m.month AND d.day < (m.month + interval '1 month')::date
      WHERE d.workspace_id = $1 AND d.event_key IN (${COMMERCE_KEYS})`,
    [workspaceId],
  );
  const firsts = [rows[0]?.first, cold?.first].filter((f): f is string => typeof f === 'string');
  return firsts.length ? firsts.sort()[0]! : null;
}
const COMMERCE_KEYS = `'add_to_cart', 'checkout', 'checkout_start', 'purchase', 'payment_info'`;

export interface FilterValue {
  value: string;
  visitors: number;
}

/**
 * S9: distinct utm_source / utm_campaign values among the funnel's mapped,
 * non-internal events, each with its unique-visitor count (values lowercased
 * to match the case-insensitive filter compare), most-used first, cap 50.
 */
export async function filterValues(
  db: PgDriver,
  workspaceId: string,
  funnelId: string,
  /** CVL-582 S17c GATE 7b (review of #2035): counts from here when the site has an archived month (archivedSince); null: all time. */
  since: string | null = null,
): Promise<{ sources: FilterValue[]; campaigns: FilterValue[] }> {
  // The floor is twin-bound, as the funnel reads are: occurred on or after it, and received no earlier than a day before
  // it (an event that happened in a dropped month and arrived after it is not counted beside "Counts from … on").
  const query = (property: 'utm_source' | 'utm_campaign') => `
    SELECT LOWER(e.${property}) AS value,
           COUNT(DISTINCT e.visitor_id)::int AS visitors
    FROM events_v2 e
    WHERE e.workspace_id = $1 AND e.funnel_id = $2
      AND e.stage_id IS NOT NULL
      AND e.is_internal = false
      AND e.${property} IS NOT NULL
      AND ($3::timestamptz IS NULL OR (e.occurred_at >= $3::timestamptz AND e.received_at >= $3::timestamptz - interval '1 day'))
    GROUP BY value
    ORDER BY visitors DESC, value ASC
    LIMIT 50`;
  return {
    sources: await db.query<FilterValue>(query('utm_source'), [workspaceId, funnelId, since]),
    campaigns: await db.query<FilterValue>(query('utm_campaign'), [workspaceId, funnelId, since]),
  };
}
