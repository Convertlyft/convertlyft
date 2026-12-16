/**
 * The rules every behaviour reading shares (MCP/API backlog 2026-10-10, items
 * 49, 50, 51). One definition each, imported by every tool that needs it, so
 * two tools cannot quote the same page with two floors or two calendars.
 */

/**
 * THE MINIMUM SAMPLE (backlog 50). A rate, median or percentile drawn from
 * fewer readings than this is withheld: the figure is null and a reason says
 * how many readings there were. Before this there were four floors (30, 20, an
 * unapplied 5, and none), so a median from one reading was quoted on one tool
 * and refused on the next. Counts carry no floor — a count is its own sample.
 */
export const MIN_SAMPLE = 30;

/** True when a figure over `n` readings is published. */
export function meetsFloor(n: number): boolean {
  return n >= MIN_SAMPLE;
}

/** The sentence beside a withheld figure. Names the count, never a guess. */
export function floorReason(n: number, unit: string): string {
  return `Withheld: ${n} ${unit}, under the ${MIN_SAMPLE} every rate, median and percentile needs before Convertlyft quotes it.`;
}

/**
 * THE CALENDAR (backlog 49; K2). A plain YYYY-MM-DD day in any agent tool is a day in the site's report
 * zone (`workspaces.report_timezone`, 0323): the zone the dashboard, the heatmap, the funnel and the error
 * [removed when published: a note that named a real site or a private business detail]
 * site that existed before it. Every windowed answer says which in `window.time_zone`.
 */
export const REPORT_TIME_ZONE = 'Asia/Dubai';

/** `zone`'s offset from UTC at the instant `at`, in minutes. */
function offsetAt(zone: string, at: number): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(at).map((x) => [x.type, x.value]),
  );
  const wall = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!);
  return (wall - Math.floor(at / 1000) * 1000) / 60_000;
}

/** The `±HH:MM` a wall time `day`T`hms` in `zone` carries. ponytail: a wall time inside a spring-forward gap takes the offset after it. */
function wallOffset(day: string, hms: string, zone: string): string {
  const wall = Date.parse(`${day}T${hms}Z`);
  const m = offsetAt(zone, wall - offsetAt(zone, wall) * 60_000);
  const a = Math.abs(m);
  return `${m < 0 ? '-' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/** The first and last instant of a run of days in `zone`, for `timestamptz` filters. */
export function dayInstants(from: string, to: string, zone: string): { from: string; to: string } {
  return {
    from: `${from}T00:00:00.000${wallOffset(from, '00:00:00', zone)}`,
    to: `${to}T23:59:59.999${wallOffset(to, '23:59:59', zone)}`,
  };
}

/**
 * THE DEAD-CLICK RULE (backlog 51), one population for every surface: the
 * tracker's own `dead_click` events (no DOM, scroll, selection, navigation or
 * unload within DEAD_CLICK_EMIT_DELAY_MS of the click), minus the ones
 * something answered. The dashboard's Friction page, its heatmap and the agent
 * tools all count this — before, the agent tools classified autocapture clicks
 * on a different one-second rule and the heatmap counted every tracker row, so
 * one page read 25 on one surface and 0 on another.
 *
 * Answered means either:
 *   - a link with a real destination (an `href` that is not `#…` or
 *     `javascript:`): it navigates, often somewhere without the tag ("Sign in",
 *     "Continue with Google"), so nothing comes back to answer it;
 *   - the click's own conversion event (contact, outbound, download), which the
 *     tracker sends alongside the click and which opens another app or tab.
 *
 * MIRRORED in apps/web/live-sql.mjs (`deadClickAnswered`), which raw node loads
 * and so cannot import this; apps/mcp-server/tests/behaviour-consistency.test.ts
 * runs both on one seeded site and fails when they disagree.
 */
export const DEAD_CLICK_EMIT_DELAY_MS = 2500;
export const DEAD_CLICK_SLACK_MS = 1000;
const RESPONSE_KEYS = "'contact_click', 'outbound_click', 'file_download'";

/** True (SQL) when the tracker dead_click row aliased `a` was in fact answered. */
/** `answers`: where the answering events are read: events_v2, or a caller's CTE of them already bounded by its window
 *  (the watch sweep: a correlated lookup on events_v2 reads every month, cron-partition-pruning, #1258 PRE-PASS). */
export function deadClickAnsweredSql(a: string, answers = 'events_v2'): string {
  const href = `coalesce(${a}.properties->'elements'->0->>'href', '')`;
  return `((${href} <> '' AND ${href} !~ '^(#|javascript:)') OR EXISTS (
    SELECT 1 FROM ${answers} r
    WHERE r.workspace_id = ${a}.workspace_id
      AND r.session_id = ${a}.session_id
      AND r.event_id <> ${a}.event_id
      AND r.event_key IN (${RESPONSE_KEYS})
      AND r.occurred_at >= ${a}.occurred_at - interval '${DEAD_CLICK_EMIT_DELAY_MS + DEAD_CLICK_SLACK_MS} milliseconds'
      AND r.occurred_at <= ${a}.occurred_at + interval '${DEAD_CLICK_SLACK_MS} milliseconds'))`;
}

/**
 * ONE ROW SHAPE PER FIGURE across the behaviour tools (backlog 54). The stored
 * columns are `target_key` / `count`; every tool now speaks `label`, `element`
 * and the figure's own name — `clicks` for a dead click, `bursts` for rage,
 * because the shared `count` means the opposite one row over.
 */
interface TargetRow {
  path: string | null;
  target_key: string | null;
  target_label: string | null;
  count: number;
  swipes?: number;
  people: number;
}

export function frictionRow<F extends 'clicks' | 'bursts'>(row: TargetRow, figure: F) {
  return {
    path: row.path,
    label: row.target_label ?? row.target_key ?? 'element not recorded',
    element: row.target_key,
    people: row.people,
    [figure]: row.count,
    ...(row.swipes !== undefined ? { swipes: row.swipes } : {}),
  } as { path: string | null; label: string; element: string | null; people: number; swipes?: number } & Record<F, number>;
}

interface EngagementRow {
  path: string;
  views: number;
  engaged_ms_median: number | null;
  engaged_samples: number;
  scroll_depth_median: number | null;
  scroll_samples: number;
}

/** A page's attention, medians withheld under the floor (backlog 50). */
export function attentionRow(row: EngagementRow): EngagementRow {
  return {
    path: row.path,
    views: row.views,
    scroll_depth_median: meetsFloor(row.scroll_samples) ? row.scroll_depth_median : null,
    scroll_samples: row.scroll_samples,
    engaged_ms_median: meetsFloor(row.engaged_samples) ? row.engaged_ms_median : null,
    engaged_samples: row.engaged_samples,
  };
}

/** Said once per answer, not once per row (backlog 48's rule, applied here). */
export const ATTENTION_FLOOR_NOTE = `A median is null where fewer than ${MIN_SAMPLE} visits sent a reading; the sample count beside it says how many did. Samples count visits (one session on one page), so they never exceed views.`;

interface FormRow {
  form_key: string;
  label: string | null;
  path: string | null;
  starts: number;
  submits: number;
  submits_then_error: number;
}

/**
 * One form, one shape on every door (backlog 55). `completion_rate` is a
 * FRACTION, 0..1, like every other rate the agent tools publish — it was 25 on
 * one tool and 0.25 on the other. A submit the site refused is not a
 * completion, and the rate is withheld under the floor.
 */
export function formRow(row: FormRow) {
  const completed = Math.max(0, row.submits - row.submits_then_error);
  return {
    form: row.label ?? row.form_key,
    path: row.path,
    starts: row.starts,
    submits: row.submits,
    submits_then_error: row.submits_then_error,
    abandoned: Math.max(0, row.starts - row.submits),
    completion_rate: meetsFloor(row.starts) ? Math.round((completed / row.starts) * 10000) / 10000 : null,
  };
}

export const FORM_RATE_NOTE = `completion_rate is a fraction (0.25 is a quarter) of sessions that started the form and submitted it without the site refusing the submit; it is null where fewer than ${MIN_SAMPLE} sessions started the form.`;
