import { elementMarkupNameSql } from './element-name-sql.mjs';
import { lostViewsSql, windowArgs, windowFilters, type AnalyticsWindow } from './analytics';
import { DEAD_CLICK_EMIT_DELAY_MS, MIN_SAMPLE, deadClickAnsweredSql } from './behaviour-rules';
import type { PgDriver } from './driver';
import { LABEL_MAX } from './element-label';
import { countedFormSigsSql } from './page-types/form-store';

/**
 * CVL-68 / S5 — the Behavior section's read queries: top pages by engagement
 * and scroll depth, rage clicks, dead clicks, and the form start-vs-submit
 * funnel.
 *
 * Rage clicks are the tracker's own `rageclick` bursts (CVL-388: one rage source with the to-do). Dead clicks are
 * the tracker's own `dead_click` rows minus the answered ones
 * (`behaviour-rules.ts`, MCP/API backlog 51, 2026-10-10) — the population every
 * dashboard screen already counted.
 *
 * Backing store: raw `events_v2`. The 0016 rollup MVs are keyed by
 * (workspace, day, event_key) / (workspace, funnel, stage, day) and carry
 * neither a path, a click target, nor a utm dimension — reading them would
 * make the shipped filter bar's Source and Campaign controls silently no-op
 * here, which PRD A1 / panel-v2 H4 forbid. events_v2 promotes `path`,
 * `session_id`, `utm_source`, `utm_campaign` and `is_internal` to typed
 * columns, so every filter the bar sends lands on every panel below.
 */

/** PRD constants, in code and tunable later — not per-workspace settings. */
export const RAGE_CLICK_MIN_CLICKS = 3;
export const RAGE_CLICK_WINDOW_MS = 1000;
/** How long the tracker waits for a response before it calls a click dead. */
export const DEAD_CLICK_WINDOW_MS = DEAD_CLICK_EMIT_DELAY_MS;

/**
 * How many readings a per-page median needs before it is printed: the one
 * minimum sample (`behaviour-rules.ts` MIN_SAMPLE, backlog 50). A median over
 * one pageleave renders identically to a median over five thousand.
 */
export const PAGE_MEDIAN_MIN_SAMPLES = MIN_SAMPLE;

/**
 * Click target identity. `elements[0]` is the clicked element as the tracker
 * serialized it; the tag + id + name + first class + nth-of-type is what makes
 * two clicks "the same target". CVL-487: its text, when it reads whole, is a
 * sixth part — two buttons each first in their own <form> share the other five
 * (convertlyft.example /start, Google and GitHub). Digit runs read as one "#", so
 * text that only counts or prices ("Cart (3)", "Cart (4)") stays one target. A
 * long or missing text adds no part (concat_ws skips NULL): those keys are unchanged.
 */
export function targetKey(alias: string): string {
  const el = `${alias}.properties->'elements'->0`;
  // A click stored with no element (a rage burst before #1135) has no identity: null, never a key of bare separators.
  return `case when jsonb_typeof(${el}) = 'object' then concat_ws('|', ${el}->>'tag', coalesce(${el}->>'id', ''), coalesce(${el}->>'name', ''),
                   coalesce(${el}->'classes'->>0, ''), coalesce(${el}->>'nth', ''), regexp_replace(${wholeText(alias)}, '[0-9]+', '#', 'g')) end`;
}

/** CVL-487: the key before its text part, for a target string an agent kept from before (read-time compat: nothing
 *  stores a key, but a cvl_dead_clicks answer from before the change may come back as cvl_replay_moment's `element`). */
function legacyTargetKey(alias: string): string {
  const el = `${alias}.properties->'elements'->0`;
  return `case when jsonb_typeof(${el}) = 'object' then concat_ws('|', ${el}->>'tag', coalesce(${el}->>'id', ''), coalesce(${el}->>'name', ''),
                   coalesce(${el}->'classes'->>0, ''), coalesce(${el}->>'nth', '')) end`;
}

/** An element's text with its whitespace folded, only when it reads whole (≤ LABEL_MAX, element-label.ts): CVL-388
 *  owner ask 2026-10-20, a carousel slide's paragraph is not the name of what was swiped. */
function wholeText(alias: string): string {
  const t = `btrim(regexp_replace(${alias}.properties->'elements'->0->>'text', '\\s+', ' ', 'g'))`;
  return `case when char_length(${t}) between 1 and ${LABEL_MAX} then ${t} end`;
}

/** What the person would call the thing they clicked — its text if it reads
 *  whole, else the most human of the identifiers the tracker did capture. */
export function targetLabel(alias: string): string {
  const el = `${alias}.properties->'elements'->0`;
  // CVL-524: a bare tag ("div", "section") does not say what was tapped. Before it: the tag with its first class
  // ("div.product-card"), else the nearest ancestor with an id or class ("div in #hero"). The tracker sends text
  // for the target only, so these are the only other names it has.
  const near = `(select coalesce('#' || nullif(a->>'id', ''), '.' || nullif(a->'classes'->>0, ''))
                   from jsonb_array_elements(case when jsonb_typeof(${alias}.properties->'elements') = 'array' then ${alias}.properties->'elements' else '[]'::jsonb end) with ordinality as x(a, i)
                  where i > 1 and coalesce(nullif(a->>'id', ''), nullif(a->'classes'->>0, '')) is not null
                  order by i limit 1)`;
  // CVL-730: a form field or an element with an id is named as the dashboard names it (element-name-sql.mjs, the one
  // source): "the url box", "the section #hero". What the dashboard would only call "a section" keeps CVL-524's names.
  return `coalesce(${wholeText(alias)}, ${elementMarkupNameSql(el)}, nullif(${el}->>'name', ''),
                   (${el}->>'tag') || '.' || nullif(${el}->'classes'->>0, ''),
                   (${el}->>'tag') || ' in ' || ${near}, ${el}->>'tag')`;
}

/** One target's label over its rows: a row's whole text before any row's identifier (MIN alone could pick a tag). */
const targetLabelAgg = (alias: string): string => `coalesce(MIN(${wholeText(alias)}), MIN(${targetLabel(alias)}))`;

/** The dead-click population: unanswered dead clicks and, with the production flag on (CVL_ROLLUP_V388, S5), every
 *  dead swipe — as live-sql.mjs and friction-sql.mjs count them for the to-do and the Friction page. */
export function deadRows(alias: string, answers?: string): string {
  const click = `(${alias}.event_key = 'dead_click' AND NOT ${deadClickAnsweredSql(alias, answers)})`;
  return process.env.CVL_ROLLUP_V388 === '1' ? `(${alias}.event_key = 'dead_swipe' OR ${click})` : click;
}

export interface PageEngagement {
  path: string;
  views: number;
  /** Median engaged time of one VISIT (session) to this page — its longest
   *  pageleave engaged_ms. Not the KPI header's per-session median. */
  engaged_ms_median: number | null;
  engaged_samples: number;
  /** Median furthest scroll a visit reached, as a percentage of the page. */
  scroll_depth_median: number | null;
  scroll_samples: number;
}

interface RawEngagement extends Omit<PageEngagement, 'engaged_ms_median' | 'scroll_depth_median'> {
  engaged_ms_median: number | null;
  scroll_depth_median: number | null;
}

/**
 * Top pages BY VIEWS, with how long people stayed and how far down they read.
 *
 * Ordered by views because the panel draws a Views column and calls itself Top
 * pages: sorting by median engaged time instead let a page with a single
 * pageleave outrank the homepage, and NULLS LAST pushed a high-traffic page
 * whose visitors never left cleanly off the panel entirely — while the drawn
 * Views column invited the traffic reading anyway.
 *
 * Views come from `pageview`; engagement comes from `pageleave` and scroll
 * depth from `pageleave` and the scroll milestones. A page whose visitors never
 * sent a reading reports its view count and null medians —
 * absent is absent, never a fabricated 0s. The sample counts ride along so the
 * panel can withhold a median drawn from too few readings
 * (PAGE_MEDIAN_MIN_SAMPLES).
 */
export async function pageEngagement(
  db: PgDriver,
  workspaceId: string,
  opts: AnalyticsWindow,
): Promise<PageEngagement[]> {
  // ONE READING PER VISIT (MCP/API backlog 52). A visit is one session on one
  // path; its depth is the deepest of pageleave.max_scroll and the scroll
  // milestones — the heatmap's own reach rule — and its engaged time is its
  // longest pageleave reading. Medians over raw pageleave rows let one visit
  // that left five times count five times, so samples outran views and the
  // depth disagreed with the heatmap on the same page.
  // CVL-1047: each reading is taken out of its event once, as the events are read (only an event of its key, only a
  // number), so the events this read holds keep three numbers, not each one's whole properties (about 2 GB at 28 days
  // [removed when published: a note that named a real site or a private business detail]
  const reading = (key: string, prop: string): string =>
    `CASE WHEN e.event_key = '${key}' AND jsonb_typeof(e.properties->'${prop}') = 'number'
       THEN (e.properties->>'${prop}')::double precision END`;
  const rows = await db.query<RawEngagement>(
    `WITH ev AS (
       SELECT e.path, e.session_id, e.event_key,
              ${reading('pageleave', 'max_scroll')} AS max_scroll, ${reading('scroll', 'depth')} AS depth,
              ${reading('pageleave', 'engaged_ms')} AS engaged_ms
       FROM events_v2 e
       WHERE e.workspace_id = $1
         AND e.event_key IN ('pageview', 'pageleave', 'scroll')
         AND e.path IS NOT NULL
         ${windowFilters('e', 2)}
     ),
     visit AS (
       SELECT path, session_id,
              greatest(max(max_scroll), max(depth)) AS depth,
              max(engaged_ms) AS engaged
       FROM ev WHERE session_id IS NOT NULL
       GROUP BY 1, 2
     ),
     pv AS (SELECT path, SUM(n)::int AS views FROM (
         SELECT path, (event_key = 'pageview')::int AS n FROM ev
         UNION ALL ${lostViewsSql(2)}) z GROUP BY 1)
     SELECT pv.path, pv.views,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY v.engaged) AS engaged_ms_median,
            COUNT(v.engaged)::int AS engaged_samples,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY v.depth) AS scroll_depth_median,
            COUNT(v.depth)::int AS scroll_samples
     FROM pv LEFT JOIN visit v ON v.path = pv.path
     GROUP BY pv.path, pv.views
     ORDER BY pv.views DESC, pv.path ASC`,
    [workspaceId, ...windowArgs(opts)],
  );
  return rows.map((row) => ({
    ...row,
    engaged_ms_median: row.engaged_ms_median === null ? null : Math.round(row.engaged_ms_median),
    scroll_depth_median:
      row.scroll_depth_median === null ? null : Math.round(row.scroll_depth_median),
  }));
}

export interface FrictionTarget {
  path: string | null;
  target_key: string | null;
  target_label: string | null;
  /** Rage: bursts that crossed the threshold — NOT the clicks inside them.
   *  Dead: clicks that got nothing. */
  count: number;
  /** Dead only: dead swipes on the target (flag on, S5), kept apart from `count` — a swipe that moved nothing needs
   *  the card or carousel to move, a dead click needs the control to answer (Pane 4, #1230 PRE-PASS). */
  swipes?: number;
  people: number;
}

/**
 * Rage clicks: the tracker's own `rageclick` rows — one per burst (≥ RAGE_CLICK_MIN_CLICKS clicks in a 30 px box
 * within RAGE_CLICK_WINDOW_MS, tracker.ts) — per page and element, the population the to-do, the Friction page and
 * Recordings count (CVL-388, Pane 3's do-line audit §3: one rage source).
 *
 * Until 2026-10-20 this rebuilt bursts here from autocapture click rows, but the tracker drops a burst's own click rows
 * (it suppresses autocapture on rage), so this said 0 where the to-do said 9. A burst names its element since #1135;
 * an older one has no element, and reads as one row per page with no element, said as "element not recorded".
 */
export async function rageClickTargets(
  db: PgDriver,
  workspaceId: string,
  opts: AnalyticsWindow,
): Promise<FrictionTarget[]> {
  return db.query<FrictionTarget>(
    `SELECT f.path, ${targetKey('f')} AS target_key, ${targetLabelAgg('f')} AS target_label,
            COUNT(*)::int AS count,
            COUNT(DISTINCT f.visitor_id)::int AS people
     FROM events_v2 f
     WHERE f.workspace_id = $1
       AND f.event_key = 'rageclick'
       AND f.session_id IS NOT NULL
       ${windowFilters('f', 2)}
     GROUP BY 1, 2
     ORDER BY people DESC, count DESC, 1 ASC, 2 ASC`,
    [workspaceId, ...windowArgs(opts)],
  );
}

/**
 * The newest burst on ONE rage-click target — the moment `cvl_replay_moment` opens at (Agent Surface S8, D11). Same
 * stored `rageclick` rows and target identity as `rageClickTargets`, so the `element` that tool lists is the key this
 * finds. Looks back `days` days.
 */
export async function latestRageBurst(
  db: PgDriver,
  workspaceId: string,
  path: string,
  target: string,
  days = 30,
): Promise<{ session_id: string; at: string } | null> {
  const rows = await db.query<{ session_id: string; at: string }>(
    `SELECT e.session_id, to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at
     FROM events_v2 e
     WHERE e.workspace_id = $1 AND e.path = $2 AND e.event_key = 'rageclick'
       AND e.session_id IS NOT NULL AND NOT e.is_internal
       AND e.occurred_at >= now() - ($4::int * interval '1 day')
       AND $3 IN (${targetKey('e')}, ${legacyTargetKey('e')})
     ORDER BY e.occurred_at DESC, e.event_id DESC
     LIMIT 1`,
    [workspaceId, path, target, days],
  );
  return rows[0] ?? null;
}

/**
 * Dead clicks: the tracker's own `dead_click` rows that nothing answered
 * (`behaviour-rules.ts`, MCP/API backlog 51) — the population the dashboard's
 * Friction page and heatmap count, so the three cannot disagree.
 *
 * Until 2026-10-10 this classified autocapture clicks server-side on a one
 * second, forward-only rule. That rule called every navigating link dead when
 * the destination carried no tag ("Sign in", "Continue with Google"), and it
 * counted a different population from every screen the owner reads.
 *
 * The answer lookup is scoped by workspace and session but NOT by the report
 * window, so narrowing a date range cannot create dead clicks.
 */
export async function deadClickTargets(
  db: PgDriver,
  workspaceId: string,
  opts: AnalyticsWindow,
): Promise<FrictionTarget[]> {
  return db.query<FrictionTarget>(
    `SELECT f.path, ${targetKey('f')} AS target_key, ${targetLabelAgg('f')} AS target_label,
            (COUNT(*) FILTER (WHERE f.event_key = 'dead_click'))::int AS count,
            (COUNT(*) FILTER (WHERE f.event_key = 'dead_swipe'))::int AS swipes,
            COUNT(DISTINCT f.visitor_id)::int AS people
     FROM events_v2 f
     WHERE f.workspace_id = $1
       AND ${deadRows('f')}
       AND f.session_id IS NOT NULL
       ${windowFilters('f', 2)}
     GROUP BY 1, 2
     ORDER BY COUNT(*) DESC, people DESC, 1 ASC, 2 ASC`,
    [workspaceId, ...windowArgs(opts)],
  );
}

/**
 * The newest unanswered dead click on ONE target — where `cvl_replay_moment`
 * opens for a target `cvl_dead_clicks` listed (backlog 76). Same population and
 * target identity as `deadClickTargets`. Looks back `days` days.
 */
export async function latestDeadClick(
  db: PgDriver,
  workspaceId: string,
  path: string,
  target: string,
  days = 30,
): Promise<{ session_id: string; at: string } | null> {
  const rows = await db.query<{ session_id: string; at: string }>(
    `SELECT f.session_id,
            to_char(f.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at
     FROM events_v2 f
     WHERE f.workspace_id = $1 AND f.path = $2 AND ${deadRows('f')}
       AND f.session_id IS NOT NULL AND NOT f.is_internal
       AND f.occurred_at >= now() - ($4::int * interval '1 day')
       AND $3 IN (${targetKey('f')}, ${legacyTargetKey('f')})
     ORDER BY f.occurred_at DESC
     LIMIT 1`,
    [workspaceId, path, target, days],
  );
  return rows[0] ?? null;
}

export interface FormFunnelRow {
  form_key: string;
  label: string | null;
  path: string | null;
  /** Sessions that focused a field in this form. */
  starts: number;
  /** Sessions that submitted it. */
  submits: number;
  /** Of `submits`, sessions where EVERY submit was followed within
   *  FORM_SUBMIT_ERROR_MS by a failed request (HTTP 400 or above) — the form
   *  sent, and the site refused it (MCP/API backlog 55). */
  submits_then_error: number;
}

/** How soon after a submit a failed request still belongs to it. */
export const FORM_SUBMIT_ERROR_MS = 10_000;

/**
 * Form start vs submit, per form.
 *
 * Both legs count SESSIONS, not events, so a person who fills the same form
 * twice in one visit cannot push the completion rate past 100%. Forms are
 * identified by id, then name, then action, then their path — two unnamed
 * forms on one page share a row, which is the tracker's serialization limit,
 * not a choice made here.
 *
 * A submit the site answered with a failed request (the tracker's
 * `resource_error`, kind http, status >= 400) is a submit, and is ALSO counted
 * in `submits_then_error`, so a completion rate can leave it out.
 */
export async function formFunnel(
  db: PgDriver,
  workspaceId: string,
  opts: AnalyticsWindow,
): Promise<FormFunnelRow[]> {
  const identity = `coalesce(nullif(e.properties->>'form_id', ''), nullif(e.properties->>'form_name', ''),
                             nullif(e.properties->>'form_action', ''), coalesce(e.path, ''))`;
  // One person may open a form in several sessions; a session-less form event
  // (there is no such tracker path today) counts once on its own.
  const person = `COALESCE(e.session_id, e.event_id::text)`;
  return db.query<FormFunnelRow>(
    `WITH f AS (
       SELECT ${identity} AS form_key,
              coalesce(nullif(e.properties->>'form_name', ''), nullif(e.properties->>'form_id', ''), e.path) AS label,
              e.path, ${person} AS person, e.event_key,
              (e.event_key = 'form_submit' AND EXISTS (
                 SELECT 1 FROM events_v2 x
                 WHERE x.workspace_id = e.workspace_id AND x.session_id = e.session_id
                   AND x.event_key = 'resource_error' AND x.properties->>'kind' = 'http'
                   AND jsonb_typeof(x.properties->'status') = 'number'
                   AND (x.properties->>'status')::numeric >= 400
                   AND x.occurred_at >= e.occurred_at
                   AND x.occurred_at <= e.occurred_at + interval '${FORM_SUBMIT_ERROR_MS} milliseconds')) AS errored
       FROM events_v2 e
       WHERE e.workspace_id = $1
         AND e.event_key IN ('form_start', 'form_submit')
         -- CVL-403: only a form named Contact, Lead or Sign-up is in form friction.
         AND coalesce(e.properties->>'form_sig' IN ${countedFormSigsSql('$1')}, false)
         ${windowFilters('e', 2)}
     ),
     per AS (
       SELECT form_key, person, MIN(label) AS label, MIN(path) AS path,
              bool_or(event_key = 'form_start') AS started,
              bool_or(event_key = 'form_submit') AS submitted,
              coalesce(bool_and(errored) FILTER (WHERE event_key = 'form_submit'), false) AS refused
       FROM f GROUP BY form_key, person
     )
     SELECT form_key, MIN(label) AS label, MIN(path) AS path,
            COUNT(*) FILTER (WHERE started)::int AS starts,
            COUNT(*) FILTER (WHERE submitted)::int AS submits,
            COUNT(*) FILTER (WHERE submitted AND refused)::int AS submits_then_error
     FROM per
     GROUP BY form_key
     ORDER BY starts DESC, submits DESC, form_key ASC`,
    [workspaceId, ...windowArgs(opts)],
  );
}
