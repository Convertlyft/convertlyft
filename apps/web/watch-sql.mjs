// What the live watcher has flagged and not seen fixed (§8).
//
// The home page's strip reads this. It is deliberately the same predicate the
// Ask reading `cvl_watch` uses — uncleared trips, worst first — because the
// page and the assistant disagreeing about what is wrong with the site is the
// one contradiction an owner would never forgive.
//
// Timestamps go out as ISO-with-Z, like every other route here: the page parses
// them with Date.parse and a naive local-time string would shift by the
// server's offset.

export const WATCH_SQL = `
select json_build_object(
  'trips', (select coalesce(json_agg(t order by t.severity, t.first_seen_at desc), '[]'::json)
              from (
                select kind, severity, what,
                       -- THE SUBJECT IS THE LINK, and it is DERIVED rather than stored:
                       -- tripKey writes <workspace>:<kind>:<subject> (watch-rules.ts),
                       -- a workspace uuid carries no colon and neither does a kind, so
                       -- everything past the second one is the subject verbatim —
                       -- <path>::<element> for the two friction kinds. Deriving it
                       -- costs no migration and cannot drift from the key the sweep
                       -- deduplicates on.
                       regexp_replace(trip_key, '^[^:]+:[^:]+:', '') as subject,
                       to_char(first_seen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as first_seen_at,
                       to_char(last_seen_at  at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_seen_at
                  from watch_trips
                 where workspace_id = $1 and cleared_at is null and dismissed_at is null -- CVL-388 S9: Not a problem
                 order by severity, first_seen_at desc
                 limit 10
              ) t)
) as blob
`;
