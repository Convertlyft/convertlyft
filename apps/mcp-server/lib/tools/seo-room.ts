/**
 * SEO ROOM REBUILD (PRD 2026-10-07) — the room's reads and free writes on the
 * machine door, answered by the SAME handlers the room uses
 * (`apps/web/seo-room-*.mjs`), so a token sees exactly what the room sees.
 *
 * The two paid steps, `cvl_seo_run_flow` and `cvl_seo_make_brief`, run here
 * under `seo:write` since Agent Surface S11 (D26): the room's own handlers with
 * the room's own chain behind them (`apps/web/seo-room-door.mjs`), so every
 * purchase passes the chain's gate — 0245's platform ceiling,
 * then this site's daily ceiling — and is metered like the room's.
 *
 * THE CHAIN IS HANDED IN BY THE MCP DOORS (`provideRoomChain`), not imported
 * here: this catalogue is also bundled into connect-server for Ask, and the
 * chain reaches modules naming tables that pool's role must never touch (0211).
 * A door that has not provided it refuses the two paid steps and buys nothing. The chain's limits a dry run names
 * come from seo-chain-limits.mjs, a module with no imports.
 */
import { readFlow, readKeywords, readKeyword, readCompetitors, readOpportunities, readBrief, readDrafts, marketOf, gscHealth } from '../../../web/seo-room-reads.mjs';
import { readBriefFacts } from '../../../web/seo-brief-facts.mjs';
import { readBriefRead, BRIEF_READ_FLAG } from '../../../web/seo-brief-read.mjs';
import { isFlagOn } from '../../../../packages/db/src/runtime-flags';
import { GSC_REFUSED, gscNextLine } from '../../../../packages/db/src/owner-words';
import { isGscRefused } from '../../../../packages/db/src/gsc-refused.mjs';
import { readAgencyMatrix, readRankRoom } from '../../../web/seo-room-dashboard.mjs';
import { createRoomActions, DRY_RUN } from '../../../web/seo-room-actions.mjs';
// @ts-expect-error — plain ESM JavaScript, no types (as the room's other modules).
import { norm } from '../../../web/seo-flow-text.mjs';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { allowanceAfter, dryRun, holdToConfirmCost, type AllowanceUse } from './spend';
// @ts-expect-error — plain ESM JavaScript, no types (as the room's other modules).
import { countedThisMonth } from '../../../web/seo-allowances.mjs';
// @ts-expect-error — plain ESM JavaScript, no types (as the room's other modules).
import { AUTO_BRIEFS } from '../../../web/seo-chain-limits.mjs';
// @ts-expect-error — plain ESM JavaScript, no types (as the room's other modules).
import { norm } from '../../../web/seo-flow-text.mjs';
import { SEO_CHAIN_MAX_CREDITS } from '../../../../packages/tools/src/seo-room-tool-specs';
import { poolOf, requireSpendRight, seatRefusal } from './seo-research';
import { keywordEstimates, opportunityEstimates, roomPage, stageOf, tidyOpportunityRow, withMarket } from './seo-shape';
import { searchConsoleAge } from './gsc-age';
// @ts-expect-error — plain ESM JavaScript, no types (as the room's other modules).
import { briefMarket, storedSerp } from '../../../web/seo-research-store.mjs';
// @ts-expect-error — plain ESM JavaScript, no types (as the room's other modules).
import { norm } from '../../../web/seo-flow-text.mjs';
// @ts-expect-error — plain ESM JavaScript, no types (as the room's other modules).
import { NOT_LISTED, pageOf } from '../../../web/seo-issue-marks.mjs';
import { pageListed } from '../../../web/seo-audit-issue-types.mjs';

type Args = Record<string, unknown>;

/** CVL-388 S2: the sentence for a room refusal that brought none of its own. */
const REASONS: Record<string, string> = {
  not_found: 'Nothing matches that here: check the name or id against the list this tool reads from.',
  run_active: 'An SEO chain run is already going for this site; cvl_seo_flow follows it.',
  // CVL-446 #7: never "spending" nor a figure.
  // A plan cap (keywords, markets) or the day's limit: said without claiming which (each gives its own reason when it can).
  limit_reached: 'That would go past a limit on this site’s plan, so nothing was changed. cvl_usage shows the limits.',
  bad_request: 'The arguments do not fit this tool; its inputSchema says what it takes.',
};

/** A room answer `{ _status, error, reason?, ...detail }` as a refusal with code, reason and status. */
export function roomRefusal(out: Args & { _status?: number; error?: unknown; reason?: unknown }): ToolFailure {
  const { _status, error, reason, ...rest } = out;
  const code = typeof error === 'string' && error ? error : 'refused';
  const why = typeof reason === 'string' && reason ? reason : REASONS[code] ?? 'Convertlyft refused this call; nothing was bought or changed.';
  return new ToolFailure(why, { ...rest, code, reason: why, http_status: _status });
}

const asRead = (name: string, run: (ctx: ToolContext, args: Args) => Promise<unknown>): McpTool => ({
  ...spec(name),
  async run(ctx, args) {
    const out = (await run(ctx, withMarket(args ?? {}))) as Record<string, unknown> & { _status?: number; error?: string };
    if (out?._status && out._status >= 400) throw roomRefusal(out);
    return { ...out, evidence: 'indexed' };
  },
});

export type RoomActions = Record<string, (ws: string, body: Args) => Promise<unknown>>;
type ChainedRoomActions = (deps: {
  pool: ReturnType<typeof poolOf>; env: Record<string, string | undefined>;
  isFlagOn?: (pool: unknown, name: string) => Promise<boolean>;
}) => RoomActions;

let chained: ChainedRoomActions | null = null;
/** The MCP doors hand in `doorRoomActions` (apps/web/seo-room-door.mjs) at load. */
export function provideRoomChain(fn: ChainedRoomActions): void {
  chained = fn;
}

/** The room's actions — the same handlers the room's /seo/action runs; with its chain for a paid step. */
export function roomActions(ctx: ToolContext, paid: boolean): RoomActions {
  if (!paid) return createRoomActions({ pool: poolOf(ctx), bust: () => {}, chain: null });
  if (!chained) throw new ToolFailure('This door does not run the SEO chain. Nothing was bought.', { code: 'not_served_here', http_status: 501 });
  // CVL-461 S16/S8: the chain's brief maker reads seo_queue_lanes through the door's flag reader.
  return chained({ pool: poolOf(ctx), env: process.env, isFlagOn: (_p, name) => isFlagOn(ctx.db as never, name) });
}

/** CVL-446 #7b: the free writes whose room action previews (dryRun) the plan allowance it would use. */
const PREVIEWS = new Set(['track-keywords', 'set-competitor-state']);

const asWrite = (name: string, action: string, shape: (args: Args) => Args = (a) => a, paid = false): McpTool => ({
  ...spec(name),
  async run(ctx, args) {
    // #90: a paid step's worst case, said before it runs; a dry run buys nothing.
    if (paid && (args.dry_run === true || args.confirm_cost !== undefined)) {
      const est = await chainEstimate(ctx, name, args ?? {});
      if (args.dry_run === true) return dryRun(ctx, name, est.extra, est.uses);
      holdToConfirmCost(args, est.credits);
    }
    // The room's paid presses need the ai_spend right; seo:write alone maps to experiments.
    if (paid) await requireSpendRight(ctx);
    // CVL-446 #7b: dry_run reaches only the two room actions that take it; every other write ignores it as before.
    // Anything but a boolean is refused: "true" or 1 must never fall through to a real write.
    const preview = PREVIEWS.has(action) && args?.dry_run !== undefined;
    if (preview && typeof args.dry_run !== 'boolean') throw new ToolFailure('dry_run is true or false.', { code: 'invalid_argument', field: 'dry_run' });
    let out: Record<string, unknown> & { _status?: number; error?: string; reason?: string };
    const actions = roomActions(ctx, paid);
    try {
      const body: Args = shape(snakeAliases(withMarket(args ?? {})));
      if (preview) {
        delete body.dry_run;
        if (args.dry_run) (body as Record<symbol, unknown>)[DRY_RUN] = true;
      }
      out = (await actions[action]!(ctx.workspaceId, body)) as typeof out;
    } catch (error) {
      throw new ToolFailure((error as Error).message);
    }
    if (out?._status && out._status >= 400) throw roomRefusal(out);
    // CVL-446 #7b: a free write's dry run (the room ran every check and wrote nothing): the allowance it would use.
    if (out?.dryRun === true) {
      const p = out as unknown as { kind: AllowanceUse['kind']; adding: number; refused: Args | null; previous?: string };
      // The plan cap's 409 carries its sentence as limit.line, not reason; both reach the caller.
      const r = p.refused as (Args & { limit?: Args }) | null;
      const refused = r ? { code: String(r.error ?? 'refused'), reason: String(r.reason ?? r.limit?.line ?? ''), ...(r.limit ? { limit: r.limit } : {}) } : null;
      // The tool's own keys, as they stand with nothing changed: nothing tracked; the competitor's state unmoved.
      const own = p.kind === 'keywords' ? { tracked: 0 } : { previous: p.previous ?? 'none', dismissUntil: null };
      return { ok: true, ...own, dry_run: true, tool: name, allowance: await allowanceAfter(ctx, { kind: p.kind, count: p.adding }), would_refuse: refused, note: 'Nothing was changed.' };
    }
    return out;
  },
});

/**
 * CVL-388: a Site audit issue marked Not a problem (its old name, cvl_seo_issue_on_purpose, was removed 16 Dec: CVL-1062). Every MCP write
 * previews first, as cvl_todo_mark does: without dry_run:false nothing is written, and the answer says what
 * would change and the exact call that applies it. Applied, it names the call that undoes it.
 */
function issueMark(name: string, flag: 'not_a_problem'): McpTool {
  // CVL-461 S25b review: only the tool's own keys reach the room action, so no MCP call can file "This is wrong".
  const write = asWrite(name, 'issue-on-purpose', (a) => ({ issueId: a.issue, on: a[flag] !== false, ...(a.page != null ? { page: a.page } : {}), ...(a.dry_run !== undefined ? { dry_run: a.dry_run } : {}) }));
  return {
    ...write,
    async run(ctx, args) {
      const issue = String(args?.issue ?? '').trim().slice(0, 128);
      if (!issue) throw new ToolFailure('issue is required: the issue id, as cvl_seo_audit lists it.', { code: 'bad_arguments' });
      const after = args[flag] !== false;
      // CVL-398 (0459): with page, that one page's mark.
      const page = args.page == null ? null : pageOf(args.page);
      if (args.page != null && !page) throw new ToolFailure('page is the full address of one page (http or https), as cvl_seo_audit lists it.', { code: 'bad_arguments' });
      // A mark is saved only where it counts: one of this issue's pages on the latest crawl (pageListed).
      if (page && after) {
        const listed = await pageListed(poolOf(ctx), process.env, ctx.workspaceId, issue, page);
        if (listed !== true) throw new ToolFailure(NOT_LISTED[String(listed) as 'false' | 'null'], { code: listed === false ? 'page_not_listed' : 'page_marks_unavailable' });
      }
      const [row] = await ctx.db.query<{ on: boolean }>(page
        ? 'select true as on from seo_issue_not_a_problem_pages where workspace_id = $1 and issue_id = $2 and page_url = $3'
        : 'select true as on from seo_issue_on_purpose where workspace_id = $1 and issue_id = $2', page ? [ctx.workspaceId, issue, page] : [ctx.workspaceId, issue]);
      const before = row?.on === true;
      // Deprecated aliases of the old {ok, issueId, onPurpose} answer, kept until 2026-11-20 (S0b: alias, not remove).
      const head = { evidence: 'indexed' as const, issue, page, before, after, issueId: issue, onPurpose: after };
      if (args.dry_run !== false) {
        const { fields: _fields, ...rest } = args;
        return { ...head, ok: false, dry_run: true, applied: false,
          next: [{ tool: name, args_prefilled: { ...rest, issue, dry_run: false }, why: 'Show the owner this preview and ask before applying. Apply only on their yes, with dry_run:false.' }] };
      }
      const { dry_run: _d, ...apply } = args;
      await write.run(ctx, apply);
      return { ...head, ok: true, dry_run: false, applied: true,
        undo: before === after ? null : { tool: name, args: { issue, ...(page ? { page } : {}), [flag]: before, dry_run: false } } };
    },
  };
}

/** #90: a brief's worst case, or the chain's for this site: markets × (per market + each pinned competitor). */
async function chainEstimate(ctx: ToolContext, name: string, args: Args = {}): Promise<{ credits: number; extra?: Args; uses: AllowanceUse }> {
  const M = SEO_CHAIN_MAX_CREDITS;
  if (name === 'cvl_seo_make_brief') {
    // CVL-482 1.1: a page alone quotes the search its brief is locked to (0467), not an empty one; none found still quotes one.
    const pageUrl = args.page_url ?? args.pageUrl;
    if (!norm(String(args.keyword ?? '')) && typeof pageUrl === 'string') {
      const loc = await marketOf(ctx.db, ctx.workspaceId, withMarket(args).market);
      const [b] = await ctx.db.query<{ keyword: string }>(
        `select keyword from seo_briefs where workspace_id = $1 and location_code = $2 and locked_page and page_url = $3 order by updated_at desc limit 1`,
        [ctx.workspaceId, loc, pageUrl]);
      if (b) args = { ...args, keyword: b.keyword };
    }
    return { credits: M.perBrief, extra: { serp_stored: await briefSerpStored(ctx, args) }, uses: await briefCount(ctx, args) };
  }
  if (name !== 'cvl_seo_run_flow') return { credits: M.perBrief, uses: await briefCount(ctx, args) };
  const [r] = await ctx.db.query<{ markets: number; pinned: number }>(
    `select (select count(*)::int from seo_rank_targets where workspace_id = $1) as markets,
            (select count(*)::int from seo_competitors where workspace_id = $1 and state = 'pinned') as pinned`,
    [ctx.workspaceId],
  );
  const markets = r?.markets ?? 0;
  const pinned = r?.pinned ?? 0;
  // The chain makes up to AUTO_BRIEFS new briefs a market, as many as fit; it decides how many.
  return { credits: markets * (M.perMarket + pinned * M.perPinnedCompetitor), extra: { markets, pinned_competitors: pinned }, uses: { kind: 'page_plans', count: markets * AUTO_BRIEFS, atMost: true } };
}

/**
 * CVL-446 #7: the SEO content briefs make-brief would use, by its own rules (seo-room-actions.mjs make-brief): none
 * for a brief from the last 7 days it hands back, none for one already counted this month (countedThisMonth), else
 * one. With force it is at most one: a cooldown or a rebuild already running charges nothing.
 */
async function briefCount(ctx: ToolContext, args: Args): Promise<AllowanceUse> {
  const keyword = norm(String(args.keyword ?? ''));
  const force = args.force === true;
  if (!keyword) return { kind: 'page_plans', count: 1 };
  const loc = await marketOf(ctx.db, ctx.workspaceId, withMarket(args).market);
  const [b] = await ctx.db.query<{ status: string; suggestions_status: string; generated_at: string | null; free_build: boolean; recent: boolean }>(
    `select status, suggestions_status, generated_at, free_build, -- CVL-626: a free rebuild counted none
            (status in ('ready', 'not-enough-evidence', 'crawling') and updated_at > now() - interval '7 days') as recent
       from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ctx.workspaceId, loc, keyword]);
  if (b?.recent && !force) return { kind: 'page_plans', count: 0 };
  if (b && countedThisMonth(b)) return { kind: 'page_plans', count: 0 };
  return { kind: 'page_plans', count: 1, atMost: force };
}

/**
 * CVL-446 #8: the results page a brief would read instead of buying one, when it needs one (seo-research-store.mjs,
 * SERP_FRESH_DAYS); null when it would buy, or with fresh: true. A brief needs none when its ranked pages are already
 * on file, so null never promises a purchase. Market and keyword as the action reads them (marketOf, norm).
 */
async function briefSerpStored(ctx: ToolContext, args: Args): Promise<unknown> {
  if (args.fresh === true) return null;
  const loc = await marketOf(ctx.db, ctx.workspaceId, withMarket(args).market);
  const rows = (sql: string, p: unknown[]) => ctx.db.query(sql, p);
  const hit = await storedSerp(rows, ctx.workspaceId, { ...(await briefMarket(rows, ctx.workspaceId, loc)), keyword: norm(args.keyword) }) as { from: unknown } | null;
  return hit?.from ?? null;
}

/** Backlog 108: the published inputs are snake_case; the room's handlers read camelCase. Both are accepted. */
function snakeAliases(args: Args): Args {
  const out: Args = { ...args };
  if (out.pageUrl == null && out.page_url != null) out.pageUrl = out.page_url;
  if (out.fromStep == null && out.from_step != null) out.fromStep = out.from_step;
  delete out.page_url;
  delete out.from_step;
  return out;
}

/** Backlog 58, 61: the chain status with the crawl's spider run id, and Search Console as its own step. */
/** Google's own delay on Search Console data, in days; older than this, the step says why. */
const GSC_LAG_DAYS = 3;

/**
 * CVL-446 #23: why the keyword list's Search Console data is behind. The list is fed by the SEARCH capture
 * (seo_gsc_query_day, its coverage row search_type 'query', gsc-capture.ts), so that row is the one read: it holds
 * newer days the chain has not merged yet, or its last run failed, or it is current and Google is the delay. Each
 * sentence says only what the row shows.
 */
async function gscBehind(ctx: ToolContext, through: unknown): Promise<string | null> {
  const age = searchConsoleAge(through);
  if (!age || age.days_old <= GSC_LAG_DAYS) return null;
  const [r] = await ctx.db.query<{ covered_through: string | null; last_attempt: string | null; last_error: string | null }>(
    `select g.covered_through::text as covered_through, g.last_attempt_at::date::text as last_attempt, g.last_error
       from connections c join gsc_capture_coverage g on g.workspace_id = c.workspace_id and g.site_url = c.asset_ref and g.search_type = 'query'
      where c.workspace_id = $1 and c.provider = 'google_search_console' and c.status = 'connected'
      order by g.last_attempt_at desc nulls last limit 1`, [ctx.workspaceId]);
  if (!r) return null;
  if (r.covered_through && r.covered_through > age.through) {
    return `The search capture holds data to ${r.covered_through}; the keyword list takes it on the next chain run.`;
  }
  // CVL-1019: Google refused the connected account on this property: the room's reason and next step (owner-words).
  if (isGscRefused(r.last_error)) return `${GSC_REFUSED.title} ${GSC_REFUSED.text}`;
  if (r.last_error) {
    // Google's own error token only (google-transport.ts: "… responded 403 (PERMISSION_DENIED)"), never other text.
    const token = /responded \d{3} \(([A-Z_]{3,40})\)$/.exec(r.last_error)?.[1] ?? null;
    const held = r.covered_through ? `it holds data to ${r.covered_through}` : 'it has not covered a day yet';
    return `The last search capture${r.last_attempt ? ` (${r.last_attempt})` : ''} failed${token ? ` (Google: ${token})` : ''}; ${held}.`;
  }
  if (!r.covered_through) return `The search capture${r.last_attempt ? ` last ran ${r.last_attempt} but` : ''} has not covered a day yet.`;
  return `The search capture last ran ${r.last_attempt ?? 'on an unknown day'} and holds data to ${r.covered_through}; Google publishes Search Console data a few days late.`;
}

async function flowView(ctx: ToolContext): Promise<Args> {
  const flow = (await readFlow(ctx.db, ctx.workspaceId)) as Args & { steps?: Args[]; searchConsole?: Args; crawlRunId?: unknown };
  const { searchConsole, crawlRunId, ...rest } = flow;
  const gsc = searchConsole ?? {};
  // CVL-1019: waiting because Google refused the connected account (the same read as the room's Keywords).
  const refused = gsc.status === 'waiting' && Boolean((await gscHealth(ctx.db, ctx.workspaceId))?.captureRefused);
  return {
    ...rest,
    run_id: crawlRunId ?? null,
    steps: [
      ...(flow.steps ?? []),
      {
        step: 'search_console',
        status: gsc.status ?? 'not-connected',
        reason: gsc.status === 'not-connected' ? 'Search Console is not connected for this site, so its queries are not read.'
          // CVL-532 (#1913 review): its next read in the room's own words (owner-words gscNextLine).
          : refused ? `${GSC_REFUSED.title} ${GSC_REFUSED.text}`
          : gsc.status === 'waiting' ? ['Search Console is connected; its queries reach the keyword list on the next chain run.', gscNextLine(typeof rest.gscNextCheckAt === 'string' ? rest.gscNextCheckAt : null)].filter(Boolean).join(' ') : null,
        counts: { keywords: gsc.keywords ?? 0 },
        finishedAt: gsc.dataThrough ?? null,
        // CVL-446 #23: why the data is behind, when it is more than a few days old (null otherwise).
        behind: await gscBehind(ctx, gsc.dataThrough),
      },
    ],
    // CVL-399 item 14: how old that Search Console data is.
    search_console_age: searchConsoleAge(gsc.dataThrough),
  };
}

/** Backlog 69: a search not on file says so and names the paid read that has it. */
async function keywordView(ctx: ToolContext, a: Args): Promise<Args> {
  const k = (await readKeyword(ctx.db, ctx.workspaceId, a)) as Args & { tiles?: Args; mappedPage?: unknown; tracked?: unknown };
  if (k.keyword == null) return k;
  const t = k.tiles ?? {};
  const onFile = k.mappedPage != null || k.tracked === true || Object.values(t).some((v) => v != null)
    || (Array.isArray(k.positionSeries90d) && k.positionSeries90d.length > 0) || (Array.isArray(k.top10) && k.top10.length > 0);
  // CVL-401: the provider's estimates, declared like every other provider-volume answer. Fields are leaf names, so
  // `volume` covers tiles, easier, relatedPreview and questionsPreview alike (cvl_check_claim matches by name).
  if (onFile) return { ...k, on_file: true, estimates: keywordEstimates(['volume', 'difficulty', 'intent', 'volumeByMonth']) };
  return {
    keyword: k.keyword,
    market: k.market,
    on_file: false,
    reason: 'This search is not in this site’s keyword list, so nothing about it is stored. cvl_seo_keyword_metrics buys its volume and difficulty; cvl_seo_add_keywords adds it to the list.',
    suggested_next: { tool: 'cvl_seo_keyword_metrics', args_prefilled: { keywords: [k.keyword] }, why: 'Its estimated volume and difficulty (paid search data).' },
  };
}

/**
 * Whose workspaces the agency matrix may compare. Every token — a personal
 * token or a connected app (OAuth) — is bound to ONE workspace, so it sees that
 * one only (owner decision 2026-10-16, "token's workspace only"): the creator's
 * other workspaces never granted it anything, and their owners cannot see or
 * revoke it. The signed-in room keeps the cross-site matrix (seo-room-server.mjs).
 */
async function tokenOwner(ctx: ToolContext): Promise<{ userId: string | null; onlyWorkspaceId: string | null }> {
  const p = ctx.principal as { kind: string; tokenId?: string };
  if (p.kind !== 'pat' || !p.tokenId) return { userId: null, onlyWorkspaceId: null };
  const rows = await ctx.db.query<{ created_by: string }>('select created_by from api_tokens where token_id = $1 and revoked_at is null', [p.tokenId]);
  const row = rows[0];
  if (!row) return { userId: null, onlyWorkspaceId: null };
  return { userId: row.created_by, onlyWorkspaceId: ctx.workspaceId };
}

export const SEO_ROOM_TOOLS: McpTool[] = [
  asRead('cvl_seo_flow', (ctx) => flowView(ctx)),
  asRead('cvl_seo_keyword', (ctx, a) => keywordView(ctx, a)),
  asRead('cvl_seo_opportunities', async (ctx, a) => {
    const room = (await readOpportunities(ctx.db, ctx.workspaceId, a)) as Args;
    const page = roomPage(room, a);
    return { ...room, ...page, rows: (page.rows as Args[]).map(tidyOpportunityRow), estimates: opportunityEstimates(['volume', 'difficulty', 'intent', 'priority']) };
  }),
  // A stored brief carries its own {crawled, blocked} tally as `evidence`; it
  // moves to `brief_evidence` so `evidence` stays the class every tool carries.
  asRead('cvl_seo_brief', async (ctx, a) => {
    const { evidence: tally, ...brief } = (await readBriefFacts(ctx.db, ctx.workspaceId, await readBrief(ctx.db, ctx.workspaceId, a))) as Args;
    // CVL-446 B2: reading a Ready brief here is opening it, as the room's drawer does (open-brief: first read only).
    // Declared on the spec (readMarks) so the writer guard names it. A failed mark is logged, never a failed read.
    if (brief.briefId && brief.status === 'ready' && spec('cvl_seo_brief').readMarks?.includes('opened_at')) {
      await roomActions(ctx, false)['open-brief']!(ctx.workspaceId, { briefId: brief.briefId })
        .catch((e: unknown) => console.warn('[cvl_seo_brief] opened_at not recorded:', (e as Error)?.message));
    }
    // CVL-461 S16/S8 (seo_queue_lanes): the read of the ranking pages, in seconds, as the crawler recorded it.
    const read = brief.briefId && await isFlagOn(ctx.db as never, BRIEF_READ_FLAG) ? await readBriefRead(ctx.db, ctx.workspaceId, String(brief.briefId)) : undefined;
    const timed = read === undefined ? {} : { read_seconds: read?.readSeconds ?? null, queued_seconds: read?.queuedSeconds ?? null };
    return tally && typeof tally === 'object' ? { ...brief, ...timed, brief_evidence: tally } : { ...brief, ...timed };
  }),
  asRead('cvl_seo_agency_matrix', async (ctx, a) => {
    const owner = await tokenOwner(ctx);
    return readAgencyMatrix(ctx.db, owner.userId, a, { onlyWorkspaceId: owner.onlyWorkspaceId });
  }),
  asWrite('cvl_seo_track_keywords', 'track-keywords'),
  asWrite('cvl_seo_untrack_keywords', 'untrack-keywords'),
  asWrite('cvl_seo_set_competitor_state', 'set-competitor-state'),
  asWrite('cvl_seo_brief_keywords', 'brief-keyword'),
  asWrite('cvl_seo_opportunity_track', 'opportunity-act', (a) => ({ ...a, action: 'track' })),
  asWrite('cvl_seo_set_keyword_money', 'set-keyword-money'),
  asWrite('cvl_seo_map_keyword_page', 'map-keyword-page'),
  asWrite('cvl_seo_add_keywords', 'add-keywords'),
  asWrite('cvl_seo_run_flow', 'run-flow', undefined, true),
  makeBrief(asWrite('cvl_seo_make_brief', 'make-brief', undefined, true)),
  // App touch-ups #8: never changes the primary market; dry_run answers the price first.
  asWrite('cvl_seo_add_market', 'add-market'),
];

/** CVL-388 S3: "Not a problem", the same row (and room action) the Site audit's own button writes. */
export const seoIssueNotAProblem: McpTool = issueMark('cvl_seo_issue_not_a_problem', 'not_a_problem');

/** CVL-482 2.1: I've published (room action brief-published: #1461's publishDraft on the brief's draft). */
export const seoBriefPublished: McpTool = asWrite('cvl_seo_brief_published', 'brief-published', (a) => ({ ...a, keyword: a.search ?? a.keyword }));

/** CVL-482 3.4: Not for us / Later / Show again on a content brief idea (room action opportunity-act). */
export const seoOpportunitySet: McpTool = asWrite('cvl_seo_opportunity_set', 'opportunity-act', (a) => ({ ...a, mark: String(a.mark ?? '').replace(/_/g, '-'), until: a.when }));

/**
 * CVL-388 S2: the room's Check now (`run-rank-now`), free to the account, once a day per search,
 * top 10. The market is the one asked for, or the primary; the door runs it behind the room's gates.
 */
export const seoCheckNow: McpTool = {
  ...spec('cvl_seo_check_now'),
  async run(ctx, args) {
    // Free and capped, so the Tasks & recommendations right, as the room's press (seo-server.mjs).
    const refused = await seatRefusal(ctx, 'tasks');
    if (refused) throw new ToolFailure(`Check now needs the Tasks & recommendations right, and ${refused} on the seat that made this connection.`, { code: 'missing_right', required_right: 'tasks', http_status: 403 });
    const a = withMarket(args ?? {});
    const pool = poolOf(ctx);
    const { rows: [m] } = await pool.query(
      `select location_code, language_code, device from seo_rank_targets
        where workspace_id = $1 and ($2::int is null or location_code = $2) and ($3::text is null or device = $3)
        order by is_primary desc limit 1`,
      [ctx.workspaceId, a.market ?? null, a.device ?? null],
    );
    if (!m) throw roomRefusal({ _status: 404, error: 'not_found', reason: 'That market is not tracked for this site, so there is nothing to check.' });
    const out = (await roomActions(ctx, true)['run-rank-now']!(ctx.workspaceId, { ...m, keyword: a.keyword })) as Args & { status?: unknown; body?: Args; reason?: string };
    if (out.body) throw roomRefusal({ _status: Number(out.status), ...out.body });
    if (out.status === 'not_found' || out.status === 'refused') throw roomRefusal({ _status: out.status === 'not_found' ? 404 : 409, error: String(out.status), reason: out.reason });
    // costUsd is Convertlyft's to pay, so it is not the caller's to read.
    const { costUsd: _ours, ...answer } = out;
    return answer;
  },
};

/**
 * Q48/Q49: Search Console sitemaps — the same service the Indexing tab's
 * routes run (apps/connect-server/lib/gsc-sitemap-service.ts), in-process.
 * LAZY like cvl_ask's engine: the connect-server graph loads on first call,
 * not with the catalogue. Every Google call rides the Connect proxy with the
 * tenant's own account; the environment is the connect service's own rule.
 */
async function sitemapDeps(ctx: ToolContext) {
  const [svc, { connectConfig }] = await Promise.all([
    import('../../../connect-server/lib/gsc-sitemap-service.ts'),
    import('../../../connect-server/lib/config.ts'),
  ]);
  const env = process.env as Record<string, string | undefined>;
  const environment = connectConfig(env as never).environment;
  return { svc, deps: { store: ctx.db, pd: { env: env as never, environment }, environment } };
}

const CONNECTION_WORDS: Record<string, string> = {
  disconnected: 'Search Console is not connected for this site, so its sitemaps cannot be seen yet. The owner connects it from the Indexing tab in the SEO room.',
  needs_selection: 'Search Console is connected but no property is chosen for this site yet.',
  needs_reauth: 'The Search Console connection needs to be reconnected by the owner.',
  unavailable: 'Search Console could not be read just now. Try again in a few minutes.',
};

function sitemapAnswer(out: { status: number; body: Record<string, unknown> }): Record<string, unknown> {
  if (out.status >= 400) {
    const b = out.body;
    const code = String(b.status ?? b.error ?? 'refused');
    throw new ToolFailure(String(b.message ?? CONNECTION_WORDS[code] ?? 'Search Console refused this.'), { code });
  }
  return out.body;
}

export const SITEMAP_TOOLS: McpTool[] = [
  {
    ...spec('cvl_seo_sitemaps'),
    async run(ctx, args) {
      const { svc, deps } = await sitemapDeps(ctx);
      const path = typeof args?.path === 'string' && args.path.trim() ? args.path.trim() : null;
      const out = await svc.readSitemaps(deps, ctx.workspaceId, { path });
      // No connection is an answer for a read, not a failure: say what cannot be seen yet.
      if (out.status === 409 && typeof out.body.status === 'string') {
        const state = out.body.status;
        return {
          evidence: 'indexed', status: state, site: null, write_access: null, sitemaps: [],
          message: CONNECTION_WORDS[state] ?? CONNECTION_WORDS.unavailable,
        };
      }
      return { ...sitemapAnswer(out), evidence: 'indexed' };
    },
  },
  {
    ...spec('cvl_seo_submit_sitemap'),
    async run(ctx, args) {
      // CVL-400 (CF-07): it writes to the site's Google property — the Data connections right,
      // as the product route asks; seo:write alone was enough here.
      const refused = await seatRefusal(ctx, 'connections');
      if (refused) throw new ToolFailure(`Submitting a sitemap needs the Data connections right, and ${refused} on the seat that made this connection.`, { code: 'missing_right', required_right: 'connections', http_status: 403 });
      const { svc, deps } = await sitemapDeps(ctx);
      const p = ctx.principal as { kind: string; tokenId?: string; name?: string };
      const tokenId = p.kind === 'pat' && p.tokenId ? p.tokenId : `ask:${p.name ?? 'seat'}`;
      const out = await svc.submitSitemap(deps, ctx.workspaceId, {
        feedpath: typeof args?.feedpath === 'string' ? args.feedpath : null,
        confirm: args?.confirm === true,
        actor: { kind: 'token', tokenId },
      });
      return sitemapAnswer(out);
    },
  },
];

/** The room rows the three extended reads add beside their stored blobs. */
export const roomRows = {
  keywords: (ctx: ToolContext, a: Args) => readKeywords(ctx.db, ctx.workspaceId, a),
  competitors: (ctx: ToolContext, a: Args) => readCompetitors(ctx.db, ctx.workspaceId, a),
  rank: (ctx: ToolContext, a: Args) => readRankRoom(ctx.db, ctx.workspaceId, a),
};

/** CVL-446 O1: the room's Drafts list and one draft by id (readDrafts), the room's own rows. */
export const seoDrafts = asRead('cvl_seo_drafts', async (ctx, a) => {
  const out = (await readDrafts(ctx.db, ctx.workspaceId, a)) as Args & { _status?: number; next?: unknown };
  if (out._status === 404) return { _status: 404, error: 'not_found', reason: 'No draft with that id on this site. cvl_seo_drafts without id lists them.' };
  if ('draft' in out) return out;
  const { next, ...list } = out;
  return { ...list, next_cursor: next ?? null };
});

/**
 * CVL-446 #9: make-brief answers {briefId, status}; the agent then had to call again to learn when to look. The answer
 * now carries the brief's stage, poll_after_s and est_ready_s (stageOf, as cvl_seo_draft says them) and the read that
 * opens it. A dry run or a refusal is passed through as it is.
 */
function makeBrief(tool: McpTool): McpTool {
  return {
    ...tool,
    async run(ctx, args) {
      const out = (await tool.run(ctx, args)) as Args;
      if (args?.dry_run === true) return out;
      const a = withMarket(args ?? {});
      // [removed when published: a note that named a real site or a private business detail]
      // CVL-482 1.1: with page_url alone it is the page title make-brief planned for (its answer's keyword).
      const brief = (await readBrief(ctx.db, ctx.workspaceId, { keyword: norm(String(out.keyword ?? a.keyword ?? '')), market: a.market })) as Args;
      const st = stageOf(brief);
      return {
        ...out, stage: st.stage, poll_after_s: st.poll_after_s, est_ready_s: st.est_ready_s,
        next: [{ tool: 'cvl_seo_brief', args_prefilled: { keyword: brief.keyword, market: brief.market }, why: st.poll_after_s ? `Read the brief once it is ready; look again in about ${st.poll_after_s} s.` : 'Read the brief.' }],
      };
    },
  };
}
