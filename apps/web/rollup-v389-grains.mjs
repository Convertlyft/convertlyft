// CVL-388 FLIP 2 (CVL_ROLLUP_V389): the rollup grains that ride the second flip, one entry per slice. Read only by
// rollup-write-sql.mjs build(…, v389 = true), so with the flag off the plain and V388 statements are byte-identical
// (and so are their rule versions: no daytime rebuild). Owner of the flag, the versions and the flip night: the
// Orchestrator (388-migrations.txt FLIPS) — ask before adding an entry; add its parity endpoint in the same PR.
//
// EVENT_GRAINS: (ctx) => one or more `union all select '<grain>', d, k1, k2, k3, n, m, ids, cut, latest from s …`
//   lines, appended to the event slice's `add` CTE (rows of the slice's events `s`; ctx = { SESSIONS, VISITORS,
//   NO_IDS, co } — the sketch expressions build() uses).
// DAY_GRAINS: { grain, grains?, sql: (ctx) => statement } — a day-replace grain in rollup_hour, re-derived whole for
//   the visit days in ($2, $3] after the session grains (rollup-writer.mjs deriveDays), cleared and reset with them.
//   `grains` names every grain one statement writes, when it writes more than its `grain` (CVL-516).
import { TRAFFIC_SOURCE } from './channel-sql.mjs';
import { dayStart } from './rollup-core-sql.mjs';
import { ERRORS_HOME_VISIT, RECORDINGS_HOME_VISIT } from './rollup-flag.mjs';

export const EVENT_GRAINS = [];

// CVL-388 S15a (design: Pane 3, s15-prep-p3.md): Traffic › Sources — the visits by (source, landing page), so a
// source's landing pages are read from the rollup on any site. One row per bucket and (source, entry page): k1 the
// source as Traffic names it (channel-sql.mjs TRAFFIC_SOURCE: AI codes as one, free shopping listings split out),
// k2 entry_path, n visits, m those that converted. Its own read of `sessions` (the day-replace's visits: SESS_SRC's
// filter), as SESS_SRC carries no detail channel. Read by apps/web/sources-sql.mjs; parity endpoint 'sources'.
export const DAY_GRAINS = [
  {
    grain: 'source_entry',
    sql: ({ TT, B }) => `insert into ${TT.events} (workspace_id, grain, ${TT.col}, k1, k2, k3, n, m)
select $1, 'source_entry', ${B.of('started_at')}, ${TRAFFIC_SOURCE}, entry_path, null, count(*), count(*) filter (where converted)
from sessions where workspace_id = $1 and not is_internal and is_visit and not likely_bot
  and started_at >= ${dayStart('$2::date + 1')} and started_at < ${dayStart('$3::date + 1')}
group by 3, 4, 5`,
  },
];

// ── CVL-388 S20-2 (Pane 8): the Errors room on rollups (apps/web/errors-sql.mjs errorsRoomRollupSql) ─────────────
// `issue`         k1 fingerprint (own visits' 'own:' rows left out), k2 path, k3 device; n events; sessions sketch.
// `issue_people`  k1 fingerprint; n events; visitors sketch (one ids column holds one id type).
EVENT_GRAINS.push((ctx) => `
  union all select 'issue', d, fp, path, coalesce(device_type, 'unknown'), count(*), 0, ${ctx.SESSIONS}, null
    from s where fp is not null and fp not like 'own:%' and k in ('exception', 'resource_error') group by 2, 3, 4, 5
  union all select 'issue_people', d, fp, null, null, count(*), 0, ${ctx.VISITORS}, null
    from s where fp is not null and fp not like 'own:%' and k in ('exception', 'resource_error') group by 2, 3`);

// `issue_stayed`  the visits that spent time on the page (sessions.engaged_ms > 0) and hit the error: a day-replace
// grain, re-derived whole for the errors that HAPPENED on the days ($2, $3] (the hour bucket is the error's own UTC
// hour, so the shared clear forgets exactly those days). Those days are at most sessions_through, so every visit they
// belong to has ended and its engaged time is final. k1 fingerprint, k2 's' (sessions sketch) | 'v' (visitors).
const STAYED_SRC = (B) => `with e as (select ${B.of('e.occurred_at')} d, e.issue_fingerprint fp,
    e.session_id, e.visitor_id
  from events_v2 e join sessions s on s.workspace_id = $1 and s.session_id = e.session_id and s.engaged_ms > 0
    and s.started_at >= ${dayStart('$2::date + 1')} - interval '1 day'
  where e.workspace_id = $1 and not e.is_internal and e.event_key in ('exception', 'resource_error')
    and e.issue_fingerprint is not null and e.issue_fingerprint not like 'own:%'
    and e.occurred_at >= ${dayStart('$2::date + 1')} and e.occurred_at < ${dayStart('$3::date + 1')}
    and e.received_at >= ${dayStart('$2::date + 1')} - interval '5 minutes')`;
// CVL-516 (CVL_ERRORS_HOME_VISIT, rollup-flag.mjs): the room's three grains from ONE read of the day's error events,
// joined to their visits so a likely bot's are left out. `issue` and `issue_people` cannot do it as event grains: a slice
// folds an event as it arrives, and a visit's likely_bot can turn true after that (packages/db sessions-issues.ts ORs it
// in; likely-bot-backfill.ts flips old visits and rebuilds only the session rule). A day grain is re-derived after.
// `issue_home` is `issue` (k1 fingerprint, k2 path, k3 device; n events; sessions sketch), `issue_people_home` is
// `issue_people` (visitors sketch), and `issue_stayed` as above. An event whose visit started over a day before the
// day, or has no visit row, is kept, as the raw room keeps it (errors-sql.mjs RAW_STATS).
// ponytail: the old event grains `issue` and `issue_people` are still written (so the event rule and its version do
// not move: no events-side rebuild), unread under the flag; drop them in a later flip.
const HOME_SRC = (B) => `with e as (select ${B.of('e.occurred_at')} d, e.issue_fingerprint fp, e.path,
    coalesce(e.device_type, 'unknown') device, e.session_id, e.visitor_id, coalesce(s.engaged_ms, 0) > 0 stayed
  from events_v2 e left join sessions s on s.workspace_id = $1 and s.session_id = e.session_id
    and s.started_at >= ${dayStart('$2::date + 1')} - interval '1 day'
  where e.workspace_id = $1 and not e.is_internal and e.event_key in ('exception', 'resource_error')
    and e.issue_fingerprint is not null and e.issue_fingerprint not like 'own:%'
    and e.occurred_at >= ${dayStart('$2::date + 1')} and e.occurred_at < ${dayStart('$3::date + 1')}
    and e.received_at >= ${dayStart('$2::date + 1')} - interval '5 minutes'
    and not coalesce(s.likely_bot, false))`;
DAY_GRAINS.push(ERRORS_HOME_VISIT ? {
  grain: 'issue_stayed',
  grains: ['issue_home', 'issue_people_home', 'issue_stayed'],
  sql: (ctx) => `${HOME_SRC(ctx.B)}
insert into ${ctx.TT.events} (workspace_id, grain, ${ctx.TT.col}, k1, k2, k3, n, m, ids, ids_cut)
select $1, 'issue_home', d, fp, path, device, count(*), 0, ${ctx.SESSIONS} from e group by d, fp, path, device
union all select $1, 'issue_people_home', d, fp, null, null, count(*), 0, ${ctx.VISITORS} from e group by d, fp
union all select $1, 'issue_stayed', d, fp, 's', null, count(*), 0, ${ctx.SESSIONS} from e where stayed group by d, fp
union all select $1, 'issue_stayed', d, fp, 'v', null, count(*), 0, ${ctx.VISITORS} from e where stayed group by d, fp`,
} : {
  grain: 'issue_stayed',
  // Written through TT/B (the build's own tables and bucket), as every day-replace grain is (S15a's source_entry).
  sql: (ctx) => `${STAYED_SRC(ctx.B)}
insert into ${ctx.TT.events} (workspace_id, grain, ${ctx.TT.col}, k1, k2, k3, n, m, ids, ids_cut)
select $1, 'issue_stayed', d, fp, 's', null, count(*), 0, ${ctx.SESSIONS} from e group by d, fp
union all select $1, 'issue_stayed', d, fp, 'v', null, count(*), 0, ${ctx.VISITORS} from e group by d, fp`,
});

// ── CVL-388 QA-098 (Pane 1): Recordings' "what they did" counts (sessions-sql.mjs sessionsDidRollupSql) ───────────
// `key_sessions`  per visit START hour and event key, the visits (any non-internal session, as the Recordings window
// counts them; Home's visits with CVL_RECORDINGS_HOME_VISIT, CVL-503) that sent that key: n visits, sessions sketch. A day-replace grain keyed on the visit's own start, so a
// day's row is exactly what the raw read counts for that day (events from an hour before the visit; a visit's events
// arrive after it starts, less the 5-minute clamp); re-derived whole when a slice touches one of its visits.
// One edge by design: the raw read stops at events received 2 days after its window (a partition bound), the grain
// keeps a visit's later events too; they differ only for an event received over 2 days past a window's end (the
// nightly parity window, yesterday, never has one). Written through TT/B (the build's own tables and bucket), as
// every day-replace grain is (S15a's source_entry, S20-2's issue_stayed).
DAY_GRAINS.push({
  grain: 'key_sessions',
  sql: (ctx) => `with v as (select ss.session_id, ss.started_at, ${ctx.B.of('ss.started_at')} d
    from sessions ss where ss.workspace_id = $1 and not ss.is_internal${RECORDINGS_HOME_VISIT ? ' and ss.is_visit and not ss.likely_bot' : ''}
      and ss.started_at >= ${dayStart('$2::date + 1')} and ss.started_at < ${dayStart('$3::date + 1')}),
k as (select distinct v.d, e.event_key k, e.session_id from v join events_v2 e on e.workspace_id = $1 and e.session_id = v.session_id
    and not e.is_internal and e.received_at >= v.started_at - interval '1 hour')
insert into ${ctx.TT.events} (workspace_id, grain, ${ctx.TT.col}, k1, k2, k3, n, m, ids, ids_cut)
select $1, 'key_sessions', d, k, null, null, count(*), 0, ${ctx.SESSIONS} from k group by d, k`,
});
