// SEO wave 2, P3: the per-market fields the Tracked card needs to state THIS
// market's schedule, city and next check. Spliced into SEO_RANK_SQL's market
// object (seo-sql.mjs sits near the 500-line limit, so the SQL lives here).
//
// READ THROUGH to_jsonb(t), NOT AS COLUMNS. schedule and location_name arrive
// with migration 0223; a deploy that lands before it is applied would otherwise
// 502 the whole Rank tab on "column does not exist". Read this way a row
// without them is a weekly, whole-country market — exactly what it was.
//
// FIRST_RANK_RUN_SQL is the first day a rank run of this site was ATTEMPTED.
// Before it, the site's first run buys every market whatever its schedule
// (S20's first run at setup); after it, each market waits for its own
// schedule's day (packages/db/src/seo-rank-schedule.ts). The card's "Next"
// date is computed with the same rule (src/dashboard/seo/rank-schedule.js).
// (No backticks in this file: the SQL lives in a template literal.)
export const MARKET_SCHEDULE_FIELDS = `
        'schedule', coalesce(to_jsonb(t) ->> 'schedule', 'weekly'),
        'locationName', to_jsonb(t) ->> 'location_name'`;

export const FIRST_RANK_RUN_SQL = `
    select min(run_date) from operator_runs
     where workspace_id = $1 and run_type = 'seo_rank_batch' and attempt > 0`;
