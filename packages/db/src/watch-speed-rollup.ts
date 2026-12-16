/** CVL-717 part B: the watch's speed read from rollup_lcp_day (watch-baselines.ts SPEED_SQL is the store's). */

/**
 * CVL-717 part B: SPEED_SQL's answer with no fortnight of raw rows. Today is the live rows (occurred today); the baseline
 * is rollup_lcp_day (0550, folded by the rollup writer), for the pages it reports only (today's top 10 by p75), through
 * the (workspace_id, day, path) prefix of its key. Values are exact (one row per value with its count), so the p75 is
 * percentile_cont's over the same readings. Stated drift against SPEED_SQL: the baseline is the 14 whole UTC days before
 * today (the store also keeps the part of a 15th day still inside its rolling window), and a reading the writer has not
 * folded yet (received in its last minutes, occurred before today) is not in it; a page with no reading today is not
 * listed (it cannot be slower today). Behind LCP_FROM_ROLLUP_FLAG (default off, watch-store.ts). $1 = workspace.
 *
 * SWEEP ONLY: scripts/watch-sweep.ts hands it to gather() (opts.speedFromRollup). The dashboard's bundle reaches
 * watch-store.ts (openTrips) but never this file, so the dashboard role names no rollup_lcp_day (cvl-dashboard-0211's
 * pin) and runs no part of the sweep's read; the watch sweep runs as cvl_cron, which 0550 lets read the table.
 */
export const SPEED_ROLLUP_SQL = `WITH today AS (
       SELECT coalesce(e.path, '/') AS path, (e.properties->>'lcp')::double precision AS lcp
         FROM events_v2 e
        WHERE e.workspace_id = $1 AND e.event_key = 'web_vitals'
          AND jsonb_typeof(e.properties->'lcp') = 'number'
          AND e.occurred_at >= current_date AND e.received_at >= current_date - interval '1 hour'
     ), top AS (
       SELECT path, percentile_cont(0.75) WITHIN GROUP (ORDER BY lcp)::int AS today_ms, COUNT(*)::int AS today_n
         FROM today GROUP BY path ORDER BY 2 DESC LIMIT 10
     ), base AS (
       SELECT r.path, r.lcp
         FROM top t
         JOIN rollup_lcp_day r ON r.workspace_id = $1 AND r.path = t.path
                              AND r.day >= current_date - 14 AND r.day < current_date
         CROSS JOIN LATERAL generate_series(1, r.n)
     )
     SELECT t.path, t.today_ms AS "todayMs",
            coalesce((SELECT percentile_cont(0.75) WITHIN GROUP (ORDER BY b.lcp) FROM base b WHERE b.path = t.path), 0)::int AS "baselineMs",
            t.today_n AS "todaySamples",
            (SELECT COUNT(*) FROM base b WHERE b.path = t.path)::int AS "baselineSamples"
       FROM top t ORDER BY 2 DESC`;
