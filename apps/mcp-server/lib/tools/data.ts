/**
 * The tools that answer questions about VISITORS — what happened on the site.
 *
 * Every one of these is `evidence: 'measured'` and that word is a promise: the
 * number was counted from events this workspace received. None of them models,
 * estimates or extrapolates. Where a number cannot be counted the tool says so
 * rather than substituting one that can.
 */
import { ownerSourceFields } from '../../../../packages/db/src/error-doors';
import { howSure, laneOf, PUBLIC_LANE } from '../../../../packages/db/src/error-lane';
import { pageConversions } from '../../../../packages/db/src/page-conversions';
import { LEFT_OUT_UNCOUNTED, NOT_READ_IN_TIME, boxOn, kpiDays, readKpiDays, readSessionsDays } from '../../../../apps/web/kpi-sql.mjs';
import { readOrders } from '../../../../apps/web/unstitched-orders-sql.mjs';
import { countSetAsideIssues, issueImpact, listIssues, sessionSummary } from '../../../../packages/db/src/sessions-issues';
import { NOT_YOURS_NOTE } from '../../../../packages/db/src/errors';
import type { ErrorKind, ErrorOwner } from '../../../../packages/db/src/error-owner';
import { listReplayRecordings } from '../../../../packages/db/src/replay';
import { listFunnels, type FunnelKind } from '../../../../packages/db/src/funnels';
import { MIN_SAMPLE, dayInstants, floorReason, meetsFloor } from '../../../../packages/db/src/behaviour-rules';
import { readCursor } from '../paging';
import { neverStampedReason, stageEverStamped } from '../../../../packages/db/src/stage-stamped';
import { purchaseWords } from '../../../../packages/db/src/owner-words';
import { pageTypeLookup, readTypeFilter } from './page-types';
import { SOURCE_CODES, readLikelyBotsDirect, readSources, sourceLabel, sourcePages, sourceRows } from './sources';
import {
  ToolFailure,
  readLimit,
  readWindow, readWindowChecked,
  spec,
  type McpTool,
  type ToolContext,
} from '../registry';

/**
 * WHERE A SESSION CAME FROM, AND WHAT KIND OF FUNNEL IT IS, AS WORDS.
 *
 * `entry_channel` and `funnels.kind` are stored tokens, Ask cites both, and a
 * citation is quoted VERBATIM — so the sheet handed a narration
 * `organic_search` and `stage_model` to use as nouns, which is the same defect
 * as the bare "no" measured on staging (`TAG_WORDS` in core.ts). The token
 * stays in the payload for every caller that branches on it; the phrase is
 * additive and is what the projection cites.
 *
 * THE CHANNEL LIST IS THE TAG'S OWN (packages/tracker/src/channel.ts), not a
 * guess: `direct`, `paid`, `email`, `social`, `campaign`, `referral`,
 * `organic_search`, `llm_referral` and `ai_referral`. `unknown` is this
 * reader's own `COALESCE(entry_channel, 'unknown')` and means the column was
 * never set — said as "not recorded" rather than as a channel, because "we did
 * not record it" is not a place anybody came from.
 *
 * `llm_referral` and `ai_referral` are DIFFERENT POPULATIONS and the phrases
 * keep them apart, exactly as channel.ts's own comment insists: the first is a
 * person who clicked a citation inside an assistant's answer, the second fires
 * on the user agent and describes a crawler fetching the page.
 */
export const CHANNEL_WORDS: Record<string, string> = {
  direct: 'direct',
  organic_search: 'organic search',
  paid: 'a paid ad',
  social: 'social',
  email: 'email',
  referral: 'a link on another site',
  campaign: 'a tagged campaign link',
  llm_referral: "a link inside an AI assistant's answer",
  // Backlog 72: this channel is set from the BROWSER naming an AI assistant —
  // an assistant's own browser or an agent it sent — and real people arrive
  // that way. "A crawler" was a claim the data did not support.
  ai_referral: 'a browser that names an AI assistant, which can be a person using one',
  unknown: 'not recorded',
};

/** The two kinds, in the words this file's own comments already use: the stage
 *  model is what the ingest classifier labels events against, and a step funnel
 *  is one somebody named. `confirmed_by_owner` is the field that says whether
 *  the naming was theirs, so neither phrase claims it. */
export const FUNNEL_KIND_WORDS: Record<FunnelKind, string> = {
  stage_model: 'the stage model your events are classified against',
  steps: 'a named step funnel',
};

/**
 * The workspace's purchase stage, or null.
 *
 * `readKpiDays` takes `purchaseStageId: string | null` and answers differently
 * for each: with an id it counts converted sessions, with null it cannot. The
 * tool RETURNS which of those two happened rather than reporting zero
 * conversions for a workspace that simply has no purchase stage mapped — those
 * are different facts and a model handed the first one concludes the site is
 * broken.
 */
export async function purchaseStage(ctx: ToolContext): Promise<string | null> {
  let rows: Array<{ id: string }>;
  try {
    rows = await ctx.db.query<{ id: string }>(
      // `kind = 'stage_model'` IS LOAD-BEARING, and this reader was the last one
      // in the repo still on the old convention.
      //
      // A workspace has at most one stage model — the classifier ingest labels
      // events against — and any number of owner-authored step funnels. Only the
      // stage model owns `stages` rows, so joining without this filter was safe
      // by CONVENTION rather than by construction. The funnels lane proved the
      // exposure rather than arguing it: backdate a step funnel by ten years and
      // the "first funnel" readers return the wrong funnel. `created_at` is
      // writable, and restores and imports set it.
      //
      // Getting this wrong here would attribute conversions to a stage from a
      // funnel that never classified anything — a wrong NUMBER on the headline
      // report, which is the one failure this product cannot have.
      `select s.id from stages s
         join funnels f on f.id = s.funnel_id
        where f.workspace_id = $1 and f.kind = 'stage_model' and s.key = 'purchase'
        order by s.position asc limit 1`,
      [ctx.workspaceId],
    );
  } catch (error) {
    if (!notMigrated(error)) throw error;
    // `funnels.kind` arrives with migration 0115, which is written and not yet
    // applied. Same refusal `cvl_funnels_list` gives, for the same reason: a 500
    // tells an agent our server is broken when the honest answer is that this
    // deployment has not run the migration. Refusing beats falling back to the
    // unfiltered join — that would answer with a number we cannot stand behind.
    throw new ToolFailure(
      'The headline numbers need the funnel-kind column, and the migration that adds it has not been run on this deployment yet. This is not something your call did wrong, and there is no argument that would make it work.',
      { code: 'not_migrated', capability: 'funnels' },
    );
  }
  return rows[0]?.id ?? null;
}

export const kpi: McpTool = {
  ...spec('cvl_kpi'),
  async run(ctx, args) {
    const window = readWindow(args, ctx.reportZone);
    const stageId = await purchaseStage(ctx);
    // The site's report days (K2), whole days in its zone. CVL-388: Home's visit (bots left out), the
    // door's cvl_kpi read (kpi-sql.mjs), never reports.kpiTotals' event-derived one.
    // CVL-582 S17c (review #1836 r2): over an archived month its raw paths refuse; said in plain words, not "failed on our side".
    // CVL-1035: the left-out count is read on its own, boxed, so it never costs the figures.
    const totals = await readKpiDays((sql, p) => ctx.db.query(sql, p), ctx.workspaceId, stageId, window.from, window.to, window.time_zone,
      undefined, boxOn(ctx.db))
      .catch((error: { code?: string; message?: string; months?: string[] }) => {
        if (error?.code === 'archived') throw new ToolFailure(String(error.message), { code: 'archived', months: error.months ?? [] });
        throw error;
      });
    // CVL-388 unstitched orders (option A): orders the shop sent with no visit, said apart (unstitched-orders-sql.mjs).
    const span = dayInstants(window.from, window.to, window.time_zone);
    // CVL-572: the site's type, as Home reads it (a Confirmed or Estimated one), for the sentences in its own words.
    const [typed] = await ctx.db.query<{ type: string | null }>(
      `select type from site_types where workspace_id = $1 and status in ('confirmed', 'estimated')`, [ctx.workspaceId]);
    const siteType = typed?.type ?? null;
    const orders = await readOrders((sql, p) => ctx.db.query(sql, p), ctx.workspaceId, stageId, span.from, span.to, purchaseWords(siteType));
    const rate = (n: number, d: number): number | null =>
      d === 0 ? null : Math.round((n / d) * 10000) / 100;
    // BACKLOG 44 / 50 — the conversion rate's state, said rather than implied
    // by a 0.00%: no purchase stage, a stage nothing has ever reached, no
    // sessions, or fewer than the minimum sample.
    const stamped = stageId === null ? false : await stageEverStamped(ctx.db, ctx.workspaceId, stageId);
    const conversionState =
      stageId === null ? 'unmapped'
      : !stamped ? 'never_stamped'
      : totals.sessions === 0 ? 'absent'
      : !meetsFloor(totals.sessions) ? 'sub_threshold'
      : 'ok';
    return {
      evidence: 'measured',
      window,
      visitors: totals.visitors,
      // [removed when published: a note that named a real site or a private business detail]
      ...(totals.visitors_estimated ? { visitors_estimated: true } : {}),
      sessions: totals.sessions,
      converted_sessions: totals.converted_sessions,
      // A RATE OVER ZERO SESSIONS IS NULL, NOT ZERO. "0% conversion" is a claim
      // about behaviour; "no sessions to divide by" is a claim about coverage,
      // and a model cannot tell them apart once both print as 0.
      conversion_rate_pct: conversionState === 'ok' ? rate(totals.converted_sessions, totals.sessions) : null,
      conversion_state: conversionState,
      ...(conversionState === 'never_stamped' ? { conversion_reason: neverStampedReason(siteType) } : {}),
      ...(conversionState === 'sub_threshold' ? { conversion_reason: floorReason(totals.sessions, 'sessions') } : {}),
      crash_free_rate_pct:
        meetsFloor(totals.sessions) ? rate(totals.sessions - totals.errored_sessions, totals.sessions) : null,
      min_sample: MIN_SAMPLE,
      engaged_ms_median: totals.engaged_ms_median,
      lcp_p75_ms: totals.lcp_samples !== null && meetsFloor(totals.lcp_samples) ? totals.lcp_p75_ms : null,
      lcp_samples: totals.lcp_samples,
      purchase_events: totals.purchase_events,
      // CVL-921 S11: the likely-bot visits left out of `sessions`, said beside them as Home says them.
      likely_bot_visits: totals.likely_bot_visits,
      ...(totals.likely_bot_visits === null ? { left_out_note: LEFT_OUT_UNCOUNTED } : {}),
      // CVL-1035 (Q95): the boxed parts that ran out of time (their figures null), each with why; the rest are complete.
      ...(totals.unread.length > 0 ? { not_read_in_time: Object.fromEntries(totals.unread.map((part) => [part, NOT_READ_IN_TIME[part]])) } : {}),
      // Home's Orders: the visits that reached the purchase step plus the orders with no visit (never in a rate). Null with
      // no purchase stage. converted_sessions is a different count: the visits whose sessions.converted latch is set
      // (a purchase-stage event at ingest, CVL-1016; not "any goal marker"), likely bots left out.
      orders,
      // Said in the same breath, per the voice law.
      purchase_stage_mapped: stageId !== null,
      ...(stageId === null
        ? {
            limit:
              'This workspace has no purchase stage mapped, so converted_sessions is 0 because nothing counts as a sale here — not because visitors did not buy.',
          }
        : {}),
      ...(totals.lcp_samples === 0
        ? { speed_limit: 'No page-speed samples arrived in this window, so lcp_p75_ms is null rather than fast.' }
        : {}),
    };
  },
};

/**
 * Whether this workspace has a purchase stage, WITHOUT turning a missing
 * migration into a dead tool.
 *
 * `purchaseStage` refuses outright when `funnels.kind` is absent, which is the
 * right answer for `cvl_kpi` — that tool cannot count a conversion at all
 * without the column. `cvl_sessions_summary` can: `sessions.converted` is a
 * stored flag, latched at ingest. What it loses on an unmigrated deployment is
 * only the ability to EXPLAIN a zero, so that is what it says it lost.
 *
 * Three states, per §6.4, and they are three different sentences:
 *   true  — attempted, answered: a purchase stage exists.
 *   false — attempted, answered: there is none, so nothing counts here.
 *   null  — attempted, no usable answer: we could not look.
 */
async function purchaseStageMapped(ctx: ToolContext): Promise<boolean | null> {
  try {
    return (await purchaseStage(ctx)) !== null;
  } catch (error) {
    if (error instanceof ToolFailure && error.detail?.code === 'not_migrated') return null;
    throw error;
  }
}

export const sessionsSummary: McpTool = {
  ...spec('cvl_sessions_summary'),
  async run(ctx, args) {
    // BACKLOG 101: the channel split for a chosen window. Both or neither of
    // from / to; neither keeps the all-time answer this tool always gave.
    const windowed = typeof args.from === 'string' || typeof args.to === 'string';
    const window = windowed ? await readWindowChecked(args, ctx, ctx.reportZone) : null;
    // CVL-1035: from the rollups when the site has them (kpi-sql.mjs readSessionsDays), else every session as before.
    // All time is the rollups' reach (kpiDays: a year; no site's data is older) through today.
    const days = window ? [window.from, window.to] : kpiDays(null, new Date().toISOString().slice(0, 10) + 'T23:59:59Z');
    const rolled = days && await readSessionsDays((sql, p) => ctx.db.query(sql, p), ctx.workspaceId, days[0]!, days[1]!,
      window?.time_zone ?? 'UTC', undefined, boxOn(ctx.db));
    const s = rolled
      ? { ...rolled, crash_free_rate: rolled.sessions === 0 ? null : Math.round(((rolled.sessions - rolled.crashed) / rolled.sessions) * 1000) / 1000 }
      : await sessionSummary(ctx.db, ctx.workspaceId, window ? dayInstants(window.from, window.to, window.time_zone) : { from: null, to: null });
    const stageMapped = await purchaseStageMapped(ctx);
    // CVL-388 S15a: Traffic › Sources' nine rows, over the same visits (they sum to sessions). S5 (R-S5-B01): the
    // direct row also says how many likely bots came in direct, left out of its visits.
    const sources = sourceRows(await readSources(ctx, window), await readLikelyBotsDirect(ctx, window));
    return {
      evidence: 'measured',
      window: window ?? 'all time',
      sessions: s.sessions,
      converted: s.converted,
      crashed: s.crashed,
      // A RATE OVER ZERO SESSIONS IS NULL, NOT ONE — the same law `cvl_kpi`
      // obeys eight lines above, in the same file. `crash_free_rate: 1` over
      // no sessions reads as "100% of your sessions are crash-free" about a
      // site whose tag was never installed.
      crash_free_rate: s.crash_free_rate,
      // And an average over no rows is null, not "0 ms of engagement".
      // The MEDIAN, the statistic cvl_kpi publishes (backlog 73); the mean was
      // a second number for the same question.
      engaged_ms_median: s.engaged_ms_median,
      // The channel token stays; `source` is the same fact in words a sentence
      // can carry. See CHANNEL_WORDS.
      by_channel: s.by_channel.map((c) => ({ ...c, source: CHANNEL_WORDS[c.channel] })),
      sources,
      not_a_visit_sessions: s.not_a_visit_sessions,
      ...(s.not_a_visit_sessions === null ? { left_out_note: LEFT_OUT_UNCOUNTED } : {}),
      purchase_stage_mapped: stageMapped,
      // Said in the same breath, per the voice law. NEVER ATTEMPTED is what
      // zero sessions means here: nothing has reached us for this workspace at
      // all, which is a statement about coverage and not about behaviour.
      ...(s.sessions === 0
        ? {
            limit:
              'This workspace has no visits on record at all, so the rates and the average are null rather than a reading. That is a statement about what has reached us, not about how the site behaves — nothing has, which usually means the tag is not on the site or has stopped sending.',
          }
        : {}),
      ...(stageMapped === false
        ? {
            conversion_limit:
              'This workspace has no purchase stage mapped, so converted is 0 because nothing counts as a sale here — not because visitors did not buy.',
          }
        : {}),
      ...(stageMapped === null
        ? {
            conversion_limit:
              'We could not check whether this site has a purchase stage mapped: this deployment has not run the migration that says which funnel is the stage model. So converted is a real count of visits flagged when they arrived, and we cannot tell you whether a 0 means nobody bought or that nothing here counts as a sale.',
          }
        : {}),
    };
  },
};

/**
 * THE SITE'S PROBLEMS, NOT EVERY STORED GROUP (Errors room, Ruling R9). A set-aside group — our own
 * code, a browser or extension, the network, or an owner's "not now" — and a group merged into another
 * are left out, and how many were set aside is said in the same breath rather than silently dropped.
 * `kind`, `owner` and `status` are the stored columns the classifier and lifecycle wrote.
 */
/** An open group not seen for this long reads as dormant, not "ongoing" (backlog 56). */
export const DORMANT_AFTER_DAYS = 14;

/** Buying-page errors first, the rest in the order they came (a stable partition). */
const moneyFirst = <T extends { buying_page_visits: number }>(rows: T[]): T[] =>
  [...rows.filter((r) => r.buying_page_visits > 0), ...rows.filter((r) => r.buying_page_visits === 0)];

export const issuesList: McpTool = {
  ...spec('cvl_issues_list'),
  async run(ctx, args) {
    // BACKLOG 7 / 56: a page at a time, and an optional window (the site's report days) —
    // a group is in it when it was seen at any point inside it.
    const limit = readLimit(args, 25, 200);
    let offset: number;
    try {
      offset = readCursor(args.cursor);
    } catch {
      throw new ToolFailure('cursor is the next_cursor an earlier answer gave, unchanged. Leave it out to start from the first row.', { code: 'bad_cursor' });
    }
    const windowed = typeof args.from === 'string' || typeof args.to === 'string';
    const window = windowed ? await readWindowChecked(args, ctx, ctx.reportZone) : null;
    const span = window ? dayInstants(window.from, window.to, window.time_zone) : null;
    const fetched = await listIssues(ctx.db, ctx.workspaceId, limit + 1, {
      sitesProblemsOnly: true,
      notYoursLast: true,
      offset,
      seenFrom: span?.from ?? null,
      seenTo: span?.to ?? null,
    });
    const rows = fetched.slice(0, limit);
    const truncated = fetched.length > limit;
    const setAside = await countSetAsideIssues(ctx.db, ctx.workspaceId);
    const impact = await issueImpact(ctx.db, ctx.workspaceId, rows.map((r) => r.fingerprint));
    const dormantBefore = Date.now() - DORMANT_AFTER_DAYS * 86_400_000;
    const facts = (r: (typeof rows)[number]) => ({
      owner: r.owner as ErrorOwner, status: r.status, ownerSource: r.owner_source, kind: r.kind as ErrorKind, hasStack: r.has_stack,
    });
    const shape = (r: (typeof rows)[number]) => ({
      fingerprint: r.fingerprint,
      title: r.title,
      culprit: r.culprit,
      level: r.level,
      kind: r.kind,
      owner: r.owner,
      // Final review, item 7: who placed it — Jev's placement is an estimate, and says so.
      ...ownerSourceFields(r.owner_source),
      status: r.status,
      // The stored status is the lifecycle's last move; an open group that
      // has not fired in DORMANT_AFTER_DAYS is quiet, whatever it says.
      dormant: !r.resolved && r.status !== 'ignored' && Date.parse(r.last_seen) < dormantBefore,
      first_seen: r.first_seen,
      last_seen: r.last_seen,
      event_count: r.event_count,
      // Story 11: how many people it hit, all time like event_count (measured; internal traffic left out).
      people: impact.get(r.fingerprint)?.people ?? 0,
      // CVL-388 S20: what it cost in visits, and how many of those were on a page where people buy or get in touch.
      visits: impact.get(r.fingerprint)?.visits ?? 0,
      buying_page_visits: impact.get(r.fingerprint)?.buying_page_visits ?? 0,
      // CVL-388 S20: the room's lane and "How sure are we" (error-lane.ts).
      lane: PUBLIC_LANE[laneOf(facts(r))],
      how_sure: howSure(facts(r)),
      resolved: r.resolved,
    });
    return {
      evidence: 'measured',
      window: window ?? 'all time',
      count: rows.length,
      truncated,
      next_cursor: truncated ? String(offset + rows.length) : null,
      dormant_after_days: DORMANT_AFTER_DAYS,
      set_aside: setAside,
      ...(setAside > 0
        ? { set_aside_note: `${setAside} more are not a problem for the site — Convertlyft's own code, a browser or its extensions, the network, or ones the owner marked not a problem — and are not listed.` }
        : {}),
      // Q6-A (backlog 56): the site's own first; the platform's and apps' in their own section after —
      // they still break the site for visitors, and their fix is not in the owner's code.
      // CVL-388 S20: the split is the lane, so a stackless error placed on an app by its page address stays here.
      // CVL-388 S20 (errors-seer item 2): on this page, an error that hit a buying page comes first, as in the room.
      issues: moneyFirst(rows.filter((r) => laneOf(facts(r)) !== 'appMaker').map(shape)),
      not_yours_to_fix: rows.filter((r) => laneOf(facts(r)) === 'appMaker').map(shape),
      not_yours_note: NOT_YOURS_NOTE,
      impact_note: 'visits is how many visits each error happened in, all time; buying_page_visits how many of those it hit a page where people buy or get in touch (a product, cart, checkout, contact, booking or sign-up page). On this page the errors that hit a buying page are listed first.',
      owners_note: 'lane says who acts on each one: yours_to_fix is the site’s own code and cant_see is an error we could not trace to a file (no stack, or nothing placed it) — both in issues; tell_app_maker is the site builder or an installed app — in not_yours_to_fix, listed because they still break the site for visitors. how_sure: exact_spot (the stack or address is the site’s own), which_app (an app’s or the platform’s), cant_see (we cannot see where it came from). owner says whose code it is.',
    };
  },
};

export const issueDetail: McpTool = {
  ...spec('cvl_issue_detail'),
  async run(ctx, args) {
    const fingerprint = typeof args.fingerprint === 'string' ? args.fingerprint.trim() : '';
    if (fingerprint === '') {
      throw new ToolFailure(
        'cvl_issue_detail needs a fingerprint. Call cvl_issues_list first — every row carries one.',
        { code: 'missing_argument', argument: 'fingerprint', from_tool: 'cvl_issues_list' },
      );
    }
    const rows = await ctx.db.query<{
      fingerprint: string; title: string; culprit: string | null; level: string | null;
      first_seen: string; last_seen: string; event_count: number; resolved: boolean;
      kind: string; owner: string; owner_source: string; status: string; has_stack: boolean | null;
    }>(
      // `kind`, `owner`, `status`: the stored classifier and lifecycle columns (Ruling R9). `resolved`
      // keeps its key but reads `status` — the lifecycle no longer maintains the legacy column (item 10).
      `select fingerprint, title, culprit, level,
              to_char(first_seen AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as first_seen,
              to_char(last_seen  AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as last_seen,
              event_count, (status = 'resolved') as resolved, kind, owner, owner_source, status, has_stack
         from issue_groups where workspace_id = $1 and fingerprint = $2`,
      [ctx.workspaceId, fingerprint],
    );
    const row = rows[0];
    if (!row) {
      // A REFUSAL A MODEL CAN ACT ON, not a bare 404. The fix is always the
      // same call, so the refusal names it.
      throw new ToolFailure(
        `no error group with fingerprint ${fingerprint} in this workspace. Call cvl_issues_list to see the fingerprints that exist.`,
        { code: 'not_found', argument: 'fingerprint', from_tool: 'cvl_issues_list' },
      );
    }
    const { owner_source: ownerSource, ...rest } = row;
    // CVL-388 S20: the room's lane and "How sure are we" (error-lane.ts), as cvl_issues_list says them.
    const facts = { owner: row.owner as ErrorOwner, status: row.status, ownerSource, kind: row.kind as ErrorKind, hasStack: row.has_stack };
    // Final review, item 7: who placed the owner — Jev's placement is an estimate, and says so.
    return { evidence: 'measured', ...rest, ...ownerSourceFields(ownerSource), lane: PUBLIC_LANE[laneOf(facts)], how_sure: howSure(facts) };
  },
};

export const replaysList: McpTool = {
  ...spec('cvl_replays_list'),
  async run(ctx, args) {
    const rows = await listReplayRecordings(ctx.db, ctx.workspaceId, readLimit(args, 25, 200));
    return {
      evidence: 'indexed',
      count: rows.length,
      replays: rows,
      note: 'Recordings hold no typed content, in any mode. Lengths only.',
    };
  },
};


/**
 * Postgres says "this deployment has not run that migration yet" in two codes.
 *
 * `listFunnels` reads `funnels.kind`, `funnels.source` and the `funnel_steps`
 * table, all of which arrive in migration 0115. That migration is written and
 * NOT yet applied to production, so on prod today this query raises rather than
 * returns — and a 500 tells an agent our server is broken when the honest
 * answer is that the feature is not live here.
 */
function notMigrated(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  // 42703 undefined_column · 42P01 undefined_table
  return code === '42703' || code === '42P01';
}

export const funnelsList: McpTool = {
  ...spec('cvl_funnels_list'),
  async run(ctx) {
    let rows;
    try {
      rows = await listFunnels(ctx.db, ctx.workspaceId);
    } catch (error) {
      if (!notMigrated(error)) throw error;
      // Say the limit in the same breath, and say it as a fact about this
      // deployment rather than as a fault the caller can fix.
      throw new ToolFailure(
        'Named funnels are not live on this deployment yet — the migration that adds them has not been run here. This is not something your call did wrong, and there is no argument that would make it work.',
        { code: 'not_migrated', capability: 'funnels' },
      );
    }
    return {
      evidence: 'indexed',
      count: rows.length,
      funnels: rows.map((f) => ({
        // THE IDENTITY. Stable across rename; the only handle worth holding.
        id: f.id,
        name: f.name,
        // Surfaced because an agent cannot otherwise tell the ingest classifier
        // from a funnel somebody drew, and must not treat them alike.
        kind: f.kind,
        // The same kind in words a sentence can carry. See FUNNEL_KIND_WORDS.
        what_kind: FUNNEL_KIND_WORDS[f.kind],
        source: f.source,
        // A suggestion is MODELLED, not measured, and nobody has confirmed it.
        // An agent that quotes a suggested funnel as the site structure is
        // quoting our guess back at the owner as their own decision.
        evidence: f.source === 'suggested' ? 'modelled' : 'indexed',
        confirmed_by_owner: f.source !== 'suggested',
        created_at: f.createdAt,
        steps: f.steps.map((step) => ({
          // Stable across rename, reorder and in-place edits.
          id: step.id,
          // PRESENTATION ONLY. Rewritten on every save, so it is reported for
          // ordering and is never an identity.
          position: step.position,
          event_key: step.eventKey,
          path_contains: step.pathContains,
          // CVL-821: how the page filter matches, "contains" or "section" (the page or a page under it); null with none.
          path_match: step.pathContains ? (step.pathMatch ?? 'contains') : null,
          // PT16: how the person got in touch, on a contact_click step; null = any way.
          method: step.method,
        })),
        ...(f.kind === 'stage_model'
          ? { steps_note: 'A stage model keeps its steps as stages, not as funnel steps, so this list is empty by design rather than because nothing is configured.' }
          : {}),
      })),
    };
  },
};

/**
 * WHICH PAGES THE CONVERTED SESSIONS CAME FROM.
 *
 * Added 2026-09-01, from a live transcript. The owner asked exactly that on
 * [removed when published: a note that named a real site or a private business detail]
 * the readings" — while the dashboard's Paths page had been showing it all
 * along, off the same two columns. The assistant told an owner the product
 * could not do something the product does, which is worse than a missing
 * feature: it is the product misreporting itself.
 *
 * ENTRY PAGE, AND THE PAYLOAD SAYS SO. Where the session started is not where
 * the purchase fired, and a reading that quietly answered the other question
 * would put a wrong sentence in front of a customer.
 */
export const pageConversionsTool: McpTool = {
  ...spec('cvl_page_conversions'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    const window = await readWindowChecked(args, ctx, ctx.reportZone);
    const type = readTypeFilter(args);
    if (args.source !== undefined) return bySource(ctx, args.source, window, type);
    const stageId = await purchaseStage(ctx);
    const counted = await pageConversions(ctx.db, ctx.workspaceId, stageId, {
      // The site's report days (K2), first instant to last (backlog 49): this read was UTC
      // midnight to midnight and dropped the whole of the last day.
      ...dayInstants(window.from, window.to, window.time_zone),
      // [removed when published: a note that named a real site or a private business detail]
      // customer, and counting them would flatter every page here.
      includeInternal: false,
    });
    // BACKLOG 50: a page's rate under the minimum sample is withheld.
    // PT18: each page's type from the store, joined on the path key.
    const typeOf = await pageTypeLookup(ctx);
    const pages = counted
      .map((p) => ({ ...(meetsFloor(p.sessions) ? p : { ...p, purchase_rate: null, goal_rate: null }), page_type: typeOf(p.path) }))
      .filter((p) => type === null || p.page_type?.type === type);
    return {
      evidence: 'measured' as const,
      window,
      attribution: 'entry page — the visit’s first page view in the window (cvl_paths counts the same as started), not where the sale or enquiry happened. A visit with no page view, such as a checkout that sends none, is on no page.',
      // TWO COUNTS, NAMED, BECAUSE THE PRODUCT HAS TWO. `purchase_sessions` is
      // the numerator behind the KPI header's conversion rate;
      // `goal_sessions` is the broader flag the Paths page shows. Measured on
      // [removed when published: a note that named a real site or a private business detail]
      // different questions. Picking one silently would contradict whichever
      // screen the owner opened next.
      counts: {
        purchase_sessions: 'visits with a purchase-stage event — what cvl_kpi counts',
        goal_sessions: 'visits flagged as bought or got in touch by any goal marker — what the Journeys page shows',
      },
      purchase_stage_mapped: stageId !== null,
      pages,
      ...(type !== null ? { type } : {}),
      rates: `purchase_rate and goal_rate are fractions of the page's visits, null where fewer than ${MIN_SAMPLE} visits started there.`,
      ...(pages.length === 0
        ? {
            limit:
              'No visits with a page view reached us in this window. That is a statement about what was recorded, not about how the pages perform.',
          }
        : {}),
      ...(stageId === null
        ? {
            limit:
              'This workspace has no purchase stage mapped, so purchase_sessions is null on every page rather than zero — we cannot count a sale nobody has defined. The goal_sessions column still counts.',
          }
        : {}),
    };
  },
};

/** CVL-388 S15a: one source's landing pages (Traffic › Sources), each against the source's own rate. */
async function bySource(ctx: ToolContext, source: unknown, window: ReturnType<typeof readWindow>, type: string | null) {
  if (typeof source !== 'string' || !SOURCE_CODES.includes(source)) {
    throw new ToolFailure(`source must be one of ${SOURCE_CODES.join(', ')}`, { code: 'bad_argument' });
  }
  const read = sourcePages(await readSources(ctx, window), source);
  const typeOf = await pageTypeLookup(ctx);
  const pages = read.pages.map((p) => ({ ...p, page_type: typeOf(p.path) })).filter((p) => type === null || p.page_type?.type === type);
  return {
    evidence: 'measured' as const,
    window,
    attribution: 'landing page — the page a visit from this source started on, for visits that started in the window, as Traffic › Sources counts them. Results are visits flagged as bought or got in touch by any goal marker.',
    source,
    label: sourceLabel(source),
    source_visits: read.visits,
    source_conversions: read.conversions,
    source_rate: read.rate,
    pages,
    ...(type !== null ? { type } : {}),
    rates: 'rate is results over the page’s visits. vs_source_average compares it with the source’s own rate (ratio = page rate ÷ source rate) only when the page was expected to have at least 5 (page visits × source rate); otherwise it is null with gate too_few.',
    ...(pages.length === 0 ? { limit: 'No visits from this source reached us in this window. That is a statement about what was recorded, not about how the pages perform.' } : {}),
  };
}
