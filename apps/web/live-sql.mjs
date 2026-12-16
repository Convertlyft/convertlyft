// The three read-only SQL blobs the live server runs against convertlyft prod.
// Extracted from server.mjs so tests can execute them against the pglite harness.
// $1 = workspace uuid; ANALYTICS_SQL also takes $2/$3 = from/to dates (days in the site's report zone, K2).
// SUMMARY_SQL and WORKSPACES_SQL are in summary-sql.mjs (re-exported below).

// CVL-137: a dead click is meant to mean "you clicked and the page did nothing".
// Tapping WhatsApp or Call fires an autocapture click AND a contact_click, opens
// another app, and mutates nothing in-page — so the tracker's observer sees no
// response and emits dead_click on the site's best CTA. CVL-137 measured 21 of 21
// [removed when published: a note that named a real site or a private business detail]
// event.
//
// `packages/db/src/behavior.ts` already refuses these, but it classifies a
// DIFFERENT population: it derives dead clicks server-side from the autocapture
// row, so its window looks FORWARD from the click. Here the row is the tracker's
// own dead_click event, which `armDead()` sends DEAD_CLICK_MS after the click —
// the contact_click is already in the past. Ported forward-only, this filter
// catches nothing (measured on prod: 0 of 67). So the window is the same slack
// behaviour.ts allows, shifted back by the emission delay.
//
// These two numbers mirror DEAD_CLICK_MS in packages/tracker/src/tracker.ts and
// DEAD_CLICK_WINDOW_MS in packages/db/src/behavior.ts. This file is plain .mjs
// loaded by raw node, so it cannot import them; if either moves, move this too.
export const DEAD_CLICK_EMIT_DELAY_MS = 2500;
export const DEAD_CLICK_SLACK_MS = 1000;

// The events that count as "the page answered you", same set as
// DEAD_CLICK_RESPONSE_KEYS in behavior.ts minus the ones a delayed emission
// cannot speak to. form_abandon is deliberately absent there and here: the
// tracker sends it on teardown, not because the person got a response.
export const DEAD_CLICK_RESPONSE_KEYS = "'contact_click', 'outbound_click', 'file_download'";

// Scoped by workspace and session but NOT by the report window: an event that
// answers the click just outside the range is still an answer, and filtering the
// response population would let narrowing the date range CREATE dead clicks that
// never happened.
//
// The `received_at` line is the answer window's own floor, not the report's: the
// click is in ANALYTICS_SQL's window ($2), so an answer occurred no earlier than
// the window's first instant minus the look-back, and ingest clamps occurred_at
// to at most 5 minutes after received_at. It drops no answer and lets Postgres
// skip the months before the window. Used inside ANALYTICS_SQL and FRICTION_SQL
// (friction-sql.mjs), so the two pages drop the same clicks.
//
// MCP/API backlog 51 (2026-10-10): a click on a link with a real destination
// is answered too — it navigates, often to a page or site without the tag
// ("Sign in", "Continue with Google"), so nothing comes back to answer it. The
// tracker already treats a navigation or unload inside its wait as an answer.
// Mirrored in packages/db/src/behaviour-rules.ts, which the agent tools read;
// apps/mcp-server/tests/behaviour-consistency.test.ts holds the two together.
export const navigatesHref = (href) => `(coalesce(${href}, '') <> '' and coalesce(${href}, '') !~ '^(#|javascript:)')`;
export const deadClickNavigates = (a) => navigatesHref(`${a}.properties->'elements'->0->>'href'`);

/** The answered-dead-click predicate over a dead_click row aliased `a`, whose
 * [removed when published: a note that named a real site or a private business detail] */
export function deadClickAnswered(a, from) {
  return `(${deadClickNavigates(a)} or exists (
    select 1 from events_v2 r
    where r.workspace_id = ${a}.workspace_id
      and r.session_id = ${a}.session_id
      and r.event_id <> ${a}.event_id
      and r.event_key in (${DEAD_CLICK_RESPONSE_KEYS})
      and r.occurred_at >= ${a}.occurred_at - interval '${DEAD_CLICK_EMIT_DELAY_MS + DEAD_CLICK_SLACK_MS} milliseconds'
      and r.occurred_at <= ${a}.occurred_at + interval '${DEAD_CLICK_SLACK_MS} milliseconds'
      and r.received_at >= (${from}::date)::timestamp at time zone ${REPORT_TZ}
        - interval '${DEAD_CLICK_EMIT_DELAY_MS + DEAD_CLICK_SLACK_MS} milliseconds' - interval '5 minutes'))`;
}

export const DEAD_CLICK_ANSWERED = deadClickAnswered('f', '$2');

// THE PARTITION BOUND, and why it drops no row. events_v2 is partitioned by
// received_at, a month a partition; every read here filters on occurred_at,
// which on its own lets Postgres skip nothing. Ingest clamps occurred_at to at
// most 5 minutes AFTER received_at (packages/db/src/error-detail.ts,
// error-ingest.ts), so `occurred_at >= X` implies `received_at >= X - 5 minutes`
// and adding that bound selects the same rows. There is no clamp the other way
// (events arrive hours after they happened), so an UPPER received_at bound is
// never derived from an upper occurred_at bound. Pinned by
// apps/web/tests/events-partition-pruning.test.ts.

export const LIVE_SQL = `
with s as (
  select * from sessions
  where workspace_id = $1 and not is_internal and is_visit and not likely_bot
    and started_at >= date_trunc('day', now() at time zone ${REPORT_TZ}) at time zone ${REPORT_TZ}
)
select
  (select count(distinct visitor_id) from s)::int as visitors,
  (select count(*) from s)::int as sessions,
  (select count(*) filter (where converted) from s)::int as conversions,
  (select count(*) filter (where ${STORED_CHANNEL} = 'paid') from s)::int as paid,
  (select count(*) filter (where ${STORED_CHANNEL} = 'direct') from s)::int as direct,
  (select count(*) filter (where entry_device = 'mobile') from s)::int as mobile,
  (select count(*) filter (where entry_device = 'desktop') from s)::int as desktop,
  -- Today's slot of Home's channel and device tiles (2026-10-13): the same split as
  -- /summary's daily rows (summary-sql.mjs), so the patched day adds up.
  (select ${jsonEach('z', CHANNEL_CODES, 'c_')} from (select ${sumEach('ch', CHANNEL_CODES, 'c_')}
    from (select ${ENTRY_CHANNEL} ch from s) y) z) as channels,
  (select ${jsonEach('z', DEVICE_CODES, 'v_')} from (select ${sumEach('dv', DEVICE_CODES, 'v_')}
    from (select ${deviceClass('entry_device')} dv from s) y) z) as devices,
  (select count(*) from events_v2
    where workspace_id = $1 and not is_internal
      and occurred_at >= date_trunc('day', now() at time zone ${REPORT_TZ}) at time zone ${REPORT_TZ}
      and received_at >= (date_trunc('day', now() at time zone ${REPORT_TZ}) at time zone ${REPORT_TZ})
        - interval '5 minutes')::int as events,
  to_char(now() at time zone ${REPORT_TZ}, 'HH24:MI:SS') as at,
  -- C25: the sidebar badge's "people on the site now" — distinct real visits with an event in the
  -- last 5 minutes (NOW_MINUTES), bots and internal traffic left out: peopleNow()'s rule
  -- (liveStaleness.js), counted here so the badge reads one number instead of 60 rows. Ingest
  -- clamps occurred_at to at most 5 minutes after received_at (events-recent-sql.mjs), so a row
  -- that occurred in the last 5 minutes was received in the last 10: that bound finds it by index.
  (select count(distinct session_id) from events_v2
    where workspace_id = $1 and not is_internal and event_key <> 'bot_filtered' and session_id is not null
      and received_at >= now() - interval '10 minutes'
      and occurred_at >= now() - interval '5 minutes')::int as now
`;

// /summary and the tenant roster live in summary-sql.mjs; re-exported here so the server and every test keep importing them from this file.
export {
  SUMMARY_PAGES_LIMIT,
  SUMMARY_DEFAULT_DAYS,
  SUMMARY_MAX_DAYS,
  SUMMARY_SQL,
  WORKSPACES_SQL,
  summaryWindow,
  trafficWindow,
} from './summary-sql.mjs';
import { CHANNEL_CODES, CLICK_SEEN, DEVICE_CODES, ENTRY_CHANNEL, STORED_CHANNEL, deviceClass, jsonEach, shoppingSplitCtes, sumEach } from './channel-sql.mjs'; // the channel table counts AI traffic by its tag too
import { analyticsUnstitched } from './unstitched-orders-sql.mjs';
import { HEALTH_FIELDS, HEALTH_PAGES_CTES, HEALTH_VITALS_CTES } from './health-sql.mjs'; // Site health's part

export const ANALYTICS_SQL = `
with days as (select generate_series($2::date, $3::date, interval '1 day')::date d),
sess as (select * from sessions where workspace_id = $1 and not is_internal and is_visit and not likely_bot
    and started_at >= ${reportDayStart('$2::date')} and started_at < ${reportDayStart('$3::date + 1')}),
ev as (select * from events_v2 where workspace_id = $1 and not is_internal
    and occurred_at >= ${reportDayStart('$2::date')} and occurred_at < ${reportDayStart('$3::date + 1')}
    and received_at >= ($2::date)::timestamp at time zone ${REPORT_TZ} - interval '5 minutes'),
ch as (select ${ENTRY_CHANNEL} channel, count(*) sessions,
    count(*) filter (where converted) conversions,
    count(*) filter (where ${CLICK_SEEN}) with_click_id
  from sess group by 1),
${shoppingSplitCtes(reportDayStart('$2::date'), reportDayStart('$3::date + 1'))},
utm as (select entry_utm_source src, entry_utm_campaign campaign, count(*) sessions,
    count(*) filter (where converted) conversions
  from sess where entry_utm_source is not null group by 1, 2 order by count(*) desc, 1, 2 limit 10),
scr as (select (properties->>'depth')::int depth, count(*) n
  from ev where event_key = 'scroll' group by 1),
contact as (select coalesce(properties->>'method', 'other') method, path, count(*) n
  from ev where event_key = 'contact_click' group by 1, 2 order by count(*) desc, 1, 2 limit 10),
cmeth as (select coalesce(properties->>'method', 'other') method, count(*) n
  from ev where event_key = 'contact_click' group by 1),
-- THE friction population: every Friction number (table, totals, trend) reads
-- this and nothing else. eventDaily's dead_click counts the answered ones too.
fev as (${ROLLUP_V388
    // CVL-388 S5 (flag on): a dead swipe on a phone is a stuck click — counted as one, under its kind.
    ? `select f.event_id, case when f.event_key = 'dead_swipe' then 'dead_click' else f.event_key end event_key, f.path,
        f.session_id, f.occurred_at, f.properties, f.device_type, f.country from ev f
  where f.event_key in ('rageclick', 'dead_swipe')
     or (f.event_key = 'dead_click' and not ${DEAD_CLICK_ANSWERED})`
    : `select * from ev f
  where f.event_key = 'rageclick'
     or (f.event_key = 'dead_click' and not ${DEAD_CLICK_ANSWERED})`}),
fdaily as (select event_key, (occurred_at at time zone ${REPORT_TZ})::date d, count(*) n
  from fev group by 1, 2),
friction as (select event_key, path, count(*) n,
    ${sampleOf(`left(properties->'elements'->0->>'text', 90)`, `left(${elementNameSql("properties->'elements'->0")}, 90)`)} sample_text,
    ${sampleOf('true', `${elementTextSql("properties->'elements'->0")} is not null`)} sample_quote, -- false: a name, never quoted
    ${sampleOf(`properties->'elements'->0->>'tag'`)} sample_tag, ${sampleOf(`properties->>'target_interactive' = 'true'`)} sample_interactive, -- CVL-399 #9
    (array_agg(json_build_object('sessionId', session_id,
        'element', left(${elementNameSql("properties->'elements'->0")}, 90), 'quote', ${elementTextSql("properties->'elements'->0")} is not null) order by occurred_at desc, event_id) -- CVL-562: named; quote = own words
      filter (where session_id is not null
        -- Recorded visits only: each sample opens a recording (fix batch m3–4, Replays #8).
        and exists (select 1 from replay_recordings r where r.workspace_id = $1 and r.session_id = fev.session_id)))[1:3] samples
  from fev group by 1, 2 order by count(*) desc, 1, 2 limit 50),
outb as (select properties->>'href' href, count(*) n,
    mode() within group (order by path) path
  from ev where event_key = 'outbound_click' group by 1 order by count(*) desc, 1 limit 25),
${HEALTH_VITALS_CTES}
cd as (select (occurred_at at time zone ${REPORT_TZ})::date d, count(*) n
  from ev where event_key = 'contact_click' group by 1),
-- Blocked scripts and beacons. Both extra columns come from the row itself:
-- session_id is on every event, and the tracker sends path on every
-- resource_error. Neither is modelled.
--
-- PEOPLE, NOT JUST FAILURES. One session can fail the same script ten times, so
-- a failure count is not a headcount — and the finding that quotes it has to be
-- able to say which it means.
resp as (select properties->>'url' url, nullif(properties->>'path', '') path,
    count(*) n
  from ev where event_key = 'resource_error' and properties->>'path' is not null group by 1, 2),
-- Top ten scripts by failures, with the worst PAGE for each one hung off it.
-- Grouping by (url, path) instead would have changed what the limit means and
-- what row 272 hands its readers; this keeps the row shape and adds to it.
--
-- Grouped by the stored issue fingerprint, not the raw URL: the classifier's
-- identity for a failure (which folds in status/owner for a request, per
-- errors-room-2026-09-25.md Q18) is what an issue actually is, not the bare
-- URL text. A row with no fingerprint yet (nothing has classified it) falls
-- back to grouping by URL, so nothing pre-backfill silently disappears. An
-- owner's own visit ('own:'-prefixed fingerprint) is excluded, same as every
-- other reader of this column.
-- status travels with owner: errors-sql.mjs's own lane (:62) treats an issue
-- as set aside when owner is one of ours/browser/network OR status is
-- 'ignored' — the owner's own "set aside" in the Errors room leaves owner
-- untouched and only flips status, so a reader that skips status keeps
-- showing a dismissed issue as a real failure.
res as (select r.url, r.n, r.people, r.owner, r.status, tp.path top_path, tp.n top_path_n, r.gk
  from (select mode() within group (order by e.properties->>'url') url, coalesce(e.issue_fingerprint, e.properties->>'url') gk,
        count(*) n, count(distinct e.session_id) people,
        mode() within group (order by g.owner) owner,
        mode() within group (order by g.status) status
      from ev e
      left join issue_groups g on g.workspace_id = $1 and g.fingerprint = e.issue_fingerprint
      where e.event_key = 'resource_error'
        and (e.issue_fingerprint is null or e.issue_fingerprint not like 'own:%')
        and g.owner is distinct from 'ours' -- CVL-513(b): our own tag's failures are not the site's
      -- The url tiebreaker, then the group's own key: one url can be two issues.
      group by gk order by count(*) desc, 1, gk limit 10) r
  left join lateral (select path, n from resp
      where resp.url = r.url and resp.path is not null
      order by n desc, path limit 1) tp on true),
-- Forms S1b (form-purpose-sql.mjs): a form the registry names as not a form leaves the per-key counts.
edaily as (select event_key, (occurred_at at time zone ${REPORT_TZ})::date d, count(*) n
  from ev e where not ${notAFormEvent('e')} group by 1, 2),
ekeys as (select distinct event_key from edaily),
-- owner reads the classifier's own stored column via the event's fingerprint,
-- instead of casting in_app here — that cast crashed on a forged value and
-- called anything not explicitly in-app a browser extension, which is the
-- false statement Q13/§13.3 retires. status travels alongside owner for the
-- same reason as the res CTE above. owner_source names WHO placed it — an
-- owner placed by the classifier is the only case the UI marks "estimated". The
-- stored value 'jev' is internal (owner ruling 2026-10-14): it leaves as 'estimate'.
exc as (select e.properties->>'message' message, count(*) n,
    mode() within group (order by g.owner) owner,
    mode() within group (order by g.status) status,
    mode() within group (order by case when g.owner_source = 'jev' then 'estimate' else g.owner_source end) owner_source,
    -- The issue the message mostly belongs to, so What to do opens that error (fix batch m3–4, #5).
    mode() within group (order by g.fingerprint) fingerprint
  from ev e
  left join issue_groups g on g.workspace_id = $1 and g.fingerprint = e.issue_fingerprint
  where e.event_key = 'exception'
    and (e.issue_fingerprint is null or e.issue_fingerprint not like 'own:%')
    and g.owner is distinct from 'ours' -- CVL-513(b)
  group by 1 order by count(*) desc, 1 limit 10),
${HEALTH_PAGES_CTES}
-- The sessions that threw an error from the site's own code (crashedOwnSessions
-- [removed when published: a note that named a real site or a private business detail]
-- [removed when published: a note that named a real site or a private business detail]
-- the whole \`sess\` tuplestore once per exception row — 1.2 s added to the read.
-- Materialized, the join is between 43 and 562 rows: about 0.2 s.
own_crash as materialized (select distinct e.session_id from ev e
  join issue_groups g on g.workspace_id = $1 and g.fingerprint = e.issue_fingerprint
  where e.event_key = 'exception' and g.owner = 'yours' and g.status is distinct from 'ignored')
select json_build_object(
  'channels', (select coalesce(json_agg(json_build_object('channel', channel, 'sessions', sessions,
      'conversions', conversions, 'withClickId', with_click_id) order by sessions desc, channel), '[]'::json) from ch_split),
  'utm', (select coalesce(json_agg(json_build_object('source', src, 'campaign', campaign,
      'sessions', sessions, 'conversions', conversions) order by sessions desc, src, campaign), '[]'::json) from utm),
  'utmSessions', (select count(*) from sess where entry_utm_source is not null),
  'scroll', (select coalesce(json_agg(json_build_object('depth', depth, 'n', n) order by depth), '[]'::json) from scr),
  'engagedMedianMs', (select percentile_cont(0.5) within group (order by engaged_ms) from sess where engaged_ms > 0),
  'engagedSessions', (select count(*) from sess where engaged_ms > 0),
  'sessions', (select count(*) from sess), 'unstitched', ${analyticsUnstitched(reportDayStart('$2::date'), reportDayStart('$3::date + 1'))}, -- CVL-921 S5
  'contact', (select coalesce(json_agg(json_build_object('method', method, 'path', path, 'n', n) order by n desc, method, path), '[]'::json) from contact),
  'contactMethods', (select coalesce(json_agg(json_build_object('method', method, 'n', n) order by n desc, method), '[]'::json) from cmeth),
  'friction', (select coalesce(json_agg(json_build_object('kind', event_key, 'path', path, 'n', n,
      'sampleText', sample_text, 'sampleQuote', sample_quote,
      'sampleTag', sample_tag,
      'sampleInteractive', sample_interactive,
      'samples', coalesce(array_to_json(samples), '[]'::json),
      'devices', (select jsonb_object_agg(z.k, z.c) from (select coalesce(e2.device_type, 'unknown') k, count(*) c
          from fev e2 where e2.event_key = friction.event_key and e2.path is not distinct from friction.path group by 1) z),
      'countries', (select jsonb_object_agg(z.k, z.c) from (select coalesce(e2.country, 'unknown') k, count(*) c
          from fev e2 where e2.event_key = friction.event_key and e2.path is not distinct from friction.path group by 1) z))
      order by n desc, event_key, path), '[]'::json) from friction),
  -- Same shape as eventDaily, cut from fev, and not capped at 50 rows.
  'frictionDaily', (select coalesce(json_agg(json_build_object('key', k.event_key, 'daily',
      (select json_agg(coalesce(fd.n, 0) order by days.d)
        from days left join fdaily fd on fd.d = days.d and fd.event_key = k.event_key))
      order by k.event_key), '[]'::json) from (select distinct event_key from fdaily) k),
  'outbound', (select coalesce(json_agg(json_build_object('href', href, 'n', n, 'path', path) order by n desc, href), '[]'::json) from outb),
${HEALTH_FIELDS}
  'contactDaily', (select coalesce(json_agg(coalesce(cd.n, 0) order by days.d), '[]'::json)
    from days left join cd using (d)),
  'eventDaily', (select coalesce(json_agg(json_build_object('key', ekeys.event_key, 'daily',
      (select json_agg(coalesce(ed.n, 0) order by days.d)
        from days left join edaily ed on ed.d = days.d and ed.event_key = ekeys.event_key))
      order by ekeys.event_key), '[]'::json) from ekeys),
  -- Additive: url and n are unchanged for the readers that already have
  -- them; people and the top page are new.
  'resourceErrors', (select coalesce(json_agg(json_build_object('url', url, 'n', n,
      'people', people, 'owner', owner, 'status', status, 'topPath', top_path, 'topPathN', top_path_n)
      order by n desc, url, gk), '[]'::json) from res),
  'exceptions', (select coalesce(json_agg(json_build_object('message', message, 'n', n, 'owner', owner,
      'status', status, 'ownerSource', owner_source, 'fingerprint', fingerprint,
      'browsers', (select jsonb_object_agg(z.k, z.c) from (select
          coalesce(nullif(trim(concat(e2.properties->>'browser', ' ', e2.properties->>'browser_version')), ''), 'unknown') k,
          count(*) c from ev e2 where e2.event_key = 'exception'
          and e2.properties->>'message' is not distinct from exc.message group by 1) z),
      'oses', (select jsonb_object_agg(z.k, z.c) from (select coalesce(e2.properties->>'os', 'unknown') k, count(*) c
          from ev e2 where e2.event_key = 'exception'
          and e2.properties->>'message' is not distinct from exc.message group by 1) z))
      order by n desc, message), '[]'::json) from exc),
  'crashedSessions', (select count(*) filter (where crashed) from sess),
  -- Crashed sessions that hit an error from the site's OWN code (fix batch
  -- modules 3-4): the classifier's stored owner (packages/db/src/error-owner.ts),
  -- read through the event's fingerprint the way the Errors room reads it, and
  -- not one the owner set aside there (status 'ignored'). crashedSessions above
  -- also counts sessions whose only errors are set aside — browser, extension,
  -- network, Convertlyft's own — and stays as it is for the weekly insight engine.
  'crashedOwnSessions', (select count(*) from sess s
    join own_crash o on o.session_id = s.session_id where s.crashed),
  'at', to_char(now() at time zone ${REPORT_TZ}, 'HH24:MI:SS')
) blob
`;
import { REPORT_TZ, reportDayStart } from './report-tz-sql.mjs';
import { ROLLUP_V388 } from './rollup-flag.mjs';
import { notAFormEvent } from './form-purpose-sql.mjs';
import { elementNameSql, elementTextSql } from './element-name-sql.mjs';
function sampleOf(withText, withoutText = withText) { // CVL-562 part 2: newest click with text; with none, newest with a visit (rollup: newest sample)
  const t = `properties->'elements'->0->>'text' is not null`, o = 'order by occurred_at desc, event_id';
  return `case when count(*) filter (where ${t}) > 0 then (array_agg(${withText} ${o}) filter (where ${t}))[1] else (array_agg(${withoutText} ${o}) filter (where session_id is not null))[1] end`; }

// The connections ledger for one workspace (connect-server's sibling read).
// Row-per-row (not a blob): provider, custody, status, environment, the picked
// asset, and revoke_incomplete derived from the revoke stamp — the same
// derivation the old app's channels payload used.
//
// $2 IS THE ENVIRONMENT, AND IT IS NOT OPTIONAL. `connections` is keyed
// (workspace_id, provider, environment), so one workspace can hold two `github`
// rows — a production one this service's sibling writes, and a development one
// left by somebody's local run. connect-server has always read exactly one
// environment (`listConnections`, lib/connections-store.ts); this read did not,
// and `order by provider asc` does not break the tie between two rows that
// share a provider. The card could therefore pick the stale row and say "Not
// connected" while Push and the repository picker — reading through
// connect-server — worked perfectly. OBS-38(a).
//
// Filtering here rather than in the card is deliberate: the Connections page
// falls back to this same payload, so a fix in one component would have moved
// the bug rather than closed it.
export const CONNECTIONS_SQL = `
select provider, custody, status, environment, asset_ref, asset_label,
  to_char(connected_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as connected_at,
  to_char(last_ok_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as last_ok_at,
  (revoke_requested_at is not null) as revoke_incomplete,
  to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as updated_at
from connections
where workspace_id = $1 and environment = $2
order by provider asc
`;

// "Is the tracking snippet actually sending?", measured from events we RECEIVED
// rather than from the file we pushed.
//
// COPIED VERBATIM from the MCP tool `cvl_install_verify`
// (apps/mcp-server/lib/tools/core.ts) so the dashboard and an AI assistant
// cannot answer the same question two different ways. apps/web/tests/
// install-verify-surface.test.ts asserts the two texts still match; if you
// change one, change both.
//
// Three cases fall out of the two readings, and telling them apart is the whole
// point: sending now (events_24h > 0) / sent before but silent for a day (none
// in 24 hours, but a last event) / never arrived at all (no last event). A
// person staring at a zero cannot otherwise distinguish "nothing happened" from
// "nothing arrived". OBS-40.
//
// BOUNDED (2026-10-04). This used to count the workspace's whole history on
// every Home load — every monthly partition — for an all-time total that only
// ever needed to be "more than zero". It now reads the last day, which is the
// only partition a sending site needs: the newest event of a site that sent one
// in the last 24 hours is in that day. Only a site with nothing in the last day
// falls through to the all-time max (COALESCE never evaluates it otherwise). The
// 24-hour count and the last event's time mean exactly what they did; the
// all-time count is gone.
// CVL-500 (2026-10-26): the owner's OWN visits, read apart (own_last_event_at, own_events_24h).
// A new site whose only visit was its owner's read "nothing ever arrived", and Traffic said "Check your
// install" to a tag that worked. The two columns above mean exactly what they did. An own visit is an
// internal PAGEVIEW ON THE SITE'S OWN HOST (www. aside): ingest also marks anyone on our /try practice
// page internal, and that proves the tag ran on our page, not the owner's site (review, 2026-10-26). No
// address saved, no own visit. The own pair has the same bounded shape: the last day first, and the
// all-time max only for a site from which no visitor ever arrived — a sending site is still answered from
// the last day alone. tagStateOf (packages/db/src/install-copy.ts) applies the visitors' freshness rule.
export const INSTALL_VERIFY_SQL = `with recent as (select occurred_at from events_v2
         where workspace_id = $1 and not is_internal
           and occurred_at > now() - interval '24 hours'
           and received_at > now() - interval '24 hours' - interval '5 minutes'),
     site as (select regexp_replace(lower(substring(
         case when btrim(site_url) ~* '^[a-z][a-z0-9+.-]*://' then btrim(site_url) else 'https://' || btrim(site_url) end
         from '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:@]+)')), '^www[.]', '') as host
         from workspaces where id = $1),
     own as (select occurred_at from events_v2
         where workspace_id = $1 and is_internal and event_key = 'pageview'
           and occurred_at > now() - interval '24 hours'
           and received_at > now() - interval '24 hours' - interval '5 minutes'
           and right('.' || regexp_replace(lower(substring(properties->>'url' from '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:@]+)')), '^www[.]', ''), length((select host from site)) + 1) = '.' || (select host from site)),
     sent as (select coalesce((select max(occurred_at) from recent),
         (select max(occurred_at) from events_v2 where workspace_id = $1 and not is_internal)) as at)
select (select at from sent)::text as last_event_at,
       (select count(*) from recent)::int as events_24h,
       coalesce((select max(occurred_at) from own),
         case when (select at from sent) is null
           then (select max(occurred_at) from events_v2 where workspace_id = $1 and is_internal and event_key = 'pageview'
             and right('.' || regexp_replace(lower(substring(properties->>'url' from '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:@]+)')), '^www[.]', ''), length((select host from site)) + 1) = '.' || (select host from site)) end)::text as own_last_event_at,
       (select count(*) from own)::int as own_events_24h`;

// The insight engine's register for one workspace (CVL insight matrix).
// The weekly job (`scripts/insight-cron.ts`) writes the rows; the only other
// writer is the owner's own handling of a row (`markInsight`, over
// connect-server), which is why this query has to read four buckets, not one.
//
//   items      open + regressed — the live conditions, the working list
//   completed  acted — the owner says they did it
//   dismissed  ignored — the owner says not now
//   resolved   the weekly check stopped raising it, last 28 days — NOT a
//              verdict that it was fixed: it did not fire, was held back, or
//              had no reading. Each row says which (resolved_reason, 0271).
//
// COMPLETED IS NOT RESOLVED, and the split is the whole point. A ticket the
// owner ticked is not gone until the number it named moves, so `acted` leaves
// the working list (which is what was asked for) but keeps its verdict, and the
// card reports it as "you marked this done, we have not confirmed it yet".
// Filing it under resolved would be us claiming a result nobody measured.
//
// Dismissed rows come back too, with the key needed to restore them: a
// dismissal the owner cannot find again is a trap, not a feature.
//
// The six operator-contract columns (0112) are selected here because they are
// selected NOWHERE ELSE — `persistRun` writes lane/evidence_class/claim_class/
// lane_state/below_floor/refusal_guard and this query used to drop all six on
// the floor. The client-side fix-prompt builder cannot state a provenance the
// payload never carried, and law 3 says the provenance travels with the claim.
export const INSIGHTS_SQL = `
with proj as (
  -- ONE projection, three buckets. It used to be built full for the working
  -- list and slim for the two buckets, and that was a correctness bug, not a
  -- saving: "Put back" moves the row the client already has, so a restored
  -- finding arrived back on the list as a shell — no evidence, no evidence
  -- class, and NO refusal guard, with nothing in the brief admitting any of it
  -- was missing. A stripped brief that is shape-identical to a complete one is
  -- the worst thing this card can hand an agent.
  select i.stable_key, i.status, i.rank, i.resolved_at,
    json_build_object(
      'stableKey', i.stable_key, 'ruleId', i.rule_id, 'surface', i.surface,
      'severity', i.severity, 'title', i.title, 'body', i.body, 'fix', i.fix,
      'subject', i.subject, 'subjectKind', i.subject_kind,
      'evidence', i.evidence, 'metricName', i.metric_name, 'metricValue', i.metric_value,
      'denominator', i.denominator, 'rate', i.rate, 'confidence', i.confidence,
      'impactSessions', i.impact_sessions, 'impactValue', i.impact_value,
      'impactNote', i.impact_note, 'effort', i.effort, 'score', i.score, 'rank', i.rank,
      'status', i.status, 'verdict', i.verdict, 'history', i.history,
      'predictedMetric', i.predicted_metric, 'predictedDirection', i.predicted_direction,
      'verifyAfter', i.verify_after::text,
      -- The operator contract (0112). Nullable on purpose: a row written before
      -- the contract existed does not know its lane, and null must stay null.
      'lane', i.lane, 'evidenceClass', i.evidence_class, 'claimClass', i.claim_class,
      'laneState', i.lane_state, 'belowFloor', i.below_floor, 'refusalGuard', i.refusal_guard,
      -- #4/#5 (0271): the strength chip, and a row whose check did not run.
      'strength', i.strength, 'strengthBasis', i.strength_basis, 'notRechecked', i.not_rechecked,
      'firstSeen', to_char(i.first_seen_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD'),
      'weeksOpen', greatest(0, floor(extract(epoch from (now() - i.first_seen_at)) / 604800))::int
    ) j
  from insights i where i.workspace_id = $1
)
select json_build_object(
  'items', (select coalesce(json_agg(j order by rank, stable_key), '[]'::json)
    from proj where status in ('open', 'regressed')),
  -- The owner ticked these off. NOT filed as resolved: a ticket somebody ticked
  -- is not gone until the number it named moves, and the verdict inside each
  -- row is what keeps "you said you did it" apart from "we watched it move".
  'completed', (select coalesce(json_agg(j order by rank, stable_key), '[]'::json)
    from proj where status = 'acted'),
  -- The owner hid these. The stable key inside each row is the restore path.
  'dismissed', (select coalesce(json_agg(j order by rank, stable_key), '[]'::json)
    from proj where status = 'ignored'),
  -- Resolved stays slim and stays separate: it is a notice that something went
  -- away, not a row anybody acts on, and nothing restores from it.
  'resolved', (select coalesce(json_agg(json_build_object(
      'stableKey', i.stable_key, 'title', i.title, 'surface', i.surface,
      'verdict', i.verdict,
      'resolvedAt', to_char(i.resolved_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD'),
      -- #5 (0271): why it left and what it read then. Null before 0271.
      'resolvedReason', i.resolved_reason, 'resolvedReading', i.resolved_reading
    ) order by i.resolved_at desc, i.stable_key), '[]'::json)
    from insights i where i.workspace_id = $1 and i.status = 'resolved'
      and i.resolved_at > now() - interval '28 days'),
  'run', (select json_build_object('from', r.window_from::text, 'to', r.window_to::text,
      'issued', r.issued, 'suppressed', r.suppressed,
      -- Surfaces the engine had nothing to look at. The card needs these to
      -- keep "we cannot measure this yet" apart from "this page is clean".
      'absentSurfaces', coalesce(r.absent_surfaces, '{}'),
      -- #5 (0271): held back BY REASON ({} before 0271), and the tiers mode.
      'suppressedBreakdown', r.suppressed_breakdown, 'tiersMode', r.tiers_mode,
      'computedAt', to_char(r.computed_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD HH24:MI'))
    -- CVL-530: the last WEEKLY run: a crawl-day run (after_crawl) only tops up new findings, it is not a review.
    from insight_runs r where r.workspace_id = $1 and r.run_kind = 'weekly' order by r.computed_at desc, r.id limit 1)
) blob
`;
