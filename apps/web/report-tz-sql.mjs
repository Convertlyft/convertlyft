// K2 (docs/design/SPEED-SCALE-BUILD.md; master plan 5.2): the zone a workspace's report days are counted in,
// [removed when published: a note that named a real site or a private business detail]
// changed only by the owner (K3). Not `workspaces.timezone` (0129): that is the browser's zone captured at
// signup, which errors and emails read.
//
// A LITERAL, NOT A SUBQUERY. Report statements bound sessions and events by local-day starts
// (`started_at >= ($2::date)::timestamp at time zone <zone>`). With the zone as a literal those bounds are
// constants at plan time: index conditions on idx_sessions_ws_started and plan-time partition pruning on
// events_v2, as before K2. As a scalar subquery or a STABLE function they become filters (measured on the
// migrated schema), so every read would walk a workspace's whole history. So each statement carries
// REPORT_TZ — itself a correct scalar subquery for $1's zone — and every executor (the stats server, the
// insight job, the MCP tools, the jobs) runs zoned(sql, zone) first, which puts the literal in its place.
// A statement run without it still answers right, only with the slower plan; the plan-shape tests
// (paths-sql, sessions-sql, events-partition-pruning, page-flow-sql, friction-sql) run the zoned form.

/** Where a report statement's zone goes: $1's report zone as a subquery, which zoned() replaces with the literal. */
export const REPORT_TZ = `(select report_timezone from workspaces where id = $1)`;

/** An IANA-shaped name, as 0129 and 0323 check it: the only text zoned() puts into SQL. */
export const ZONE_RE = /^[A-Za-z][A-Za-z0-9_+/-]{1,63}$/;

/** `sql` with its zone in place. Refuses anything not shaped like a zone name (it becomes SQL text). */
export function zoned(sql, zone) {
  if (!sql.includes(REPORT_TZ)) return sql;
  if (typeof zone !== 'string' || !ZONE_RE.test(zone)) throw new Error(`report zone missing or malformed: ${String(zone)}`);
  return sql.split(REPORT_TZ).join(`'${zone}'`);
}

/** The report zone of workspace $1. */
// S10: and the day the site was added in that zone, which /analytics clamps its start to as /summary does.
export const REPORT_ZONE_SQL = 'select report_timezone tz, ((created_at at time zone report_timezone)::date)::text created from workspaces where id = $1';

/**
 * The report zone of the workspace `ws` (a SQL expression for its id), as a scalar subquery — only where no
 * index bound depends on it: one row per workspace (the roster's display times and first days).
 */
export const reportTz = (ws) => `(select report_timezone from workspaces where id = ${ws})`;

/** The instant a report day (a date expression) starts, in the statement's report zone. */
export const reportDayStart = (d) => `((${d})::timestamp at time zone ${REPORT_TZ})`;
