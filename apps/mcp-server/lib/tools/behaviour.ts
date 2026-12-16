/**
 * AGENT SURFACE S8 (docs/design/AGENT-SURFACE-DECISIONS.md D11, D12).
 *
 *   cvl_replay_moment  D11 layers 1 and 2: the 20 seconds around one moment of
 *                      one visit, and the frames — which are NOT drawn on the
 *                      server yet. No worker renders recordings (the dashboard
 *                      player rebuilds the page in the browser), so `frames` is
 *                      empty and `frames_note` says so; nothing is faked.
 *   cvl_funnel_report  the Funnels page's query (`buildFunnelSql`, the same
 *                      builder `GET /funnel` runs) — thin, as D12 asks.
 *   cvl_paths          the Paths page's one read (`PAGE_FLOW_SQL`, the same
 *                      statement `GET /page-flow` runs).
 *
 * The dashboard routes answer a browser session; these answer a token, on the
 * same SQL, so a tool and the screen cannot count differently.
 */
import { buildFunnelSql } from '../../../web/explore-sql.mjs';
import { FUNNEL_KEYS_SQL, FUNNEL_LIVE_MAX_PAGEVIEWS, FUNNEL_MAX_DAYS, FUNNEL_SIZE_SQL, funnelSpan } from '../../../web/funnel-keys-sql.mjs';
import { PAGE_FLOW_SQL, pageFlowSpan } from '../../../web/page-flow-sql.mjs';
import { REPORT_ZONE_SQL, zoned } from '../../../web/report-tz-sql.mjs';
import { readStoredFunnel } from '../../../web/funnel-daily-sql.mjs';
import { HIDDEN_STEP_KEYS, VISIT_STEP, listFunnels } from '../../../../packages/db/src/funnels';
import { compilerSteps, funnelVerdict } from '../../../../packages/db/src/funnel-main';
import { latestDeadClick, latestRageBurst } from '../../../../packages/db/src/behavior';
import { stageVisitorCounts } from '../../../../packages/db/src/analytics';
import { funnelWiringOf, stageReportState } from '../../../../packages/db/src/onboarding';
import { shopStepsNote } from '../../../../packages/db/src/stage-default';
import { MIN_SAMPLE, dayInstants, meetsFloor } from '../../../../packages/db/src/behaviour-rules';
import { firstFriction, issueMoment, momentSession, momentTimeline } from '../../../../packages/db/src/replay-moment';
import { ToolFailure, readLimit, readWindow, readWindowChecked, spec, type McpTool, type ToolContext } from '../registry';
import { pageTypeLookup, readTypeFilter } from './page-types';

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

const NOT_FOUND = (what: string) =>
  new ToolFailure(`${what} No visit in this workspace matches, so there is no moment to show.`, { code: 'not_found' });

type Moment = { session_id: string; at: string; picked_by: 'at' | 'first_friction' | 'session_start' | 'issue' | 'rage_burst' | 'dead_click'; event: string | null };

async function findMoment(ctx: ToolContext, args: Record<string, unknown>): Promise<Moment> {
  const session = str(args.session_id);
  const fingerprint = str(args.fingerprint);
  const path = str(args.path);
  const element = typeof args.element === 'string' ? args.element : null;
  if (session) {
    const at = str(args.at);
    if (at !== null && (!INSTANT.test(at) || Number.isNaN(Date.parse(at)))) {
      throw new ToolFailure('at must be an ISO 8601 time with a zone, like 2026-10-01T09:30:12.000Z.', { code: 'bad_moment' });
    }
    const held = await momentSession(ctx.db, ctx.workspaceId, session);
    if (!held) throw NOT_FOUND(`No visit ${session} here.`);
    if (at !== null) return { session_id: session, at: new Date(at).toISOString(), picked_by: 'at', event: null };
    const friction = await firstFriction(ctx.db, ctx.workspaceId, session);
    return friction
      ? { session_id: session, at: friction.at, picked_by: 'first_friction', event: friction.event }
      : { session_id: session, at: held.started_at, picked_by: 'session_start', event: null };
  }
  if (fingerprint) {
    const hit = await issueMoment(ctx.db, ctx.workspaceId, fingerprint);
    if (!hit) throw NOT_FOUND(`Error group ${fingerprint} has no visit in the last 30 days.`);
    return { session_id: hit.session_id, at: hit.at, picked_by: 'issue', event: hit.event };
  }
  if (path && element !== null) {
    // BACKLOG 76: an element from cvl_dead_clicks opens at its newest dead
    // click; one from cvl_rage_clicks at its newest burst. A target can be on
    // both lists, so `kind` picks; without it the rage burst is tried first.
    const kind = str(args.kind);
    if (kind !== null && kind !== 'rage' && kind !== 'dead') {
      throw new ToolFailure('kind is rage (a cvl_rage_clicks target) or dead (a cvl_dead_clicks target).', { code: 'bad_kind' });
    }
    const rage = kind === 'dead' ? null : await latestRageBurst(ctx.db, ctx.workspaceId, path, element);
    if (rage) return { session_id: rage.session_id, at: rage.at, picked_by: 'rage_burst', event: 'rageclick' };
    const dead = kind === 'rage' ? null : await latestDeadClick(ctx.db, ctx.workspaceId, path, element);
    if (dead) return { session_id: dead.session_id, at: dead.at, picked_by: 'dead_click', event: 'dead_click' };
    throw NOT_FOUND(`No ${kind === 'dead' ? 'dead click' : kind === 'rage' ? 'rage burst' : 'rage burst or dead click'} on ${element} at ${path} in the last 30 days.`);
  }
  throw new ToolFailure(
    'Name the moment one of three ways: session_id (optionally with at), fingerprint (an error group from cvl_issues_list), or path with element (a target from cvl_rage_clicks or cvl_dead_clicks).',
    { code: 'no_moment' },
  );
}

export const replayMoment: McpTool = {
  ...spec('cvl_replay_moment'),
  async run(ctx, args) {
    const moment = await findMoment(ctx, args);
    const held = (await momentSession(ctx.db, ctx.workspaceId, moment.session_id))?.recording_held ?? false;
    const { steps, truncated, from, to } = await momentTimeline(ctx.db, ctx.workspaceId, moment.session_id, moment.at, held);
    return {
      evidence: 'measured',
      session_id: moment.session_id,
      moment,
      window: { from, to },
      recording_held: held,
      timeline: steps,
      truncated,
      frames: [],
      // Pending only where there is a recording to draw from — and even then
      // nothing draws it on this deployment yet, which the note says plainly.
      frames_pending: held,
      frames_note: held
        ? 'Frames are not drawn on the server yet: no worker renders recordings, so calling again will not produce them. The recording plays in the Replays room; the timeline is the whole answer here.'
        : 'No recording is kept for this visit, so there is nothing to draw frames from. The timeline comes from the tracked events alone.',
      note: 'Typed input appears as a length only — never what was typed — and a password field gives no length at all. Labels and error text are the visitor’s page, quoted.',
      ...(steps.length === 0 ? { limit: 'Nothing was recorded in these 20 seconds of the visit. That is a statement about what reached us, not proof nothing happened.' } : {}),
    };
  },
};

/** `steps` as an array, or as the JSON text a query string carries it in. */
type ReportStep = { event: string; path: string | null; method: string | null; page_type?: string; or?: string[]; /** CVL-821: a saved section step (compilerSteps). */ match?: 'section' };

const STEP_KEYS = ['event', 'path', 'path_contains', 'method', 'page_type', 'or_events'];

function readSteps(raw: unknown): ReportStep[] | null {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(value)) return null;
  // PT16: `method` narrows a contact_click step; buildFunnelSql refuses any
  // other value or event, which this tool reports as bad_steps.
  return value.map((s) => {
    const step = (s ?? {}) as Record<string, unknown>;
    // CVL-524: a key a step does not take was dropped silently, so path_contains counted every pageview.
    const unknown = Object.keys(step).filter((k) => !STEP_KEYS.includes(k));
    if (unknown.length > 0) {
      throw new ToolFailure(`A step takes ${STEP_KEYS.filter((k) => k !== 'path_contains').join(', ')}; ${unknown.join(', ')} is not one of them.`, { code: 'bad_steps', unknown_keys: unknown });
    }
    if (step.path != null && step.path_contains != null && step.path !== step.path_contains) {
      throw new ToolFailure('Give a step path or path_contains (the same thing), not two different ones.', { code: 'bad_steps' });
    }
    if (step.method != null && typeof step.method !== 'string') {
      throw new ToolFailure('method is one of whatsapp, tel, mailto, sms or messenger, as text, and only on a contact_click step.', { code: 'bad_steps' });
    }
    // CVL-388 S16: a page group (page_type) and more events that also count (or_events);
    // buildFunnelSql refuses anything it cannot count, which this tool reports as bad_steps.
    const pageType = str(step.page_type);
    const or = step.or_events;
    if (or != null && !(Array.isArray(or) && or.every((k) => typeof k === 'string'))) {
      throw new ToolFailure('or_events is a list of event keys this step also counts.', { code: 'bad_steps' });
    }
    return {
      event: String(step.event ?? ''),
      // The answer echoes a step's path as path_contains, so a caller sending it back means path.
      path: str(step.path) ?? str(step.path_contains),
      method: str(step.method),
      ...(pageType ? { page_type: pageType } : {}),
      ...(Array.isArray(or) && or.length > 0 ? { or: or as string[] } : {}),
    };
  });
}

/** The funnel window refusal, naming the span that was asked for (backlog 74). */
function funnelWindow(window: { from: string; to: string }) {
  try {
    funnelSpan(window.from, window.to);
  } catch {
    const days = Math.round((Date.parse(`${window.to}T00:00:00Z`) - Date.parse(`${window.from}T00:00:00Z`)) / 86_400_000) + 1;
    throw new ToolFailure(
      `A funnel window is 1 to ${FUNNEL_MAX_DAYS} days; ${window.from} to ${window.to} is ${days}. Narrow from and to.`,
      { code: 'bad_window', max_days: FUNNEL_MAX_DAYS, requested: { from: window.from, to: window.to, days } },
    );
  }
}

/** Every event key this site has ever sent — FUNNEL_KEYS_SQL's `ever`, the Funnels page's own check. */
async function everSent(ctx: ToolContext, from: string): Promise<Set<string>> {
  const rows = await ctx.db.query<{ blob: { ever: string[] } }>(zoned(FUNNEL_KEYS_SQL, ctx.reportZone), [ctx.workspaceId, from]);
  return new Set(rows[0]?.blob.ever ?? []);
}

/**
 * A STAGE MODEL, COUNTED (backlog 74). A workspace whose only funnel is its
 * stage model used to be refused. Its stages are counted as the stage-model
 * report counts them: unique visitors with an event stamped on each stage in
 * the window, in ANY order — a stage model classifies events, it does not
 * define a sequence, so there is no "after the step before" and no median gap.
 */
async function stageFunnel(ctx: ToolContext, funnel: { id: string; name: string }, window: ReturnType<typeof readWindow>) {
  const stages = await ctx.db.query<{ id: string; key: string; name: string; position: number }>(
    'SELECT id, key, name, position FROM stages WHERE funnel_id = $1 ORDER BY position ASC',
    [funnel.id],
  );
  const counts = await stageVisitorCounts(ctx.db, ctx.workspaceId, funnel.id, { ...dayInstants(window.from, window.to, window.time_zone), includeInternal: false });
  // A stage nothing maps to, or that has never once been stamped, is NOT SET
  // UP: a null count and a reason, never "0 people" (owner decision 2026-10-11).
  const wiring = new Map((await funnelWiringOf(ctx.db, ctx.workspaceId)).map((r) => [r.key, r]));
  const setup = stages.map((s) => stageReportState(wiring.get(s.key) ?? { mapped: false, stamped: false }));
  const people = stages.map((s, i) => (setup[i]!.state === 'ok' ? (counts.get(s.id) ?? 0) : null));
  // CVL-532: a SaaS or content site is still on the shop steps; said, so a blank Intent reads as set-up, not demand.
  const shopSteps = await shopStepsNote(ctx.db, ctx.workspaceId);
  return {
    evidence: 'measured',
    window,
    device: 'all',
    funnel: { ...funnel, kind: 'stage_model' },
    counts: 'people — unique visitors with an event stamped on each stage in the window, in any order. A stage model classifies events; it is not a sequence, so there is no gap between stages.',
    steps: stages.map((s, i) => ({
      position: i + 1,
      event: null,
      stage: s.key,
      stage_name: s.name,
      path_contains: null,
      path_match: null,
      people: people[i] ?? null,
      state: setup[i]!.state,
      ...(setup[i]!.reason ? { reason: setup[i]!.reason } : {}),
      median_seconds_from_previous: null,
    })),
    finished_and_converted: null,
    ...(shopSteps ? { shop_steps: shopSteps } : {}),
    ...(people.every((n) => n === null || n === 0)
      ? { note: 'No event landed on any stage in this window. That is what reached us, not proof nobody tried — check cvl_install_verify and cvl_funnels_list before treating it as a result.' }
      : {}),
  };
}

type NamedFunnel =
  | { stage: { id: string; name: string } }
  | { funnel: { id: string; name: string; main_funnel: boolean; site_type?: string } | null; steps: ReportStep[] };

/**
 * The funnel a call names: funnel_id, else steps, else the site's main funnel. cvl_funnel_report counts it and
 * cvl_funnel_stopped (CVL-889 S6) lists its stopped visits, so both read the same steps.
 */
export async function namedFunnel(ctx: ToolContext, args: Record<string, unknown>): Promise<NamedFunnel> {
  let funnel: { id: string; name: string; main_funnel: boolean; site_type?: string } | null = null;
  let steps = readSteps(args.steps);
  const funnelId = str(args.funnel_id);
  // CVL-388 S16: nothing named = the site's main funnel, the one the Funnels page opens on.
  if (!funnelId && !steps) {
    // S16-2: read only; the main funnel is set up when the site type is set.
    const main = (await listFunnels(ctx.db, ctx.workspaceId)).find((f) => f.defaultFor !== null && f.steps.length > 0);
    if (main) {
      funnel = { id: main.id, name: main.name, main_funnel: true, site_type: main.defaultFor! };
      steps = compilerSteps(main.steps);
    }
  }
  if (funnelId) {
    const found = (await listFunnels(ctx.db, ctx.workspaceId)).find((f) => f.id === funnelId);
    if (!found) throw new ToolFailure(`No funnel ${funnelId} in this workspace. cvl_funnels_list names the ones there are.`, { code: 'not_found' });
    if (found.kind === 'stage_model' || found.steps.length === 0) return { stage: { id: found.id, name: found.name } };
    funnel = { id: found.id, name: found.name, main_funnel: found.defaultFor !== null, ...(found.defaultFor ? { site_type: found.defaultFor } : {}) };
    steps = compilerSteps(found.steps);
  }
  if (!steps) throw new ToolFailure('This site has no main funnel yet (it needs a site type and a result it sends). Give funnel_id, or steps: 1 to 6 of {event, path?, method?, page_type?, or_events?}.', { code: 'no_steps' });
  return { funnel, steps };
}

export const funnelReport: McpTool = {
  ...spec('cvl_funnel_report'),
  async run(ctx, args) {
    const window = await readWindowChecked(args, ctx, ctx.reportZone);
    funnelWindow(window);
    const named = await namedFunnel(ctx, args);
    if ('stage' in named) return stageFunnel(ctx, named.stage, window);
    const { funnel, steps } = named;
    const device = str(args.device) ?? undefined;
    let built: { sql: string; stepParams: Array<string | string[]> };
    try {
      built = buildFunnelSql(steps, device);
    } catch (error) {
      throw new ToolFailure(`These steps cannot be counted: ${(error as Error).message}. Steps are 1 to 6 event keys (letters, digits, _), method is whatsapp, tel, mailto, sms or messenger and only on a contact_click step, page_type is a page type and only on a pageview step with no path, or_events is up to 4 more event keys, device is phones or computers (mobile, tablet and desktop also work).`, { code: 'bad_steps' });
    }
    // CVL-388 S17: the days the nightly job stored (funnel_daily), today counted live. They are days of the
    // site's report zone, so they answer only a window counted in that zone (a UTC site, on this UTC door).
    const siteZone = (await ctx.db.query<{ tz: string }>(REPORT_ZONE_SQL, [ctx.workspaceId]))[0]?.tz;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: window.time_zone }).format(new Date());
    const stored = siteZone === window.time_zone
      ? await readStoredFunnel((q: string, p: unknown[]) => ctx.db.query(zoned(q, window.time_zone), p), { ws: ctx.workspaceId, steps, from: window.from, to: window.to, today, device: device ?? null })
      : null;
    // [removed when published: a note that named a real site or a private business detail]
    // before events_v2 is read, with one day that fits, never scanned.
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const [size] = stored ? [] : await ctx.db.query<{ win: string | number; on_day: string | number }>(FUNNEL_SIZE_SQL, [ctx.workspaceId, window.from, window.to, yesterday]);
    if (!stored && Number(size?.win ?? 0) > FUNNEL_LIVE_MAX_PAGEVIEWS) {
      const day = Number(size?.on_day ?? 0) <= FUNNEL_LIVE_MAX_PAGEVIEWS && !(window.from === yesterday && window.to === yesterday) ? yesterday : null;
      throw new ToolFailure(
        `This site is too big to count a funnel live over ${window.from} to ${window.to} (${Number(size?.win).toLocaleString('en-US')} page views). Funnel counts for large sites are being added.${day ? ` One day fits: from=${day}&to=${day}.` : ''}`,
        { code: 'window_too_large', ...(day ? { try: { from: day, to: day } } : {}) },
      );
    }
    // BACKLOG 74: a step naming an event this site has never sent can only
    // count zero, and says so instead of reading as a measured drop.
    const ever = await everSent(ctx, window.from);
    // "visit" (step 1 "Visited") is every visit, not an event the site sends.
    const unknown = [...new Set(steps.flatMap((s) => [s.event, ...(s.or ?? [])]).filter((e) => e !== VISIT_STEP && !ever.has(e)))];
    const sentEvents = [...ever].filter((k) => !HIDDEN_STEP_KEYS.includes(k)).sort();
    const blob: { steps: number[]; medianSeconds: Array<number | null>; convertedEnd: number } = stored ?? (await ctx.db.query<{ blob: { steps: number[]; medianSeconds: Array<number | null>; convertedEnd: number } }>(
      zoned(built.sql, window.time_zone),
      [ctx.workspaceId, window.from, window.to, ...built.stepParams],
    ))[0]!.blob;
    const verdict = funnelVerdict(blob.steps);
    return {
      evidence: 'measured',
      window,
      device: device ?? 'all',
      funnel,
      counts: 'visits — each visit’s own journey, on the day it started: the visits that did each step at or after the step before it (a landing counts: a visit whose first page is the step-2 page did step 2). A journey that spans two visits is not joined.',
      ...(stored ? { counted_from: 'stored days (counted once a day; today live); medians are not kept per day' } : {}),
      ...(verdict ? { verdict: verdict.sentence, most_lost: verdict.mostLost } : {}),
      steps: steps.map((s, i) => {
        const people = blob.steps[i] ?? 0;
        return {
          position: i + 1,
          event: s.event,
          path_contains: s.path,
          // CVL-821: a saved section step (the page or a page under it) says so; every other page filter is "contains".
          path_match: s.path ? (s.match ?? 'contains') : null,
          method: s.method,
          page_type: s.page_type ?? null,
          or_events: s.or ?? null,
          // CVL-388 S16: the count is visits; `people` is the same number, kept for clients built before 2026-10-23.
          visits: people,
          people,
          // BACKLOG 50: a median gap is a median, and needs the minimum sample
          // of people who made the move — it was quoted from two.
          median_seconds_from_previous: meetsFloor(people) ? (blob.medianSeconds[i] ?? null) : null,
        };
      }),
      finished_and_converted: blob.convertedEnd,
      medians: `median_seconds_from_previous is null where fewer than ${MIN_SAMPLE} visits made that step.`,
      ...(unknown.length > 0
        ? {
            unknown_events: unknown,
            sent_events: sentEvents,
            warning: `This site has never sent ${unknown.join(', ')}, so ${unknown.length === 1 ? 'that step counts' : 'those steps count'} nobody by definition. Events this site sends: ${sentEvents.join(', ')}.`,
          }
        : {}),
      ...((blob.steps[0] ?? 0) === 0
        ? { note: 'Nobody did step 1 in this window. That is what reached us, not proof nobody tried — check cvl_install_verify, and the event key, before treating it as a result.' }
        : {}),
    };
  },
};

type FlowPage = { path: string } & Record<string, unknown>;

export const paths: McpTool = {
  ...spec('cvl_paths'),
  async run(ctx, args) {
    const window = await readWindowChecked(args, ctx, ctx.reportZone);
    const type = readTypeFilter(args);
    try {
      pageFlowSpan(window.from, window.to);
    } catch {
      throw new ToolFailure('A paths window is at most 366 days. Narrow from and to.', { code: 'bad_window', max_days: 366 });
    }
    const rows = await ctx.db.query<{ blob: { totals: Record<string, number>; pages: FlowPage[] } }>(zoned(PAGE_FLOW_SQL, window.time_zone), [
      ctx.workspaceId,
      window.from,
      window.to,
    ]);
    const blob = rows[0]!.blob;
    const only = str(args.path);
    // PT18: each page's type from the store, joined on the path key.
    const typeOf = await pageTypeLookup(ctx);
    const chosen = (only === null ? blob.pages : blob.pages.filter((p) => p.path === only))
      .map((p) => ({ ...p, page_type: typeOf(p.path) }))
      .filter((p) => type === null || p.page_type?.type === type);
    const pages = chosen.slice(0, readLimit(args, 25, 200));
    return {
      evidence: 'measured',
      window,
      counts: 'views are page views; a visit counts here when it has at least one page view in the window. next and prev are the top 5 moves out of and into each page.',
      totals: blob.totals,
      pages_in_window: blob.pages.length,
      pages,
      ...(type !== null ? { type } : {}),
      ...(blob.pages.length === 0
        ? { note: 'No page views reached us in this window. That is a statement about what was recorded — check cvl_install_verify before reading it as no traffic.' }
        : only !== null && chosen.length === 0
          ? { note: `${only} is not among the ${blob.pages.length} busiest pages in this window (the read keeps 200), so it has no row here.` }
          : {}),
    };
  },
};
