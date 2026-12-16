/**
 * CVL-926 step 2 (owner 17 Nov 2026: "Build the behaviour rule") — THE IDLE RULE, the likely-bot-pileup job's second pass
 * [removed when published: a note that named a real site or a private business detail]
 * and do nothing. A browser-signal fix would be an arms race; what the visit did is a fact.
 *
 * THE RULE: a visit Home counts (a visit, not internal, not a likely bot) that came DIRECT on a DESKTOP, spent NO engaged
 * time, sent 2 EVENTS or fewer and did NOT convert, that is its visitor's FIRST visit, and whose visitor has NO visit with
 * engaged time or a conversion (internal ones included), is a likely bot. Engaged time is foreground time, sent when the
 * page is left (tracker.ts engagedMs), so a desktop page a person saw and closed has some.
 *
 * WHY THESE FACTS (prod reads 17 Nov 16:45–16:48Z, the PR body has the table):
 * - Site A: on desktop, visits from Google are idle 0.3–4.1%; direct desktop is idle 54% on a quiet day, 82% on 9 Nov.
 * - First visit: on site B most direct idle visits are returning people who engaged on other visits.
 * [removed when published: a note that named a real site or a private business detail]
 * - No burst gate: the block runs steady some days and raises its own usual (an hourly gate at 3x caught 4,456 of 4,647
 *   on 9 Nov but 0 on each of 13–16 Nov).
 *
 * Behind the runtime flag IDLE_FLAG (default off): off, the run only counts; on, it marks. Turning it on, or marking any
 * earlier day, is a production write: the owner's go, through the Orchestrator.
 */
export const IDLE_FLAG = 'likely_bot_idle';

/** The rule on sessions `s` (the day's visits Home counts are the caller's). */
const IDLE_SHAPE = `s.entry_channel = 'direct' and s.entry_device = 'desktop' and s.engaged_ms = 0 and s.event_count <= 2 and not s.converted
  and not exists (select 1 from sessions p where p.workspace_id = s.workspace_id and p.visitor_id = s.visitor_id and p.started_at < s.started_at)
  and not exists (select 1 from sessions o where o.workspace_id = s.workspace_id and o.visitor_id = s.visitor_id
                    and o.session_id <> s.session_id and (o.engaged_ms > 0 or o.converted))`;

/* [removed when published: a note that named a real site or a private business detail] */
const DAY_VISITS = `s.workspace_id = $1
  and s.started_at >= ($2::date)::timestamp at time zone 'Asia/Dubai'
  and s.started_at <  ($2::date + 1)::timestamp at time zone 'Asia/Dubai'
  and not s.is_internal and s.is_visit and not s.likely_bot`;

/** How many of the day's visits the rule flags. */
export const IDLE_COUNT_SQL = `select count(*)::int as n from sessions s where ${DAY_VISITS} and ${IDLE_SHAPE}`;

/** Marks them, and in the same statement their UTC start days dirty (as pile-up-job.ts's MARK_SQL does). */
export const IDLE_MARK_SQL = `
  with u as (
    update sessions s set likely_bot = true where ${DAY_VISITS} and ${IDLE_SHAPE}
    returning s.workspace_id, s.started_at),
  d as (
    insert into rollup_daily_dirty (workspace_id, day)
    select distinct workspace_id, (started_at at time zone 'UTC')::date from u
    on conflict (workspace_id, day) do update set marked_at = clock_timestamp())
  select count(*)::int as n from u`;
