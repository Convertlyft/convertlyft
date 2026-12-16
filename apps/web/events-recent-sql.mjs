import { REPORT_TZ } from './report-tz-sql.mjs';
// /events-recent: Live's stream. Split out of explore-sql.mjs (2026-10-04), which
// re-exports everything here. Plain .mjs, vendored to staging, imports only report-tz-sql.mjs.

// Live's stream: the newest 60 events, newest first. Polled every 10 seconds (LIVE_POLL_MS).
//
// TIERED, NOT CUT OFF (2026-10-04). It used to sort the workspace's whole
// history on every tick to return 60 rows. Now server.mjs asks for the newest
// 60 among events RECEIVED in the last day ($2 = '1 day'), and widens to the
// next tier only when that cannot be the answer — so a quiet site still gets
// its last 60 events, however old, and Live can still say "Last event 27 days
// ago" instead of going blank.
//
// `complete` is the proof the tier was enough. Ingest clamps occurred_at to at
// most 5 minutes after received_at, so anything received before the tier's
// floor occurred before floor + 5 minutes. When all 60 rows occurred after that,
// nothing outside the tier can be newer than any of them, and the 60 are the
// same 60 an unbounded read returns. $2 null is the last tier: no bound at all.
//
// NO BOT REPORTS (2026-10-04). `bot_filtered` is the tracker saying it dropped a
// crawler's page load (packages/tracker/src/tracker.ts) — not a person, and not a
// [removed when published: a note that named a real site or a private business detail]
// are left out here, inside the tier, so the 60 are 60 real events and a quiet
// site under a crawler widens to its real events instead of stopping at bots.
// Every reader of this route wants people: Live (LiveGrid), and the sidebar's
// "people on site" count, which already skipped rows with no session — and bot
// reports carry none.
//
// ITS OWN INDEX (migration 0208). idx_events_v2_live_recent is
// (workspace_id, occurred_at desc) where not is_internal and event_key <>
// 'bot_filtered' — this CTE's filter and order, word for word, so the plan is
// Limit <- Merge Append of ordered index scans that stops after 60 entries,
// instead of reading and sorting the whole day. Change the filter or the
// order here and the index stops applying
// (apps/web/tests/events-v2-live-recent-0208.test.ts). The received_at tier
// stays: it is what prunes the older partitions.
export const EVENTS_RECENT_LIMIT = 60;
export const EVENTS_RECENT_TIERS = ['1 day', '35 days', null];
// BESIDE THE ROWS (Live redesign, 2026-10-04). With bots out of the rows the
// page still has to say two things about them, and an error row has to say
// whose error it is:
//
//   bots     — bot loads set aside in the window the list covers: occurred at
//              or after the oldest listed event. The same received_at bound as
//              the rows (the tier), plus the clamp-derived one from that oldest
//              event, so it reads only the months the list itself reads.
// [removed when published: a note that named a real site or a private business detail]
//              wall clock like the rows, or null. Only such a report can change
//              what Live says about a quiet site ("the tracker is still
//              working — it reported a bot 10 hours ago"); an older one changes
//              nothing, so it is not looked for. Bounded the same two ways.
//   err      — on an exception or resource_error row only: { aside, why }, the
//              Errors room's own rule read off the event's issue (errors-sql.mjs's
//              lane, analyticsInsights.js isSetAside): owner ours, browser or
//              network, or status ignored, is set aside; an own visit ('own:'
//              fingerprint, Ruling R1) never counts; no issue yet is the site's,
//              never guessed at. `why` is the classifier's reason code, 'ours',
//              'ignored' or 'own'. Null on every other row.
export const EVENTS_RECENT_SQL = `
with e as (select occurred_at, event_key, path, device_type, country, session_id, issue_fingerprint from events_v2
    where workspace_id = $1 and not is_internal and event_key <> 'bot_filtered'
      and ($2::interval is null or received_at >= now() - $2::interval)
    order by occurred_at desc limit ${EVENTS_RECENT_LIMIT}),
r as (select e.*, case when e.event_key in ('exception', 'resource_error') then json_build_object(
      'aside', coalesce(e.issue_fingerprint like 'own:%', false)
        or coalesce(g.owner in ('ours', 'browser', 'network'), false) or coalesce(g.status = 'ignored', false),
      'why', case when e.issue_fingerprint like 'own:%' then 'own'
        when g.owner = 'ours' then 'ours'
        when g.owner in ('browser', 'network') then g.owner_reason
        when g.status = 'ignored' then 'ignored' end) end err
  from e left join issue_groups g on g.workspace_id = $1 and g.fingerprint = e.issue_fingerprint
  where g.owner is distinct from 'ours'), -- CVL-513(b): our own tag's failures are not the site's events
span as (select min(occurred_at) oldest, coalesce(max(occurred_at), '-infinity') newest from e)
select json_build_object(
  'events', (select coalesce(json_agg(json_build_object(
      't', to_char(r.occurred_at at time zone ${REPORT_TZ}, 'HH24:MI:SS'),
      'd', to_char(r.occurred_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD'),
      'key', r.event_key, 'path', r.path, 'device', r.device_type,
      'country', r.country, 'session', r.session_id, 'err', r.err
    ) order by r.occurred_at desc), '[]'::json) from r),
  'bots', (select count(*) from events_v2 b, span
    where b.workspace_id = $1 and not b.is_internal and b.event_key = 'bot_filtered'
      and ($2::interval is null or b.received_at >= now() - $2::interval)
      and b.received_at >= span.oldest - interval '5 minutes' and b.occurred_at >= span.oldest)::int,
  'lastBot', (select json_build_object(
      't', to_char(m.at at time zone ${REPORT_TZ}, 'HH24:MI:SS'),
      'd', to_char(m.at at time zone ${REPORT_TZ}, 'YYYY-MM-DD'))
    from (select max(b.occurred_at) at from events_v2 b, span
      where b.workspace_id = $1 and not b.is_internal and b.event_key = 'bot_filtered'
        and ($2::interval is null or b.received_at >= now() - $2::interval)
        and b.received_at >= span.newest - interval '5 minutes' and b.occurred_at > span.newest) m
    where m.at is not null)
) blob,
($2::interval is null or (select count(*) from e
    where e.occurred_at >= now() - $2::interval + interval '5 minutes') = ${EVENTS_RECENT_LIMIT}) complete`;

// /latest-page-views: the Setup wizard's proof (app audit 2026-09-30,
// 01-first-day/setup). "First visit" ticks when a real page view from the
// owner's site has reached us, and lists the five newest as the proof.
//
// PAGE VIEWS ONLY. /install-verify counts every key, bot reports included, and
// two crawler hits must not tell an owner that people are being measured. The
// owner's own visits (is_internal) are left out, as everywhere else.
//
// THE INDEX, NOT A SORT. idx_events_v2_ws_key_time (workspace_id, event_key,
// received_at desc) answers "the newest five page views" by reading a few
// entries per partition the 35-day window opens (EXPLAIN on prod 2026-10-04:
// Limit over a Merge Append of index scans, older months pruned). Ordered and
// "fresh" by ARRIVAL; each time shown is the visitor's own clock (occurred_at)
// [removed when published: a note that named a real site or a private business detail]
//
//   views  up to 5 { t, d, path }, newest arrival first
// [removed when published: a note that named a real site or a private business detail]
//   fresh  a page view reached us in the last day (sending, not silent)
//   ever   anything at all has arrived (bot reports included, own visits not):
//          false is the only case where "nothing has arrived yet" is true.
//          Read only when there is no page view, and it stops at the first row.
//   bots   bot_filtered_only (fix batch 2026-10-10): no page view and no other
//          real event in the 35 days, and at least one bot report. The tag ran
//          and set every visit aside; the wizard, Install and Live say so in one
//          sentence (install-copy.ts INSTALL_BOTS_ONLY). Read only when there is
//          no page view; each probe stops at its first row on the key index.
export const LATEST_PAGE_VIEWS_LIMIT = 5;
export const LATEST_PAGE_VIEWS_SQL = `
with v as (select occurred_at, received_at, path from events_v2
    where workspace_id = $1 and event_key = 'pageview' and not is_internal
      and received_at >= now() - interval '35 days'
    order by received_at desc limit ${LATEST_PAGE_VIEWS_LIMIT})
select json_build_object(
  'views', (select coalesce(json_agg(json_build_object(
      't', to_char(v.occurred_at at time zone ${REPORT_TZ}, 'HH24:MI:SS'),
      'd', to_char(v.occurred_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD'),
      'path', v.path
    ) order by v.received_at desc), '[]'::json) from v),
  'today', to_char(now() at time zone ${REPORT_TZ}, 'YYYY-MM-DD'),
  'fresh', coalesce((select max(received_at) from v) >= now() - interval '1 day', false),
  'ever', case when exists (select 1 from v) then true
    else exists (select 1 from events_v2 where workspace_id = $1 and not is_internal) end,
  'bots', case when exists (select 1 from v) then false
    else exists (select 1 from events_v2 where workspace_id = $1 and not is_internal
        and event_key = 'bot_filtered' and received_at >= now() - interval '35 days')
      and not exists (select 1 from events_v2 where workspace_id = $1 and not is_internal
        and event_key <> 'bot_filtered' and received_at >= now() - interval '35 days') end
) blob`;

// /install-live — Home's "Tag is live" switch (docs/design/HOME-FIRST-DATA-LIVE-2026-10-15.md).
// [removed when published: a note that named a real site or a private business detail]
// event most installs ever see, so it counts here (`own`) though every report leaves it out. Bot
// reports never count. No table count — idx_events_v2_ws_received inside a 35-day window.
// `ago_s` is the database's clock, so a visitor's skewed clock cannot say "in the future".
export const INSTALL_LIVE_LIMIT = 5;
export const INSTALL_LIVE_SQL = `
with e as (select received_at, event_key, path, is_internal from events_v2
    where workspace_id = $1 and event_key <> 'bot_filtered'
      and received_at >= now() - interval '35 days'
    order by received_at desc limit ${INSTALL_LIVE_LIMIT})
select json_build_object(
  'events', (select coalesce(json_agg(json_build_object(
      'key', e.event_key,
      'path', e.path,
      'own', e.is_internal,
      'ago_s', greatest(0, floor(extract(epoch from now() - e.received_at)))::int
    ) order by e.received_at desc), '[]'::json) from e)
) blob`;
