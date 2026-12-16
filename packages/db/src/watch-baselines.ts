/**
 * THE SWEEP'S FORTNIGHT, READ ONCE A DAY (CVL-442, 0460 watch_baselines).
 *
 * Three of the watch sweep's reads compare today with the 15 days before it: "this file was already failing",
 * the LCP p75 per page, and the bot median. Each re-read the whole fortnight every five minutes (prod 2026-10-22,
 * [removed when published: a note that named a real site or a private business detail]
 *
 * THE SPLIT IS BY received_at, AT TODAY MINUS ONE HOUR (`SPLIT`). Every row the old read counted is either received
 * before it — reduced once per site per UTC day into one watch_baselines row — or from it on, read live each tick.
 * The two halves are disjoint and together are every row, so the answers are the old ones. The hour is slack: a row
 * stamped 23:59 whose insert commits after midnight is still read live, never missed by a store computed at 00:00.
 * A late row received today for an earlier day is in the live half, exactly as the old read counted it.
 *
 * THE WINDOW STILL ROLLS. The old reads keep a row while occurred_at > now() - 15 days AND received_at > now() - 15
 * days 5 minutes, and now() moves through the day. Both hold exactly when least(occurred_at, received_at + 5 min)
 * > now() - 15 days (`CUTOFF`), so the store keeps that instant beside each row and the tick applies the same test.
 * A row whose cutoff is at or after today minus 14 days passes it all day (`ALWAYS_IN`), so only those rows' counts
 * are merged; the rest (the oldest day's) keep their own cutoff.
 *
 * WHAT IS STORED IS EXACT, NEVER A SUMMARY THAT CANNOT BE MERGED: per URL its latest cutoff (a set test); per page,
 * day and raw LCP reading a count (a p75 needs every sample, and the counts give back the same multiset); per day a
 * count (a sum). Dead-click and commerce medians count DISTINCT people / sessions per day, which a late row could
 * repeat; merging them exactly needs the ids, which this table does not keep. Those two reads are unchanged.
 *
 * NO STORE YET (a tick that crosses midnight between writing and reading, or a write that failed): each read's
 * third branch reads the before-split rows itself, gated by NOT EXISTS on the store, so the answer never depends
 * on whether the store was there. Two sweeps writing at once: the insert is ON CONFLICT DO NOTHING, and both would
 * have written the same rows.
 *
 * AN ERASE DROPS THE STORE. Every erase that deletes events drops the site's rows in the same transaction, so the
 * next tick recomputes from what remains: the shopper erase (shopify-shopper.ts eraseShopper) explicitly, the
 * workspace / account erase through the gdpr TABLE_PLAN (watch_baselines is workspace content). Retention only
 * detaches months-old partitions (0015), never inside the 15-day window.
 */
import type { PgDriver } from './driver';

export type BaselineKind = 'resource_seen' | 'lcp' | 'bots';

/** Rows received before this are the day's store; rows from it on are read every tick. */
const SPLIT = `current_date - interval '1 hour'`;
/** The instant a row leaves the old reads' rolling window (see the header). */
const CUTOFF = (a: string) => `least(${a}.occurred_at, ${a}.received_at + interval '5 minutes')`;
/** A cutoff at or after this is inside the window for every now() of the day. */
const ALWAYS_IN = `current_date - interval '14 days'`;
/** The rows of a whole day's window: the earliest now() of the day is midnight. */
const STORE_WINDOW = (a: string) => `${a}.occurred_at > current_date - interval '15 days'
          AND ${a}.received_at > current_date - interval '15 days 5 minutes'
          AND ${a}.received_at < ${SPLIT}`;
const EDGE = (a: string) => `CASE WHEN ${CUTOFF(a)} >= ${ALWAYS_IN} THEN NULL ELSE ${CUTOFF(a)} END`;
const STORE = (kind: BaselineKind) =>
  `SELECT data FROM watch_baselines WHERE workspace_id = $1 AND day = current_date AND kind = '${kind}'`;

/** What each kind stores: one jsonb value over the rows received before SPLIT ($1 = workspace). */
export const BASELINE_SQL: Record<BaselineKind, string> = {
  // { url: latest cutoff } for URLs failing before today.
  resource_seen: `SELECT coalesce(jsonb_object_agg(url, c), '{}'::jsonb) FROM (
       SELECT p.properties->>'url' AS url, MAX(${CUTOFF('p')}) AS c
         FROM events_v2 p
        WHERE p.workspace_id = $1 AND p.event_key = 'resource_error' AND p.properties->>'url' IS NOT NULL
          AND p.occurred_at < current_date AND ${STORE_WINDOW('p')}
        GROUP BY 1) s`,
  // [path, days before today, raw lcp text, cutoff or null, count]
  lcp: `SELECT coalesce(jsonb_agg(jsonb_build_array(path, current_date - day, lcp, edge, n)), '[]'::jsonb) FROM (
       SELECT coalesce(e.path, '/') AS path, e.occurred_at::date AS day, e.properties->>'lcp' AS lcp,
              ${EDGE('e')} AS edge, COUNT(*)::int AS n
         FROM events_v2 e
        WHERE e.workspace_id = $1 AND e.event_key = 'web_vitals'
          AND jsonb_typeof(e.properties->'lcp') = 'number' AND ${STORE_WINDOW('e')}
        GROUP BY 1, 2, 3, 4) s`,
  // [days before today, cutoff or null, count]
  bots: `SELECT coalesce(jsonb_agg(jsonb_build_array(current_date - day, edge, n)), '[]'::jsonb) FROM (
       SELECT e.occurred_at::date AS day, ${EDGE('e')} AS edge, COUNT(*)::int AS n
         FROM events_v2 e
        WHERE e.workspace_id = $1 AND e.event_key = 'bot_filtered' AND ${STORE_WINDOW('e')}
        GROUP BY 1, 2) s`,
};

/** How old a stored resource_seen may be and still be built on (CVL-711): its days of rows are read instead. Its
 *  stores are kept this long (the prune below), so a missed day still has one to build on. */
const PREVIOUS_STORE_DAYS = 7;
const PREVIOUS_STORE = (cols: string) => `SELECT ${cols} FROM watch_baselines
          WHERE workspace_id = $1 AND kind = 'resource_seen' AND day < current_date AND day >= current_date - ${PREVIOUS_STORE_DAYS}
          ORDER BY day DESC LIMIT 1`;

/** A site with at least this many resource_error rows in its fortnight (rollup_daily_events) builds resource_seen from
 * [removed when published: a note that named a real site or a private business detail] */
export const FULL_READ_MAX_ROWS = 100_000;
/* [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail] */
/** The site's `eventKey` rows over the fortnight, from the daily rollup ($1 = workspace): what a full read would scan. */
const FORTNIGHT = (eventKey: string) => `(SELECT coalesce(sum(events), 0) FROM rollup_daily_events
         WHERE workspace_id = $1 AND event_key = '${eventKey}' AND day > current_date - 16)`;
export const RESOURCE_SEEN_PLAN_SQL = `SELECT (${PREVIOUS_STORE('day')}) AS prev,
       ${FORTNIGHT('resource_error')}::bigint AS fortnight,
       (now() >= current_date + interval '2 hours' AND now() < current_date + interval '2 hours 10 minutes') AS slot`;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * resource_error a day) the 15-day scan above hit the statement timeout every sweep, so new broken resources went
 * unread. A row is in the window exactly when its cutoff is after today minus 15 days (the header), so the earlier
 * store's map, less the URLs whose latest cutoff is not, merged by MAX with the rows received between that day's split
 * and today's, is today's map. Nothing received before that day's split occurred on or after that day (occurred_at is
 * at most received_at + 5 minutes), so the two halves are every row the full read counts. Usually the store is
 * yesterday's (one day of rows); after a missed day, the one before. None within PREVIOUS_STORE_DAYS: the full read.
 */
const RESOURCE_SEEN_FROM_PREVIOUS = `WITH prev AS MATERIALIZED (${PREVIOUS_STORE('day, data')})
     SELECT coalesce(jsonb_object_agg(url, c), '{}'::jsonb) FROM (
       SELECT url, MAX(c) AS c FROM (
         SELECT y.key AS url, y.value::timestamptz AS c
           FROM prev b CROSS JOIN LATERAL jsonb_each_text(b.data) y
          WHERE y.value::timestamptz > current_date - interval '15 days'
         UNION ALL
         SELECT p.properties->>'url', MAX(${CUTOFF('p')})
           FROM events_v2 p
          WHERE p.workspace_id = $1 AND p.event_key = 'resource_error' AND p.properties->>'url' IS NOT NULL
            AND p.occurred_at < current_date AND ${STORE_WINDOW('p')}
            AND p.received_at >= (SELECT day FROM prev) - interval '1 hour'
          GROUP BY 1) u
        GROUP BY 1) s`;

/**
 * Write today's store for `kind` if it is not there; on the write, drop the site's days before yesterday.
 * Computing it twice is harmless (ON CONFLICT DO NOTHING); it is read back by the tick's own query.
 */
export async function ensureBaseline(db: PgDriver, workspaceId: string, kind: BaselineKind): Promise<void> {
  await db.transaction(async (tx) => {
    // FIRST, so the INSERT's snapshot is taken after it: an erase that committed while this waited is seen, and one
    // that starts while this computes waits, then drops what this wrote (shopify-shopper.ts eraseShopper).
    await tx.query(BASELINE_LOCK_SQL, [workspaceId]);
    let fromPrevious = false;
    if (kind === 'lcp') {
      const [plan] = await tx.query<{ fortnight: string | number; slot: boolean }>(LCP_PLAN_SQL, [workspaceId]);
      if (Number(plan?.fortnight ?? 0) >= FULL_READ_MAX_ROWS) {
        if (!plan?.slot) return;
        await tx.query(`SET LOCAL statement_timeout = '300s'`);
      }
    }
    if (kind === 'resource_seen') {
      const [plan] = await tx.query<{ prev: string | null; fortnight: string | number; slot: boolean }>(RESOURCE_SEEN_PLAN_SQL, [workspaceId]);
      fromPrevious = plan?.prev != null;
      // [removed when published: a note that named a real site or a private business detail]
      // [removed when published: a note that named a real site or a private business detail]
      // statement only. Until it is written, the tick's read reads the fortnight itself, as it always did.
      if (!fromPrevious && Number(plan?.fortnight ?? 0) >= FULL_READ_MAX_ROWS) {
        if (!plan?.slot) return;
        await tx.query(`SET LOCAL statement_timeout = '300s'`);
      }
    }
    const made = await tx.query(ensureSql(kind, fromPrevious), [workspaceId]);
    if (made.length > 0) {
      // resource_seen's stores are kept PREVIOUS_STORE_DAYS (CVL-711): the sweep writes lcp first, and a prune of every
      // kind before yesterday took the store a missed day's resource_seen is built on (review of #1930).
      await tx.query(
        `DELETE FROM watch_baselines WHERE workspace_id = $1 AND day < current_date - 1
            AND (kind <> 'resource_seen' OR day < current_date - ${PREVIOUS_STORE_DAYS})`,
        [workspaceId],
      );
    }
  });
}

/**
 * One site's store and the events it is read from change under this lock, held to the end of the transaction
 * ($1 = workspace): the daily write above, and every erase that deletes the site's events. Without it an erase
 * committing during the write's 5–7 s read deletes nothing, and the write then stores the erased rows for the day.
 */
export const BASELINE_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('watch_baselines:' || $1::text, 0))`;

/**
 * A read for a database without the table (code ahead of 0460, or 0460 rolled back): the store reads as absent, so
 * each read's NOT EXISTS branch reads the fortnight itself — the old single query's rows, the old answer.
 */
export function withoutStore(sql: string): string {
  return (['resource_seen', 'lcp', 'bots'] as const)
    .reduce((text, kind) => text.split(STORE(kind)).join('SELECT NULL::jsonb AS data WHERE false'), sql);
}

/** The daily write of `kind`'s store: computed only when today's row is not there ($1 = workspace). `fromPrevious`:
 *  resource_seen from the latest earlier store and the rows since (CVL-711). */
export function ensureSql(kind: BaselineKind, fromPrevious = false): string {
  const value = kind === 'resource_seen' && fromPrevious ? RESOURCE_SEEN_FROM_PREVIOUS : BASELINE_SQL[kind];
  return `INSERT INTO watch_baselines (workspace_id, day, kind, data)
     SELECT $1::uuid, current_date, '${kind}', (${value})
      WHERE NOT EXISTS (SELECT 1 FROM watch_baselines WHERE workspace_id = $1::uuid AND day = current_date AND kind = '${kind}')
     ON CONFLICT (workspace_id, day, kind) DO NOTHING
     RETURNING day`;
}

/* [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 *  `wait`: its build is still ahead, the full read's 02:00Z slot with no earlier store to build on; otherwise a missing
 *  store is a failure (review of #1941). */
export const RESOURCE_SEEN_UNSTORED_BIG_SQL = `SELECT NOT EXISTS (${STORE('resource_seen')})
          AND ${FORTNIGHT('resource_error')} >= ${FULL_READ_MAX_ROWS} AS big,
       NOT EXISTS (${PREVIOUS_STORE('1')}) AND now() < current_date + interval '2 hours 10 minutes' AS wait`;

/**
 * CVL-711 follow-up (Orchestrator's ruling, 1 Nov): the lcp store is always the fortnight's full read (no incremental
 * path: a row reaching the window edge needs an exact cutoff the earlier store does not keep; CVL-717 replaces it with a
 * [removed when published: a note that named a real site or a private business detail]
 * builds it only in 02:15-02:25Z, after resource_seen's slot, or 03:15-03:25Z if that attempt failed (review of #1949),
 * under a longer limit for that transaction only. Until
 * then its speed part is unread with the reason (watch-store.ts), never the fortnight read every tick.
 */
export const LCP_PLAN_SQL = `SELECT ${FORTNIGHT('web_vitals')}::bigint AS fortnight,
       ((now() >= current_date + interval '2 hours 15 minutes' AND now() < current_date + interval '2 hours 25 minutes')
        OR (now() >= current_date + interval '3 hours 15 minutes' AND now() < current_date + interval '3 hours 25 minutes')) AS slot`;
/* [removed when published: a note that named a real site or a private business detail]
 *  second, a missing store is a failure. */
export const LCP_UNSTORED_BIG_SQL = `SELECT NOT EXISTS (${STORE('lcp')})
          AND ${FORTNIGHT('web_vitals')} >= ${FULL_READ_MAX_ROWS} AS big,
       now() < current_date + interval '3 hours 25 minutes' AS wait`;

/** New broken resources: failing today, not in the fortnight before (watch-store.ts). $1 = workspace. */
export const NEW_BROKEN_SQL = `WITH today AS (
       SELECT e.properties->>'url' AS url, e.visitor_id, e.properties->>'status' AS status
         FROM events_v2 e
        WHERE e.workspace_id = $1 AND e.event_key = 'resource_error'
          AND e.properties ? 'url' AND e.occurred_at::date = current_date
          AND e.received_at >= current_date - interval '5 minutes'
     ), urls AS (
       SELECT DISTINCT url FROM today
     ), store AS MATERIALIZED (${STORE('resource_seen')}),
     seen AS (
       SELECT u.url FROM urls u, store s WHERE (s.data->>u.url)::timestamptz > now() - interval '15 days'
       UNION
       SELECT p.properties->>'url' AS url
         FROM events_v2 p
        WHERE p.workspace_id = $1 AND p.event_key = 'resource_error'
          AND p.occurred_at < current_date AND p.occurred_at > now() - interval '15 days'
          AND p.received_at > now() - interval '15 days 5 minutes'
          AND p.properties->>'url' IN (SELECT url FROM urls)
          AND p.received_at >= ${SPLIT}
       UNION
       SELECT p.properties->>'url' AS url
         FROM events_v2 p
        WHERE p.workspace_id = $1 AND p.event_key = 'resource_error'
          AND p.occurred_at < current_date AND p.occurred_at > now() - interval '15 days'
          AND p.received_at > now() - interval '15 days 5 minutes'
          AND p.properties->>'url' IN (SELECT url FROM urls)
          AND p.received_at < ${SPLIT} AND NOT EXISTS (SELECT 1 FROM store)
     ), fresh AS (
       SELECT url FROM urls EXCEPT SELECT url FROM seen
     )
     SELECT t.url,
            COUNT(DISTINCT t.visitor_id)::int AS people,
            MAX(t.status) AS status
       FROM today t JOIN fresh f ON f.url = t.url
      GROUP BY 1 ORDER BY 2 DESC LIMIT 5`;

const VITALS_ROWS = `SELECT coalesce(e.path, '/') AS path,
              e.occurred_at::date AS day,
              (e.properties->>'lcp')::double precision AS lcp
         FROM events_v2 e
        WHERE e.workspace_id = $1 AND e.event_key = 'web_vitals'
          AND jsonb_typeof(e.properties->'lcp') = 'number'
          AND e.occurred_at > now() - interval '15 days'
          AND e.received_at > now() - interval '15 days 5 minutes'`;

/** CVL-717 part B: with this runtime flag on, the sweep reads speed from the LCP rollup (watch-speed-rollup.ts). */
export const LCP_FROM_ROLLUP_FLAG = 'lcp_from_rollup';

/** LCP p75 per page today against its fortnight (watch-store.ts). $1 = workspace. */
export const SPEED_SQL = `WITH store AS MATERIALIZED (${STORE('lcp')}),
     v AS (
       SELECT x->>0 AS path, current_date - (x->>1)::int AS day, (x->>2)::double precision AS lcp
         FROM store s CROSS JOIN LATERAL jsonb_array_elements(s.data) x CROSS JOIN LATERAL generate_series(1, (x->>4)::int)
        WHERE x->>3 IS NULL OR (x->>3)::timestamptz > now() - interval '15 days'
       UNION ALL
       ${VITALS_ROWS}
          AND e.received_at >= ${SPLIT}
       UNION ALL
       ${VITALS_ROWS}
          AND e.received_at < ${SPLIT} AND NOT EXISTS (SELECT 1 FROM store)
     )
     SELECT path,
            coalesce(percentile_cont(0.75) WITHIN GROUP (ORDER BY lcp)
                       FILTER (WHERE day = current_date), 0)::int AS "todayMs",
            coalesce(percentile_cont(0.75) WITHIN GROUP (ORDER BY lcp)
                       FILTER (WHERE day < current_date), 0)::int AS "baselineMs",
            COUNT(*) FILTER (WHERE day = current_date)::int AS "todaySamples",
            COUNT(*) FILTER (WHERE day < current_date)::int AS "baselineSamples"
       FROM v GROUP BY path ORDER BY 2 DESC LIMIT 10`;

const BOT_DAYS = `SELECT e.occurred_at::date AS day, COUNT(*)::int AS n
         FROM events_v2 e
        WHERE e.workspace_id = $1 AND e.event_key = 'bot_filtered'
          AND e.occurred_at > now() - interval '15 days'
          AND e.received_at > now() - interval '15 days 5 minutes'`;

/** Bot-filtered events today against the fortnight's daily median (watch-store.ts). $1 = workspace. */
export const BOTS_SQL = `WITH store AS MATERIALIZED (${STORE('bots')}),
     r AS (
       SELECT current_date - (x->>0)::int AS day, (x->>2)::int AS n
         FROM store s CROSS JOIN LATERAL jsonb_array_elements(s.data) x
        WHERE x->>1 IS NULL OR (x->>1)::timestamptz > now() - interval '15 days'
       UNION ALL
       ${BOT_DAYS} AND e.received_at >= ${SPLIT} GROUP BY 1
       UNION ALL
       ${BOT_DAYS} AND e.received_at < ${SPLIT} AND NOT EXISTS (SELECT 1 FROM store) GROUP BY 1
     ), days AS (
       SELECT day, SUM(n)::int AS n FROM r GROUP BY day
     )
     SELECT coalesce(MAX(n) FILTER (WHERE day = current_date), 0)::int AS today,
            coalesce(percentile_disc(0.5) WITHIN GROUP (ORDER BY n)
                       FILTER (WHERE day < current_date), 0)::int AS median
       FROM days`;
