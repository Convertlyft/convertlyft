// CVL-388 S15a (design: Pane 3, s15-prep-p3.md): Traffic › Sources. The visits of report days [$2, $3] by source
// and landing page. $1 workspace · $2/$3 report days (the site's report zone, as /analytics and Home).
//
// The sources as Traffic names them (channel-sql.mjs TRAFFIC_SOURCE): nine always, the two AI codes — llm_referral
// (an AI answer's link) and ai_referral (an AI agent) — as one row, ai_tools; free shopping listings (organic_shopping)
// only where a site has such visits. A visit is one that STARTED in the window (is_visit, not internal, not a likely
// bot), the same visits Home and Traffic count.
//
// Two reads, one answer: raw `sessions`, and the hourly 'source_entry' rows (rollup-v389-grains.mjs, FLIP 2) up to
// the writer's sessions_through plus the raw visits after it. The rollup half is used only for a ready site whose
// session rows are at the FLIP 2 version, in a report zone of whole-hour offsets, for a window of at most
// ROLLUP_READ_MAX_DAYS days; otherwise STHRU is -infinity and the read is raw throughout (as page-types-sql.mjs's gate).
// The nightly parity check compares the two ('sources', rollup-parity-sql.mjs).
import { TRAFFIC_SOURCE, TRAFFIC_SOURCES } from './channel-sql.mjs';
import { HOUR_ALIGNED_SQL, ROLLUP_TZ, hoursOf, readDayStart, sthruHour } from './rollup-core-sql.mjs';
import { ROLLUP_SESSIONS_V_389 } from './rollup-write-sql.mjs';

/** Every source a row can carry; organic_shopping only where the window has such visits (SHOWN_WHEN_ANY). */
export const SOURCE_CODES = TRAFFIC_SOURCES;
export const SHOWN_WHEN_ANY = ['organic_shopping'];

const VISITS = `workspace_id = $1 and not is_internal and is_visit and not likely_bot`;
const rawRows = (from) => `select ${TRAFFIC_SOURCE} src, coalesce(entry_path, '') path, count(*)::int visits,
    (count(*) filter (where converted))::int conversions from sessions
  where ${VISITS} and started_at >= ${from} and started_at < ${readDayStart('$3::date + 1')} group by 1, 2`;

// rollup-read.mjs ROLLUP_READ_MAX_DAYS (pinned equal in rollup-sources-s15a.test.ts): imported, it would be a module cycle.
export const SOURCES_MAX_DAYS = 366;
// The writer's last whole day, only where the rollup half may be read (above). All time (MCP: -infinity..infinity)
// reads raw: an infinite date cannot be subtracted.
const STHRU = `coalesce((select sessions_through from rollup_state where workspace_id = $1 and status = 'ready'
  and tz = '${ROLLUP_TZ}' and sessions_v = ${ROLLUP_SESSIONS_V_389} and ${HOUR_ALIGNED_SQL}
  and case when isfinite($2::date) and isfinite($3::date) then $3::date - $2::date < ${SOURCES_MAX_DAYS} else false end), '-infinity'::date)`;

const RAW = rawRows(readDayStart('$2::date'));
const ROLL = `select src, path, sum(visits)::int visits, sum(conversions)::int conversions from (
    select k1 src, coalesce(k2, '') path, n visits, m conversions
      from rollup_hour where workspace_id = $1 and grain = 'source_entry'
        and ${hoursOf('$2::date', '$3::date')} and hour < ${sthruHour(STHRU)}
    union all
    ${rawRows(`greatest(${readDayStart('$2::date')}, ${sthruHour(STHRU)} at time zone 'UTC')`)}) r group by 1, 2`;

/**
 * What Traffic › Sources reads: per source its visits and results, and its landing pages (the top `limit`
 * by visits). `rows` is either read above.
 */
const answer = (rows, limit) => `with r as (${rows}),
s as (select src, sum(visits)::int visits, sum(conversions)::int conversions from r group by src),
p as (select *, row_number() over (partition by src order by visits desc, path) k from r)
select json_build_object(
  'sources', (select coalesce(json_agg(json_build_object('source', src, 'visits', visits, 'conversions', conversions)
      order by visits desc, src), '[]'::json) from s),
  'pages', (select coalesce(json_agg(json_build_object('source', src, 'path', path, 'visits', visits, 'conversions', conversions)
      order by src, k), '[]'::json) from p where k <= ${Number(limit)})) blob`;

/**
 * CVL-388 S5 (R-S5-B01): the visits of the same report days that came in direct and looked like bots (likely_bot),
 * left out of every visit count; cvl_sessions_summary says them on its direct row. Raw sessions only: the rollup
 * grains carry no bot count. $1 workspace · $2/$3 report days.
 */
export const LIKELY_BOTS_DIRECT_SQL = `select count(*)::int n from sessions
  where workspace_id = $1 and not is_internal and is_visit and likely_bot and ${TRAFFIC_SOURCE} = 'direct'
    and started_at >= ${readDayStart('$2::date')} and started_at < ${readDayStart('$3::date + 1')}`;

/**
 * CVL-921 S11 (owner ruling 2026-11-15): every likely-bot visit left out of the site's report days $2..$3, said on
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 *
 * CVL-926 (owner 15 Nov, "N visits with no activity"): `idle`, the visits the room does count that did nothing — no
 * [removed when published: a note that named a real site or a private business detail]
 * A's 30 days 413 ms against 377 ms for `n` alone, warm, on prod 16 Nov.
 */
export const LIKELY_BOTS_SQL = `select count(*) filter (where likely_bot)::int n,
    count(*) filter (where not likely_bot and engaged_ms = 0 and event_count <= 2)::int idle from sessions
  where workspace_id = $1 and not is_internal and is_visit
    and started_at >= ${readDayStart('$2::date')} and started_at < ${readDayStart('$3::date + 1')}`;

export const SOURCES_LIMIT = 50;
export const SOURCES_SQL = answer(ROLL, SOURCES_LIMIT);
export const SOURCES_RAW_SQL = answer(RAW, SOURCES_LIMIT);

/** The nightly parity pair: every (source, page) as `{ "source|path": [visits, results] }`. */
const asMap = (rows) => `select coalesce(json_object_agg(src || '|' || path, json_build_array(visits, conversions)
  order by src, path), '{}'::json) from (${rows}) x`;
export const SOURCES_PARITY_RAW_SQL = asMap(RAW);
export const SOURCES_PARITY_ROLLUP_SQL = asMap(ROLL);
