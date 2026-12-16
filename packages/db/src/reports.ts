import { windowArgs, windowFilters, type AnalyticsWindow } from './analytics';
import type { PgDriver } from './driver';
import { VITALS_PERCENTILE, vitalSampleFilter, vitalSampleValue } from './vitals';
import { visitEventSql } from './sessions-issues';
import { SESSION_DERIVED, SESSION_FIELDS, refuseArchived } from '../../../apps/web/kpi-sql.mjs';

/**
 * CVL-67 / S4 — read queries behind the adaptive KPI header and the
 * Attribution (Paid media) section.
 *
 * Backing store: the raw `events_v2` partitions, NOT the 0016 rollup MVs.
 * `rollup_daily_events` is keyed (workspace, day, event_key) and
 * `rollup_daily_stage_visitors` (workspace, funnel, stage, day) — neither
 * carries a utm_source / utm_campaign column, so reading them would make the
 * shipped filter bar's Source and Campaign controls silently no-op. The PRD
 * forbids exactly that (A1, panel-v2 H4), so both sections read events_v2,
 * whose promoted hot columns (utm_source, utm_campaign, channel_type,
 * country, device_type, is_internal) cover every dimension they need. Volume
 * today is in the hundreds of rows per workspace; swap in an MV only when one
 * exists that carries these dimensions.
 *
 * Scope predicates are the funnel report's (windowFilters/windowArgs) so a
 * filter cannot mean one thing on the funnel and another on the KPI row.
 */

export interface KpiTotals {
  visitors: number;
  sessions: number;
  /** Sessions with >=1 Purchase-stage event — the conversion% numerator. */
  converted_sessions: number;
  /**
   * Sessions with >=1 error event — the crash-free% complement, and the ONLY
   * error population the KPI header may read. A raw exception count would
   * include the session-less server-path errors this rate cannot see, which
   * is how a 100% crash-free tile once shipped over a real error.
   */
  errored_sessions: number;
  /** CVL-340: sessions of background events only (an error, say) — not visits, never folded into Direct.
   *  CVL-1035: null when kpi-sql.mjs read it on its own and it ran out of time. */
  not_a_visit_sessions: number | null;
  /** CVL-921 S11: visits left out as likely bots (never in `sessions`), said beside the visits. Null as above. */
  likely_bot_visits: number | null;
  /** CVL-1035: visitors are the rollups' sketch estimate (kpi-sql.mjs), not a count. */
  visitors_estimated?: boolean;
  /** Median engaged_ms per session; null when nothing reported engagement. */
  engaged_ms_median: number | null;
  lcp_p75_ms: number | null;
  lcp_samples: number;
  /** Purchase-stage events in range — separates "no purchases" from
   *  "purchases that never carried a valid amount + currency". */
  purchase_events: number;
}

interface KpiRow {
  visitors: number;
  sessions: number;
  not_a_visit_sessions: number;
  likely_bot_visits: number;
  converted_sessions: number;
  errored_sessions: number;
  purchase_events: number;
  engaged_ms_median: number | null;
  lcp_p75_ms: number | null;
  lcp_samples: number;
}

function roundOrNull(value: number | null | undefined): number | null {
  return value === null || value === undefined ? null : Math.round(value);
}

/**
 * The KPI header's raw inputs for any window: a source or campaign filter, a part day, internal traffic.
 *
 * CVL-388 QA-072: ONE visit. The visit figures (visitors, visits, converted, crashed, engaged median) are
 * kpi-sql.mjs's SESSION_FIELDS, the read Home and cvl_kpi's whole-day path make: the sessions that STARTED in the
 * window (part days are timestamp bounds on started_at), Home's VISIT (likely bots left out). A source or
 * campaign filter matches the session's entry UTM (the UTM ingest backfills onto its events), or with
 * attribution 'first' the visitor's first touch, falling back to the entry UTM when none is stored (utmFilters'
 * rule). This read once derived visits from events with likely bots counted; cvl_kpi, cvl_explain and the
 * crash-free rate disagreed with Home by the bots.
 *
 * The event figures stay event figures: purchase events and the LCP p75 of the events in the window under the
 * same filters. `purchaseStageId` null counts no purchase events.
 */
export async function kpiTotals(
  db: PgDriver,
  workspaceId: string,
  purchaseStageId: string | null,
  opts: AnalyticsWindow,
): Promise<KpiTotals> {
  // CVL-582 S17c (review #1836): cvl_kpi's fallback for a part day or a source/campaign filter reads raw: over a dropped
  // month it refuses (ArchivedWindow) rather than count it as zero.
  await refuseArchived((sql, params) => db.query<Record<string, unknown>>(sql, params), workspaceId, opts.from, opts.to);
  const entry = (key: 'utm_source' | 'utm_campaign') => opts.attribution === 'first'
    ? `(select case when v.first_touch is null then s.entry_${key} else v.first_touch->>'${key}' end from visitors v where v.id = s.visitor_id)`
    : `s.entry_${key}`;
  const rows = await db.query<KpiRow>(
    `WITH s AS MATERIALIZED (
       SELECT s.visitor_id, s.is_visit, s.likely_bot, s.converted, s.crashed, s.engaged_ms, ${SESSION_DERIVED}
       FROM sessions s
       WHERE s.workspace_id = $1
         AND ($3::int = 1 OR s.is_internal = false)
         AND ($4::timestamptz IS NULL OR s.started_at >= $4::timestamptz)
         AND ($5::timestamptz IS NULL OR s.started_at <= $5::timestamptz)
         AND ($6::text IS NULL OR LOWER(${entry('utm_source')}) = $6::text)
         AND ($7::text IS NULL OR LOWER(${entry('utm_campaign')}) = $7::text)
     ),
     scoped AS (
       SELECT e.stage_id, e.event_key, e.properties
       FROM events_v2 e
       WHERE e.workspace_id = $1
         -- CVL-307: \`bot_filtered\` is the tracker REPORTING a drop, not an event of the site.
         AND e.event_key <> 'bot_filtered'
         AND (e.stage_id = $2::uuid OR e.event_key = 'web_vitals')
         ${windowFilters('e', 3, opts)}
     ),
     lcp AS (
       -- S7: the sample predicate, the cast and the percentile all come from
       -- vitals.ts, so this tile and the Performance section's per-path table
       -- can never disagree about what an LCP p75 is.
       SELECT ${vitalSampleValue('e', 'lcp')} AS ms
       FROM scoped e
       WHERE ${vitalSampleFilter('e', 'lcp')}
     )
     SELECT ${SESSION_FIELDS},
       (SELECT COUNT(*) FILTER (WHERE stage_id = $2::uuid)::int FROM scoped) AS purchase_events,
       (SELECT percentile_cont(${VITALS_PERCENTILE}) WITHIN GROUP (ORDER BY ms) FROM lcp) AS lcp_p75_ms,
       (SELECT COUNT(*)::int FROM lcp) AS lcp_samples`,
    [workspaceId, purchaseStageId, ...windowArgs(opts)],
  );
  const row = rows[0]!;
  return {
    ...row,
    engaged_ms_median: roundOrNull(row.engaged_ms_median),
    lcp_p75_ms: roundOrNull(row.lcp_p75_ms),
  };
}

/**
 * THIS WORKSPACE'S DATA FLOOR — the first event it ever received, or null when
 * none ever has.
 *
 * The one signal no reader in this repo published, and the reason it is needed
 * is a sentence a live Q&A produced on 2026-08-25: asked about 1–31 July, a
 * workspace whose first event ever landed on 8 August reported "people and
 * visits as 0 and 0". Every count above is a count over a window, and a window
 * that predates the floor returns zero for the same reason an empty room is
 * quiet. Without the floor the two are indistinguishable, and the honest
 * sentence — "we have nothing before 8 August" — cannot be written.
 *
 * NOT `workspaces.data_floor`, which is a different fact: that column is the
 * first day path/channel enrichment was fully populated (see `seo.ts`), and it
 * says nothing about when this site started sending.
 *
 * Counted on the SAME population the KPI figures are counted on — internal
 * traffic and the `bot_filtered` sentinel excluded — so the floor cannot
 * disagree with the numbers it qualifies. A `MIN` over the partition key's
 * companion column, so it costs an index read rather than a scan.
 */
export async function firstEventAt(db: PgDriver, workspaceId: string): Promise<string | null> {
  const rows = await db.query<{ first: string | null }>(
    `SELECT to_char(MIN(occurred_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS first
     FROM events_v2
     WHERE workspace_id = $1 AND NOT is_internal AND event_key <> 'bot_filtered'`,
    [workspaceId],
  );
  return rows[0]?.first ?? null;
}

export interface CurrencyAmount {
  currency: string;
  amount: number;
}

/**
 * Purchase revenue split by currency, largest first. NEVER summed across
 * currencies (PRD "Revenue": no FX conversion this phase). Only events that
 * carry BOTH a promoted `revenue` number AND a currency count — a legacy
 * currency-less revenue has no figure the KPI tile could label, so it reads
 * as "purchases without a valid amount + currency" rather than as money in an
 * unnamed unit.
 */
export async function revenueByCurrency(
  db: PgDriver,
  workspaceId: string,
  purchaseStageId: string | null,
  opts: AnalyticsWindow,
): Promise<CurrencyAmount[]> {
  if (!purchaseStageId) return [];
  return db.query<CurrencyAmount>(
    `SELECT e.properties->>'currency' AS currency,
            SUM((e.properties->>'revenue')::double precision)::float8 AS amount
     FROM events_v2 e
     WHERE e.workspace_id = $1
       AND e.stage_id = $2::uuid
       AND jsonb_typeof(e.properties->'revenue') = 'number'
       AND e.properties->>'currency' IS NOT NULL
       ${windowFilters('e', 3)}
     GROUP BY 1
     ORDER BY amount DESC, currency ASC`,
    [workspaceId, purchaseStageId, ...windowArgs(opts)],
  );
}

export type AttributionDimension = 'channel' | 'campaign' | 'country';

/** Dimension -> events_v2 hot column. A closed map, never string-interpolated
 *  from caller input. */
const DIMENSION_COLUMN: Record<AttributionDimension, string> = {
  channel: 'channel_type',
  campaign: 'utm_campaign',
  country: 'country',
};

/** Null (the unknown bucket) sorts after every named key. */
function compareKeys(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a.localeCompare(b);
}

export interface AttributionBucket {
  /** null = the "unknown" bucket (pre-enrichment rows carry no dimension). */
  key: string | null;
  sessions: number;
  conversions: number;
  revenue: CurrencyAmount[];
  /**
   * How many of `sessions` had their channel INFERRED rather than observed
   * (CVL-205). Safari ITP and in-app browsers strip the referrer and UTMs on a
   * return visit, so migration 0044 lets ingest inherit the visitor's last
   * non-direct channel within 90 days and latches `sessions.entry_inherited`.
   *
   * The mark was written on every affected row and read by nothing, while the
   * surface these buckets feed told the customer the numbers were "built from
   * your UTM tags and referrers". An inherited session carried neither. It is
   * surfaced here so the reader can state the evidence class instead of folding
   * a 90-day last-non-direct heuristic into a measured figure.
   */
  inherited_sessions: number;
}

/**
 * Sessions -> conversions -> revenue for one attribution dimension.
 *
 * A session is bucketed by the FIRST non-null value it ever reported for the
 * dimension (ingest back-fills sparse events from the session's entry
 * attribution, so this is the entry value); sessions that never carried one
 * land in the `null` bucket — the "unknown" row the 147 pre-enrichment prod
 * pageviews belong to. No backfill.
 *
 * Revenue LEFT-JOINs its session, so a purchase with no session at all (the
 * lead-gen secret-key path) lands in the same unknown bucket instead of being
 * silently dropped: every currency total here sums to the KPI tile's.
 */
export async function attributionBuckets(
  db: PgDriver,
  workspaceId: string,
  dimension: AttributionDimension,
  purchaseStageId: string | null,
  opts: AnalyticsWindow,
): Promise<AttributionBucket[]> {
  // Own keys only: the column is interpolated, and `constructor` is inherited.
  if (!Object.hasOwn(DIMENSION_COLUMN, dimension)) throw new Error(`unknown attribution dimension: ${String(dimension)}`);
  const column = DIMENSION_COLUMN[dimension];
  const args = [workspaceId, purchaseStageId, ...windowArgs(opts)];
  const cte = `scoped AS (
      SELECT e.session_id, e.stage_id, e.occurred_at, e.event_id, e.properties, e.event_key,
             e.${column} AS dim
      FROM events_v2 e
      WHERE e.workspace_id = $1
        ${windowFilters('e', 3)}
    ),
    sess AS (
      SELECT session_id,
             (array_remove(array_agg(dim ORDER BY occurred_at ASC, event_id ASC), NULL))[1] AS dim,
             bool_or(stage_id = $2::uuid) AS converted
      FROM scoped
      WHERE session_id IS NOT NULL
        -- CVL-498: a likely bot is not a visit (Home's rule); a session with no row keeps its place.
        AND NOT EXISTS (SELECT 1 FROM sessions b WHERE b.workspace_id = $1 AND b.session_id = scoped.session_id AND b.likely_bot)
      GROUP BY session_id
      -- CVL-340 Q1: only visits are counted; background-only sessions report separately.
      HAVING bool_or(${visitEventSql('scoped')})
    )`;

  // LEFT JOIN, not INNER: a session with events but no `sessions` row must keep
  // its place in the totals — it simply counts as not-inherited, which is what
  // a NULL `entry_inherited` truthfully means (nothing was inferred for it).
  const sessionRows = await db.query<{
    key: string | null;
    sessions: number;
    conversions: number;
    inherited_sessions: number;
  }>(
    `WITH ${cte}
     SELECT sess.dim AS key,
            COUNT(*)::int AS sessions,
            COUNT(*) FILTER (WHERE sess.converted)::int AS conversions,
            COUNT(*) FILTER (WHERE s.entry_inherited)::int AS inherited_sessions
     FROM sess
     LEFT JOIN sessions s
       ON s.workspace_id = $1 AND s.session_id = sess.session_id
     GROUP BY sess.dim`,
    args,
  );

  const revenueRows = await db.query<{ key: string | null; currency: string; amount: number }>(
    `WITH ${cte}
     SELECT s.dim AS key,
            e.properties->>'currency' AS currency,
            SUM((e.properties->>'revenue')::double precision)::float8 AS amount
     FROM scoped e
     LEFT JOIN sess s ON s.session_id = e.session_id
     WHERE e.stage_id = $2::uuid
       AND jsonb_typeof(e.properties->'revenue') = 'number'
       AND e.properties->>'currency' IS NOT NULL
     GROUP BY 1, 2`,
    args,
  );

  const buckets = new Map<string, AttributionBucket>();
  const slot = (key: string | null): AttributionBucket => {
    // Prefixed so a stored value that literally reads "unknown" keeps its
    // own bucket, separate from the genuinely-unattributed one.
    const id = key === null ? 'unknown' : 'key:' + key;
    let bucket = buckets.get(id);
    if (!bucket)
      buckets.set(
        id,
        (bucket = { key, sessions: 0, conversions: 0, revenue: [], inherited_sessions: 0 }),
      );
    return bucket;
  };
  for (const row of sessionRows) {
    const bucket = slot(row.key);
    bucket.sessions = row.sessions;
    bucket.conversions = row.conversions;
    bucket.inherited_sessions = row.inherited_sessions;
  }
  for (const row of revenueRows) {
    slot(row.key).revenue.push({ currency: row.currency, amount: row.amount });
  }
  for (const bucket of buckets.values()) {
    bucket.revenue.sort((a, b) => b.amount - a.amount || a.currency.localeCompare(b.currency));
  }
  // Busiest first; the unknown bucket sinks to the bottom on ties.
  return [...buckets.values()].sort(
    (a, b) =>
      b.sessions - a.sessions ||
      b.conversions - a.conversions ||
      compareKeys(a.key, b.key),
  );
}

/**
 * CVL-340 Story 5: sessions in the window made only of background events (an error, a vital) —
 * not visits. Every surface that counts visits reports this beside them, never folded into Direct.
 *
 * CVA-24 (CVL-388): read from `sessions` (is_visit, the same visitEventSql rule the writer latches; QA-072's
 * [removed when published: a note that named a real site or a private business detail]
 * scan timed out /api/reports/conversion-paths and /attribution. Prod parity 2026-10-19 (7 d, every other site): equal.
 */
export async function notAVisitSessions(db: PgDriver, workspaceId: string, opts: AnalyticsWindow): Promise<number> {
  const rows = await db.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM sessions s
     WHERE s.workspace_id = $1 AND NOT s.is_visit
       AND ($2::int = 1 OR s.is_internal = false)
       AND ($3::timestamptz IS NULL OR s.started_at >= $3::timestamptz)
       AND ($4::timestamptz IS NULL OR s.started_at <= $4::timestamptz)
       AND ($5::text IS NULL OR LOWER(s.entry_utm_source) = $5::text)
       AND ($6::text IS NULL OR LOWER(s.entry_utm_campaign) = $6::text)`,
    [workspaceId, ...windowArgs(opts)],
  );
  return rows[0]?.n ?? 0;
}
