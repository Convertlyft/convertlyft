// CVL-482 1.13 (owner Q16, 2026-10-24): spend follows movement. A tracked search that two deep checks in a row
// (depth 100) did not find, and that no check has found since, is CHECKED EVERY 4 WEEKS until it shows up: its check runs on
// its own day of the 28-day back-off cycle (packages/db seo-rank-deep.ts deepDueOn, backed off) and on no other day —
// the daily top-10 check stops too. The nightly batch (seo-rank-deep.ts dailyKeywords) and Rankings
// (seo-room-dashboard.mjs readRankRoom) read the one rule. THE RULE LIVES IN packages/db/src/seo-rank-deep.ts
// (MONTHLY_SQL, monthlyKeywords); this is its plain-ESM copy, because this service is vendored as plain JavaScript and
// cannot import a .ts file. seo-spend-follows-movement.test.ts pins the SQL, the window and the depths equal.
export const DAILY_DEPTH = 10;
export const DEEP_DEPTH = 100;

/** Only this many days before the run date are read: a search checked every 4 weeks has had 4 deep checks in it, and
 * the read stays a range of the (workspace_id, run_date) index rather than the market's whole history. */
export const MONTHLY_WINDOW_DAYS = 120;

/** $1 workspace, $2 location, $3 language, $4 device, $5 the searches (any case), $6 the run date (null = today).
 * Answers the ones checked every 4 weeks, lower-cased. */
export const MONTHLY_SQL = `
  with r as (
    select lower(keyword) as keyword, depth, status, run_date,
           row_number() over (partition by lower(keyword), depth order by run_date desc, created_at desc) as n
      from seo_rank_intents
     where workspace_id = $1 and run_date > coalesce($6::date, current_date) - ${MONTHLY_WINDOW_DAYS}
       and location_code = $2 and language_code = $3 and device = $4
       and lower(keyword) = any($5::text[]) and status in ('ranked', 'not_seen') and depth in (${DAILY_DEPTH}, ${DEEP_DEPTH})),
  missed as (
    select keyword, max(run_date) as last from r
     where depth = ${DEEP_DEPTH} and n <= 2 and status = 'not_seen'
     group by keyword having count(*) = 2)
  select m.keyword from missed m
   where not exists (select 1 from r x where x.keyword = m.keyword and x.status = 'ranked' and x.run_date >= m.last)`;

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);

/** The market's searches checked every 4 weeks (lower-cased), as a Set. `m`: { workspaceId, locationCode, languageCode, device, keywords, runDate? }. */
export async function monthlyKeywords(db, m) {
  if (!m.keywords?.length) return new Set();
  const rows = rowsOf(await db.query(MONTHLY_SQL, [m.workspaceId, m.locationCode, m.languageCode, m.device, m.keywords.map((k) => String(k).toLowerCase()), m.runDate ?? null]));
  return new Set(rows.map((r) => r.keyword));
}
