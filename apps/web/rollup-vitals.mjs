// CVL-863 PR1b: rollup_vitals_day (0605), a site's page-speed readings per (UTC day, page, metric, value), visitors
// only: the rollup writer's statements, folded, cleared and pruned beside rollup_lcp_day's through dayRows. The reads
// are in rollup-vitals-read.mjs (the dashboard pools bundle that one, and it names no writer statement).
import { LCP_PRUNE_SQL, LCP_RESET_BATCH_SQL, LCP_RESET_SQL, LCP_SLICE_SQL } from './rollup-lcp.mjs';
import { METRICS, VITALS_KEEP_DAYS, VITALS_MARKER } from './rollup-vitals-read.mjs';

export { VITALS_KEEP_DAYS, VITALS_MARKER };

/**
 * Each reading counted once, as it arrives (the slice is received_at > $2 to <= $3, the events watermark): per UTC day
 * it occurred, page (null read as '/'), metric whose value is a JSON number, and exact value. Not internal.
 * $1 site, $2 the slice's low watermark, $3 its high one.
 */
export const VITALS_SLICE_SQL = `insert into rollup_vitals_day as t (workspace_id, day, path, metric, value, n)
select $1, (e.occurred_at at time zone 'UTC')::date, coalesce(e.path, '/'), m.metric, (e.properties->>m.metric)::double precision, count(*)::int
  from events_v2 e cross join ${METRICS}
 where e.workspace_id = $1 and e.event_key = 'web_vitals' and not e.is_internal and jsonb_typeof(e.properties->m.metric) = 'number'
   and e.received_at > $2::timestamptz and e.received_at <= $3::timestamptz
 group by 2, 3, 4, 5
on conflict (workspace_id, day, path, metric, value) do update set n = t.n + excluded.n`;

/**
 * The marker, written on a site's first fold into the table and never moved: the first UTC day all of whose readings
 * the writer folds. A reading occurred at most five minutes after it was received (ingest's clamp), so every reading of
 * a day that starts after (start + 5 min) was received after `start`: that day is whole. A fold from nothing
 * (-infinity, a rebuild) holds every day. $1 site, $2 the slice's low watermark.
 */
export const VITALS_MARKER_SQL = `insert into rollup_vitals_day (workspace_id, day, path, metric, value, n)
select $1, case when $2::timestamptz = '-infinity' then '-infinity'::date
                else (($2::timestamptz + interval '5 minutes') at time zone 'UTC')::date + 1 end,
       '', '${VITALS_MARKER}', 0, 0
 where not exists (select 1 from rollup_vitals_day where workspace_id = $1 and metric = '${VITALS_MARKER}')
on conflict do nothing`;
/* [removed when published: a note that named a real site or a private business detail] */
export const VITALS_PRUNE_SQL = `delete from rollup_vitals_day
 where workspace_id = $1 and day < $2::date - ${VITALS_KEEP_DAYS} and metric <> '${VITALS_MARKER}'`;
/** A rebuild of the event grains refolds the readings from nothing, marker included. */
export const VITALS_RESET_SQL = 'delete from rollup_vitals_day where workspace_id = $1';
/**
 * CVL-485's batches: the site's oldest day each time. Late readings can sit on days before the marker, so the marker
 * need not go first; while it exists no day on or after it has been touched, and a reader never takes a draining site
 * (its first batch sets status 'building'). A later fold with no marker writes a fresh one from its own watermark.
 */
export const VITALS_RESET_BATCH_SQL = `with oldest as (select min(day) d from rollup_vitals_day where workspace_id = $1),
d as (delete from rollup_vitals_day where workspace_id = $1 and day <= (select d from oldest) returning 1)
select count(*)::int n from d`;

const STEPS = {
  slice: [['rollup_lcp_day', LCP_SLICE_SQL], ['rollup_vitals_day', VITALS_MARKER_SQL, 2], ['rollup_vitals_day', VITALS_SLICE_SQL]],
  reset: [['rollup_lcp_day', LCP_RESET_SQL], ['rollup_vitals_day', VITALS_RESET_SQL]],
  resetBatch: [['rollup_lcp_day', LCP_RESET_BATCH_SQL], ['rollup_vitals_day', VITALS_RESET_BATCH_SQL]],
  prune: [['rollup_lcp_day', LCP_PRUNE_SQL], ['rollup_vitals_day', VITALS_PRUNE_SQL]],
};
/**
 * The writer's day tables, one call per step (CVL-717 LCP, CVL-863 vitals): each statement runs only once its table
 * exists (Railway deploys from master before a migration is applied, at night, after the code). Returns the rows a
 * reset batch removed. `take` cuts the params to what a statement uses.
 */
export async function dayRows(tx, step, params) {
  let n = 0;
  for (const [table, sql, take] of STEPS[step]) {
    const [t] = await tx.query(`select to_regclass('public.${table}') is not null ok`);
    if (!t?.ok) continue;
    const rows = await tx.query(sql, take ? params.slice(0, take) : params);
    n += Number(rows?.[0]?.n ?? 0);
  }
  return n;
}
