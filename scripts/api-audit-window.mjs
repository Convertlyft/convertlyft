/**
 * api_audit over any window, raw or rolled up (0258, decision C).
 *
 * Raw api_audit rows are kept 90 whole UTC days; older days live on in
 * api_audit_daily (one row per day, credential, operation, status …, with a
 * `calls` count). This CTE reads raw rows where they still exist and the rollup
 * only for the days before the oldest raw row, so no call is counted twice.
 * A rolled-up day reads as one row at 00:00 UTC carrying `calls`; a raw row
 * carries calls = 1. Callers count calls with sum(calls), never count(*).
 *
 * Read-only by construction, and free of the words outsider-usage's guard
 * refuses (insert, update, delete, drop, alter, create, …).
 */
export function auditWindowCte(days) {
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error(`auditWindowCte: days must be 1..3650, got ${days}`);
  return `audit as (
    select credential, workspace_id, surface, operation, status, at, 1::bigint as calls
      from api_audit
     where at >= now() - interval '${days} days'
    union all
    select credential, workspace_id, surface, operation, status, (day::timestamp at time zone 'UTC') as at, calls
      from api_audit_daily
     where day >= ((now() - interval '${days} days') at time zone 'UTC')::date
       and day < coalesce((select (min(at) at time zone 'UTC')::date from api_audit), (now() at time zone 'UTC')::date)
  )`;
}
