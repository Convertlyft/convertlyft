// The Alerts page's cached read.
//
// One query, one blob, same shape as every other route in server.mjs: the
// workspace's rules (suggested, custom, dismissed — all of them, because
// "dismissed" and "never offered" must not look the same on the page), the
// recent check history, which is the answer to "why did I not hear about that?",
// and the stored digests a missing check would have read.
//
// THE KEYS ARE THE STORED COLUMN NAMES, deliberately. The page reads this route
// normally and re-reads `/connect/alerts` off the write service after a switch
// is pressed, and that route answers from `listAlertRules` / `recentAlertChecks`
// — the raw rows. Two spellings of one row would mean the page rendered
// correctly until somebody pressed a button, which is the worst possible time
// to find out.
//
// Timestamps go out as ISO-with-Z strings rather than as whatever the driver
// would coerce, because every consumer of them (alert-copy's date labels, the
// snooze comparison) parses them with Date.parse, and a naive local-time string
// would silently shift by the server's offset.
//
// THE REDESIGN'S THREE ADDITIONS (app audit 2026-09-30, 06-follow-up/alerts):
//   - history is PER RULE, the last 14 periods of each through a LATERAL join on
//     idx_alert_checks_rule_period. It used to be one global "limit 200", so past
//     14 rules the history got shorter than the retention window, and past 66
//     some rules lost it.
//   - each check carries its delivery as COUNTS (sent, failed, first attempt)
//     off alert_notifications' primary key. Never an address: the page says
//     "emailed to 1 person", and nothing on it needs to know who.
//   - `days`: the workspace's stored digests for the last 15 days, so a day the
//     check never ran can be read the way the check would have read it
//     (alert-run.ts reads exactly this row). Only while an alert is on — the
//     suggestions do not need them, and a workspace with nothing on should not
//     pay for them.

const ISO = (col) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** How many periods of history each rule carries — the page's 14-day strip,
 *  which is also ALERT_CHECK_RETENTION_DAYS (alert-store.ts). */
export const ALERT_HISTORY_PERIODS = 14;

export const ALERTS_SQL = `
select json_build_object(
  'rules', (select coalesce(json_agg(json_build_object(
      'id', r.id,
      'workspace_id', r.workspace_id,
      'condition_key', r.condition_key,
      'subject', r.subject,
      'params', r.params,
      'channel', r.channel,
      'user_id', r.user_id,
      'enabled', r.enabled,
      'origin', r.origin,
      'suggested_because', r.suggested_because,
      'dismissed_at', ${ISO('r.dismissed_at')},
      'for_days', r.for_days,
      'throttle_days', r.throttle_days,
      'check_interval_days', r.check_interval_days,
      'next_check_at', ${ISO('r.next_check_at')},
      'snoozed_until', ${ISO('r.snoozed_until')},
      'state', r.state,
      'consecutive_breaches', r.consecutive_breaches,
      'last_checked_at', ${ISO('r.last_checked_at')},
      'last_outcome', r.last_outcome,
      'last_reason', r.last_reason,
      'last_notified_at', ${ISO('r.last_notified_at')},
      'created_at', ${ISO('r.created_at')},
      'updated_at', ${ISO('r.updated_at')})
      -- Live rules first, then suggestions, then the ones turned down: the
      -- page is read top-down and that is the order of what needs attention.
      order by (r.dismissed_at is not null), (r.origin = 'suggested'),
               r.condition_key asc, r.subject asc), '[]'::json)
    from alert_rules r where r.workspace_id = $1),

  'checks', (select coalesce(json_agg(json_build_object(
      'id', c.id,
      'alert_rule_id', c.alert_rule_id,
      'period_end', to_char(c.period_end, 'YYYY-MM-DD'),
      'checked_at', ${ISO('c.checked_at')},
      'outcome', c.outcome,
      'reason', c.reason,
      'state_before', c.state_before,
      'state_after', c.state_after,
      'notification', c.notification,
      'suppressed', c.suppressed,
      'sent', n.sent,
      'failed', n.failed,
      'first_attempt_at', ${ISO('n.first_at')}) order by c.alert_rule_id, c.period_end desc), '[]'::json)
    from alert_rules r
    cross join lateral (select * from alert_checks k where k.alert_rule_id = r.id
                         order by k.period_end desc limit ${ALERT_HISTORY_PERIODS}) c
    cross join lateral (select count(*) filter (where status = 'sent')::int sent,
                               count(*) filter (where status = 'failed')::int failed,
                               min(attempted_at) first_at
                          from alert_notifications where check_id = c.id) n
    where r.workspace_id = $1),

  'days', (select coalesce(json_agg(json_build_object(
      'period_end', to_char(d.digest_date, 'YYYY-MM-DD'),
      'computed_at', ${ISO('d.computed_at')},
      'watched', d.watched,
      'findings', d.findings) order by d.digest_date desc), '[]'::json)
    from digests d
    where d.workspace_id = $1
      and d.digest_date >= (now() at time zone 'UTC')::date - ${ALERT_HISTORY_PERIODS + 1}
      and exists (select 1 from alert_rules on_now where on_now.workspace_id = $1
                   and on_now.enabled and on_now.dismissed_at is null))
) blob`;
