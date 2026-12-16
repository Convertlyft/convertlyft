import { REPORT_TZ } from './report-tz-sql.mjs';
import { CLICK_SEEN, aliasOf, trafficChannelOf } from './channel-sql.mjs';
// /replays and /replay: the recordings list and one recording's chunks. Split
// out of explore-sql.mjs (fix batch m3–4, 2026-10-05), which re-exports both.
// Plain .mjs, vendored to staging, imports only report-tz-sql.mjs and channel-sql.mjs.

// $2/$3 (nullable dates) filter on started_at.
/**
 * E7 (SPEED-SCALE-BUILD) — find the right recording. Params:
 * [removed when published: a note that named a real site or a private business detail]
 *   $6 segment (REPLAY_SEGMENTS or null) · $7 page · $8 device · $9 country · $10 source · $11 campaign
 *   $12 event key (a funnel step is an event) · $13/$14 keyset cursor (started_at, session_id) or null
 *   $15 sort ('friction' | 'newest', E8) · $16 the cursor's friction score (with $13/$14) or null
 *   $17 an error group's fingerprint (E10: the visits behind one Errors issue) or null
 *   $18 an element key (F6: the visits that clicked one heatmap element) or null
 * Pages of REPLAY_PAGE, newest first, one extra row read to say whether there is a next page.
 * Every events_v2 lookup is bounded below by the recording's own start (partition pruning,
 * scale review F6), and the base read is (workspace_id, started_at) on replay_recordings.
 */
export const REPLAY_PAGE = 50;
/**
 * The per-site daily recording safety net (owner 2026-10-20), as packages/db usage-counters.ts REPLAY_SITE_DAY_CAP
 * (this file runs untranspiled, so the number is repeated; a test holds the two equal).
 */
export const REPLAY_SITE_DAY_CAP = 50_000;
/** The starter segments (E7). */
export const REPLAY_SEGMENTS = ['rage', 'mobile', 'abandoned_checkout', 'error', 'ads', 'new_visitor'];
/** $4.. defaults: every recording, nobody asking, no segment, no filter, first page. */
export const REPLAYS_DEFAULTS = ['all', null, null, null, null, null, null, null, null, null, null, 'newest', null, null, null];
/** E8: the list's orders — most friction first (the room's default), or newest first. */
export const REPLAY_SORTS = ['friction', 'newest'];

export const REPLAYS_SQL = `
with page as (
  select rr.*, (case when $15::text = 'newest' then 0 else coalesce(rr.friction_score, -1) end) as sort_key, s.entry_path, s.exit_path, s.entry_device, s.event_count, s.engaged_ms, s.converted,
         s.crashed, ${trafficChannelOf('s')} as entry_channel, s.started_at as s_started, s.visitor_id
    from replay_recordings rr
    left join sessions s on s.workspace_id = $1 and s.session_id = rr.session_id
   where rr.workspace_id = $1
     -- CVL-473: a bot's recording is not a visit to watch (sessions.likely_bot, 0380).
     and not coalesce(s.likely_bot, false)
     -- [removed when published: a note that named a real site or a private business detail]
     and ($2::date is null or (rr.started_at >= ($2::date)::timestamp at time zone ${REPORT_TZ}
       and rr.started_at < ($3::date + 1)::timestamp at time zone ${REPORT_TZ}))
     and ($13::timestamptz is null or ((case when $15::text = 'newest' then 0 else coalesce(rr.friction_score, -1) end), rr.started_at, rr.session_id) < (coalesce($16::real, 0), $13::timestamptz, $14::text))
     and ($4::text <> 'unwatched' or $5::uuid is null or not exists (
           select 1 from replay_watched w where w.workspace_id = $1 and w.user_id = $5::uuid and w.session_id = rr.session_id))
     and ($8::text is null or s.entry_device = $8::text)
     and ($10::text is null or s.entry_utm_source = $10::text or (${trafficChannelOf('s')}) = $10::text)
     and ($11::text is null or s.entry_utm_campaign = $11::text)
     and ($7::text is null or s.entry_path = $7::text or s.exit_path = $7::text or exists (
           select 1 from events_v2 e where e.workspace_id = $1 and e.session_id = rr.session_id and e.path = $7::text
             and e.received_at >= rr.started_at - interval '1 day'))
     and ($9::text is null or exists (
           select 1 from events_v2 e where e.workspace_id = $1 and e.session_id = rr.session_id and e.country = $9::text
             and e.received_at >= rr.started_at - interval '1 day'))
     and ($17::text is null or exists (
           select 1 from events_v2 e where e.workspace_id = $1 and e.session_id = rr.session_id and e.issue_fingerprint = $17::text
             and e.received_at >= rr.started_at - interval '1 day'))
     and ($18::text is null or exists (
           select 1 from events_v2 e where e.workspace_id = $1 and e.session_id = rr.session_id
             and e.event_key = any(array['autocapture', 'rageclick', 'dead_click']) and e.properties->'spot'->>'k' = $18::text
             and e.received_at >= rr.started_at - interval '1 day'))
     and ($12::text is null or exists (
           select 1 from events_v2 e where e.workspace_id = $1 and e.session_id = rr.session_id and e.event_key = $12::text
             and e.received_at >= rr.started_at - interval '1 day'))
     and (case $6::text
       when 'mobile' then s.entry_device = 'mobile'
       when 'ads' then ${aliasOf(CLICK_SEEN, 's')} or lower(coalesce(s.entry_utm_medium, '')) in ('cpc', 'ppc', 'paid', 'paidsearch', 'paid_search', 'paidsocial', 'paid_social', 'display')
       when 'new_visitor' then s.visitor_id is not null and not exists (
           select 1 from sessions p where p.workspace_id = $1 and p.visitor_id = s.visitor_id and p.started_at < s.started_at)
       when 'rage' then exists (select 1 from events_v2 e where e.workspace_id = $1 and e.session_id = rr.session_id
           and not e.is_internal and e.event_key = 'rageclick' and e.received_at >= rr.started_at - interval '1 day')
       when 'error' then exists (select 1 from events_v2 e where e.workspace_id = $1 and e.session_id = rr.session_id
           and not e.is_internal and e.event_key = 'exception' and e.received_at >= rr.started_at - interval '1 day')
       when 'abandoned_checkout' then coalesce(s.converted, false) = false and exists (
           select 1 from events_v2 e where e.workspace_id = $1 and e.session_id = rr.session_id
             and e.path ~* '(checkout|cart|basket)' and e.received_at >= rr.started_at - interval '1 day')
       else true end)
   order by (case when $15::text = 'newest' then 0 else coalesce(rr.friction_score, -1) end) desc, rr.started_at desc, rr.session_id desc
   limit ${REPLAY_PAGE + 1}
),
r as (select *, coalesce(s_started, started_at) as s_started_at from page)
select json_build_object(
  'replays', (select coalesce(json_agg(json_build_object(
      'session', r.session_id,
      'startedAt', to_char(r.started_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD HH24:MI'),
      'seconds', greatest(0, extract(epoch from (r.last_at - r.started_at)))::int,
      'chunks', r.chunk_count, 'bytes', r.bytes, 'truncated', r.truncated,
      'entryPath', r.entry_path, 'device', r.entry_device, 'events', r.event_count,
      'engagedMs', r.engaged_ms, 'converted', r.converted, 'crashed', r.crashed,
      'exitPath', r.exit_path, 'channel', r.entry_channel,
      -- PARTITION BOUNDS (scale review 2026-10-06, F6): a visit's events are received after its own
      -- start, less the 5-minute ingest clamp; a day's slack before the earlier of the session's and the
      -- recording's start drops no row and skips every older month for each of the 100 rows.
      'country', (select e.country from events_v2 e
          where e.workspace_id = $1 and e.session_id = r.session_id and e.country is not null
          and e.received_at >= least(r.s_started_at, r.started_at) - interval '1 day' limit 1),
      'rage', (select count(*)::int from events_v2 e where e.workspace_id = $1
          and e.session_id = r.session_id and not e.is_internal and e.event_key = 'rageclick'
          and e.received_at >= least(r.s_started_at, r.started_at) - interval '1 day'),
      'dead', (select count(*)::int from events_v2 e where e.workspace_id = $1
          and e.session_id = r.session_id and not e.is_internal and e.event_key in ('dead_click', 'dead_swipe')
          and e.received_at >= least(r.s_started_at, r.started_at) - interval '1 day'),
      'errors', (select count(*)::int from events_v2 e where e.workspace_id = $1
          and e.session_id = r.session_id and not e.is_internal and e.event_key = 'exception'
          and e.received_at >= least(r.s_started_at, r.started_at) - interval '1 day'),
      -- The ones the Errors room placed in the owner's own code and has not set
      -- aside (packages/db/src/error-owner.ts, stored on the group at ingest).
      -- Only these turn the Crashed flag red (fix batch m3–4, Replays #9).
      'ownErrors', (select count(*)::int from events_v2 e join issue_groups g on g.workspace_id = $1
          and g.fingerprint = e.issue_fingerprint and g.owner = 'yours' and g.status <> 'ignored'
          where e.workspace_id = $1 and e.session_id = r.session_id and not e.is_internal and e.event_key = 'exception'
          and e.received_at >= least(r.s_started_at, r.started_at) - interval '1 day'),
      -- E7: whether the person asking has opened this recording.
      'watched', exists (select 1 from replay_watched w where w.workspace_id = $1 and w.user_id = $5::uuid and w.session_id = r.session_id),
      -- E8: the friction score the replay-friction job wrote (null until it has run).
      'friction', r.friction_score
    ) order by r.sort_key desc, r.started_at desc, r.session_id desc), '[]'::json)
    from (select * from r order by sort_key desc, started_at desc, session_id desc limit ${REPLAY_PAGE}) r),
  -- Owner 2026-10-20: whether the site reached the daily recording safety net this UTC day (the room says so).
  'cappedToday', (select count(*) >= ${REPLAY_SITE_DAY_CAP} from (select 1 from replay_recordings c where c.workspace_id = $1
      and c.started_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' limit ${REPLAY_SITE_DAY_CAP}) c),
  -- The cursor for the next page: the last row shown, when one more row exists.
  'next', (select case when count(*) > ${REPLAY_PAGE} then (
      select json_build_object('at', to_char(x.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'session', x.session_id, 'score', x.sort_key)
        from (select started_at, session_id, sort_key from r order by sort_key desc, started_at desc, session_id desc offset ${REPLAY_PAGE - 1} limit 1) x)
    end from r)
) blob`;

export const REPLAY_CHUNKS_SQL = `
select json_build_object(
  -- Chunk order is (occurred_at, page_id, seq), the order the pack and replayPlayback use: the
  -- tracker restarts seq on every page load, so seq alone interleaves pages (0269 review, M1).
  'chunks', (select coalesce(json_agg(c.payload order by c.occurred_at, c.page_id, c.seq), '[]'::json)
    from (select payload, occurred_at, page_id, seq from replay_chunks where workspace_id = $1 and session_id = $2
      order by occurred_at, page_id, seq limit 300) c),
  'meta', (select row_to_json(r) from (select
      to_char(started_at at time zone ${REPORT_TZ}, 'YYYY-MM-DD HH24:MI') started_at,
      greatest(0, extract(epoch from (last_at - started_at)))::int seconds,
      chunk_count, bytes, truncated,
      -- 0269: set once the chunks were packed into Storage; the server reads the object then.
      object_path,
      -- 0285 (E4): which recorder wrote it; 'rec1' keeps its uploads under object_path as a prefix.
      coalesce(to_jsonb(rr) ->> 'format', 'cvl') format
    from replay_recordings rr where workspace_id = $1 and session_id = $2) r)
) blob`;

/**
 * CVL-442 S12: what a recording's answer is built from, read fresh on every /replay (one primary-key row).
 * `settled`: no upload has landed for REPLAY_SETTLED_MINUTES. rec-ingest.ts storeRecUpload raises
 * upload_count and last_at (the function's own clock) BEFORE it stores the stylesheet blobs and the
 * object, and the put has no timeout of its own, so the gap is bounded only by the function's
 * lifetime: 300 s, Vercel's default ceiling (no maxDuration is set for /api/replay/rec), plus 60 s
 * for the function's clock against the database's. Packing is not a shortcut: an upload can still
 * land after a pack, and then last_at moves on. The 'cvl' format writes its chunk and its count in
 * one transaction, so it has no such gap; the same rule holds for it.
 */
export const REPLAY_SETTLED_MINUTES = 6;
export const REPLAY_STATE_SQL = `
select upload_count, chunk_count, coalesce(packed_at::text, '') packed,
       last_at < now() - interval '${REPLAY_SETTLED_MINUTES} minutes' settled
  from replay_recordings where workspace_id = $1 and session_id = $2`;

/** E7: the person opened this recording — one row, written once. */
export const REPLAY_WATCHED_SQL = `
insert into replay_watched (workspace_id, user_id, session_id) values ($1, $2::uuid, $3)
on conflict (workspace_id, user_id, session_id) do nothing`;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_RE = /^[\w.:-]{1,80}$/;
const TEXT = (v, max) => (v == null || v === '' ? null : String(v).slice(0, max));

/**
 * E7: /replays query → $2..$14, refusing anything malformed (a bad value is a 400, never a
 * guess). `caller.userId` is the person the wrapper verified; it is part of the cache key.
 */
export function replaysParams(url, caller = {}) {
  const q = url.searchParams;
  const from = q.get('from');
  const to = q.get('to') ?? from;
  if (from != null && (!DATE_RE.test(from) || !DATE_RE.test(to))) throw new Error('bad dates');
  const view = q.get('view') ?? 'all';
  if (view !== 'all' && view !== 'unwatched') throw new Error('bad view');
  const user = caller.userId && UUID_RE.test(caller.userId) ? caller.userId : null;
  const segment = TEXT(q.get('segment'), 40);
  if (segment && !REPLAY_SEGMENTS.includes(segment)) throw new Error('bad segment');
  const page = TEXT(q.get('page'), 300);
  if (page && !page.startsWith('/')) throw new Error('bad page');
  const device = TEXT(q.get('device'), 20);
  if (device && !['desktop', 'mobile', 'tablet'].includes(device)) throw new Error('bad device');
  const country = TEXT(q.get('country'), 10);
  if (country && !/^[A-Z]{2}$/.test(country)) throw new Error('bad country');
  const source = TEXT(q.get('source'), 100);
  const campaign = TEXT(q.get('campaign'), 100);
  const event = TEXT(q.get('event'), 60);
  if (event && !/^[\w:.-]{1,60}$/.test(event)) throw new Error('bad event');
  const beforeAt = TEXT(q.get('before'), 40);
  const beforeSession = TEXT(q.get('beforeSession'), 80);
  if ((beforeAt == null) !== (beforeSession == null)) throw new Error('bad cursor');
  if (beforeAt && (Number.isNaN(Date.parse(beforeAt)) || !SESSION_RE.test(beforeSession))) throw new Error('bad cursor');
  const sort = q.get('sort') ?? 'friction';
  if (!REPLAY_SORTS.includes(sort)) throw new Error('bad sort');
  const beforeScore = TEXT(q.get('beforeScore'), 20);
  if (beforeScore != null && (beforeAt == null || !Number.isFinite(Number(beforeScore)))) throw new Error('bad cursor');
  const fingerprint = TEXT(q.get('fingerprint'), 200);
  if (fingerprint && !/^[\w:.\/-]{1,200}$/.test(fingerprint)) throw new Error('bad fingerprint');
  const el = TEXT(q.get('el'), 30);
  if (el && !/^[0-9a-z]{0,14}\.[0-9a-z]{0,14}$/.test(el)) throw new Error('bad element');
  return [from ?? null, from == null ? null : to, view, user, segment, page, device, country, source, campaign, event, beforeAt, beforeSession, sort, beforeScore == null ? null : Number(beforeScore), fingerprint, el];
}

/** E9 (0289): "What to watch", the newest day's three picks, best first (scripts/replay-picks.ts writes them). */
export const PICKS_READ_SQL = `
select json_build_object('day', max(day)::text, 'picks', coalesce(json_agg(json_build_object(
    'rank', rank, 'session', session_id, 'reason', reason, 'summary', summary, 'payload', payload) order by rank), '[]'::json)) blob
  from replay_picks
 where workspace_id = $1 and day = (select max(day) from replay_picks where workspace_id = $1)`;

/* [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 *  Visits started over half an hour ago, so a recording still uploading is not read as missing.
 *  ponytail: last 1,000 only; a stored daily count if the owner wants it for the range on screen. */
export const RECORDED_SHARE_SQL = `with v as (
  select s.session_id from sessions s
   where s.workspace_id = $1 and s.started_at < now() - interval '30 minutes' and s.is_visit and not s.likely_bot and not s.is_internal
   order by s.started_at desc limit 1000)
select count(*)::int visits,
  count(*) filter (where exists (select 1 from replay_recordings r where r.workspace_id = $1 and r.session_id = v.session_id))::int recorded
  from v`;
