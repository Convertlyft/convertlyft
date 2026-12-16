/**
 * ASK'S READS — the MCP catalogue, run in-process, behind the owner gate.
 *
 * Ask writes no analysts. Every number it can show already has a reader in
 * `apps/mcp-server/lib/tools/*`, and those readers already carry the honesty
 * contract in their payloads (`evidence`, the limits said in the same breath,
 * the refusals a model can act on). Building a second set here would be two
 * sets of numbers that drift, and the drift would be invisible.
 *
 * WHAT THE IN-PROCESS CALL WOULD OTHERWISE DROP. The MCP transport wraps every
 * [removed when published: a note that named a real site or a private business detail]
 * per result. Ask has no credential to audit and no receipt chain, but the
 * SIZE gate is not optional: one busy workspace's sessions summary would
 * otherwise go into a narration prompt unbounded, at real cost. So the ceiling
 * is REUSED here rather than reimplemented, and an over-budget result is a
 * refusal for the same reason it is one there — a truncated answer reads
 * exactly like a complete one.
 *
 * THE PRINCIPAL IS HONEST. `{ kind: 'ask', name: 'Ask' }`, not a fabricated
 * personal access token. `apps/mcp-server/lib/principal.ts` refuses to let a
 * caller mint audit rows on a token id it invented, and an Ask context with a
 * made-up `tokenId` would be that fabrication. `cvl_whoami` refuses this
 * principal rather than reporting fields nobody issued.
 */
import type { PgDriver } from './connections-store.ts';
import { scrubCredits } from '../../../packages/db/src/pricing-v2-scrub.ts';
import type { Citation, CitationPayload, CitationUnit } from './ask-gate.ts';
// TYPE-ONLY, and deliberately: `ask-coverage.ts` imports `asDbDriver` from
// here, so a value import in this direction would be a runtime cycle. The type
// is erased, and the two modules keep the dependency one-way.
import type { CoverageLimits } from './ask-coverage.ts';
import type { AskStep } from './ask-store.ts';
import { TOOLS } from '../../mcp-server/lib/catalogue.ts';
import { MAX_WRITES_PER_TURN } from './ask-actions.ts';
import { GITHUB_CONNECTOR } from '../../../packages/db/src/features.ts';
import { getReportTimezone } from '../../../packages/db/src/workspace-timezone.ts';
import { ToolFailure, type McpTool } from '../../mcp-server/lib/registry.ts';
import { withinBudget } from '../../mcp-server/lib/response-budget.ts';
import { refusal, type Membership, type Requirement } from '../../../packages/db/src/members.ts';
import { executesImmediately } from '../../../packages/tools/src/classes.ts';
import { ALWAYS_PRESS } from './ask-untrusted.ts';
import { PRESS_TOOLS } from '../../../packages/db/src/ask-press.ts';

/**
 * THE ALLOWLIST. Reads, plus exactly one narrow write, and the absences are
 * decisions:
 *
 *   `cvl_whoami`          describes a personal access token. Ask is not one.
 *   `cvl_workspaces_list` answers the question Ask's own URL already answered.
 *
 * `cvl_remember` joined 2026-08-25, owner's instruction — the agent keeps a
 * memory — and it is the ONE write this seat holds: decisions, preferences and
 * open questions only. A finding needs a `receipt_id` only the audited
 * transports mint, and the guard in `runAskTools` refuses that kind before the
 * tool is reached.
 */
const ALL_ASK_TOOL_NAMES = [
  'cvl_kpi',
  'cvl_sessions_summary',
  'cvl_funnels_list',
  'cvl_issues_list',
  'cvl_issue_detail',
  // CVL-649 S5.3: the To do tab, the board's successor (cvl_board_list was removed 16 Dec, CVL-1062).
  'cvl_todos_list',
  'cvl_proposals_list',
  'cvl_replays_list',
  'cvl_connections_list',
  'cvl_install_verify',
  // THE FRICTION READS (2026-08-31). Ask had a reader for none of these while
  // the tracker recorded all of them, which is why "what are people clicking
  // that does nothing?" was answered with JavaScript errors. See
  // docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md §5.1.
  // THE VERBS (2026-08-31). `ask-actions.ts` holds them; they ride this same
  // allowlist so a name off the menu is refused before any tool is reached.
  'cvl_explore',
  'cvl_experiment_results',
  'cvl_page_elements',
  'cvl_create_funnel',
  'cvl_draft_swap',
  'cvl_disable_swap',
  'cvl_add_board_item',
  'cvl_set_board_status',
  'cvl_rename_funnel',
  'cvl_queue_push',
  'cvl_run_seo_pull',
  'cvl_set_rank_tracking',
  'cvl_page_attention',
  'cvl_paths', // CVL-774: the Journeys page's read, for the pages people leave on most
  'cvl_dead_clicks',
  'cvl_rage_clicks',
  'cvl_form_friction',
  'cvl_recall',
  // THE SEO READS (2026-08-25): free reads of stored pulls, served by the same
  // SQL the dashboard reads. None of these can reach the provider or spend.
  'cvl_seo_rank',
  'cvl_seo_keywords',
  'cvl_seo_competitors',
  'cvl_seo_backlinks',
  'cvl_seo_audit',
  'cvl_seo_ai',
  // THE ONE WRITE THIS SEAT HOLDS, and the narrowest one: the agent may keep
  // a decision, preference or open question the owner states in conversation.
  // It may NOT record a finding — a finding must cite a receipt, and only the
  // audited MCP/REST transports mint receipts. That refusal is enforced in
  // runAskTools below, before the tool is ever reached.
  'cvl_remember',
  // THE ONE READING THAT LIVES IN THIS SERVICE (The Chat, D6): whether the
  // connected GitHub App can take a push. It needs the App's private key and
  // the connection row's custody, which the MCP catalogue does not hold, so
  // it is built in `lib/ask-github.ts` (slice B1) and registered through
  // `lib/ask-local.ts`, merged into the catalogue by `runAskTools(…, {local})`.
  'cvl_github_access',
  // WHAT THE WATCHER SAW (§8, 2026-08-31). In the floor below, because Ask
  // opening blind to what broke overnight is the complaint in §1.
  'cvl_watch',
  // WHAT THE LIVE PAGE IS SHOWING (D2, R6). Not in the floor: it is read when
  // the person is standing ON that page, which the page map decides.
  'cvl_live_feed',
  // The reading a live transcript proved missing (2026-09-01).
  'cvl_page_conversions',
  'cvl_page_speed',
  // THE SITE ITSELF (2026-09-01). "I cannot read your live pages from here"
  // was the answer to "understand what we are selling"; these are the eyes.
  // The crawl verb runs in-process against the spider, so it works from the
  // MCP door and the API too — unlike cvl_run_seo_pull, which needs a browser.
  'cvl_run_crawl',
  'cvl_site_pages',
  'cvl_page_content',
] as const;

export type AskToolName = (typeof ALL_ASK_TOOL_NAMES)[number];

/** The two tools that exist only for the GitHub connector — off the menu while it is (features.ts). */
export const GITHUB_ONLY_ASK_TOOLS: ReadonlySet<string> = new Set(['cvl_github_access', 'cvl_queue_push']);

/** The allowlist as served: without the GitHub connector's tools while `GITHUB_CONNECTOR` is off. */
export const ASK_TOOL_NAMES: readonly AskToolName[] = GITHUB_CONNECTOR
  ? ALL_ASK_TOOL_NAMES
  : ALL_ASK_TOOL_NAMES.filter((name) => !GITHUB_ONLY_ASK_TOOLS.has(name));

/**
 * THE WORD FOR EACH READING, beside the allowlist it describes.
 *
 * Read by `statusLineFor` in ask-copy.ts (which re-exports it, so owner-facing
 * copy keeps one import surface) and by the step frames below, so the line
 * that paints while a reading runs and the step that records it afterwards
 * cannot name the same tool two ways. It lives HERE rather than in ask-copy
 * because ask-copy already imports this file for the names — the other
 * direction would be a runtime cycle, and the spine reads the names at module
 * top level. `ask-copy.test.ts` scans these strings under the same copy law.
 */
export const TOOL_WORDS: Record<string, string> = {
  cvl_kpi: 'your headline numbers',
  cvl_sessions_summary: 'your visits',
  cvl_funnels_list: 'your funnels',
  cvl_issues_list: 'the errors people hit',
  cvl_issue_detail: 'one error group',
  cvl_todos_list: 'your to-dos',
  cvl_proposals_list: 'the changes waiting',
  cvl_replays_list: 'the recordings held',
  cvl_connections_list: 'your connected accounts',
  cvl_install_verify: 'whether the tag is sending',
  cvl_watch: 'the alarms your site tripped',
  cvl_live_feed: 'what the Live page is showing',
  cvl_page_conversions: 'which pages your sales and enquiries started on',
  cvl_page_speed: 'the speed of your pages',
  cvl_run_crawl: 'crawling your site',
  cvl_site_pages: 'the pages on your site',
  cvl_page_content: 'what one page says',
  // NO GLUE IN THESE PHRASES. `ask-prefetch.ts` derives its allowlist from
  // these very strings, so an ordinary word here becomes a word that makes any
  // sentence look like a question about the site. The first draft read "clicks
  // that got no answer" and put `that` into the vocabulary, which made "thanks,
  // that helps" prefetch a reading. Every word below names something.
  cvl_explore: 'exploring the daily rollups',
  cvl_experiment_results: 'reading the experiment',
  cvl_page_elements: 'what is on that page',
  cvl_create_funnel: 'creating the funnel',
  cvl_draft_swap: 'drafting the swap',
  cvl_disable_swap: 'turning the swap off',
  cvl_add_board_item: 'adding it to the board',
  cvl_set_board_status: 'moving it on the board',
  cvl_rename_funnel: 'renaming the funnel',
  cvl_queue_push: 'queueing the pull request',
  cvl_run_seo_pull: 'running the pull',
  cvl_set_rank_tracking: 'changing what is tracked',
  cvl_page_attention: 'scroll depth on your pages',
  cvl_paths: 'your page journeys',
  cvl_dead_clicks: 'clicks and swipes with no response',
  cvl_rage_clicks: 'repeated frustrated clicking',
  cvl_form_friction: 'forms people abandon',
  cvl_recall: 'what this site already concluded',
  cvl_remember: 'keeping a note',
  cvl_seo_rank: 'your search rankings',
  cvl_seo_keywords: 'your keyword research',
  cvl_seo_competitors: 'your search competitors',
  cvl_seo_backlinks: 'who links to you',
  cvl_seo_audit: 'your site crawl',
  cvl_seo_ai: 'AI-assistant mentions',
  cvl_github_access: 'whether GitHub can take a push',
};

/** What a question falls back to when the routing call cannot be parsed. The
 *  three that describe a site in one breath: how it is doing, what is broken,
 *  and whether the tag is even sending. */
export const ASK_DEFAULT_TOOLS: AskToolName[] = ['cvl_kpi', 'cvl_issues_list', 'cvl_install_verify', 'cvl_watch'];

/** Resolved against the real catalogue, so a typo here is a missing tool a
 *  test catches rather than a capability that silently never runs. `local`
 *  tools (ask-local.ts) come FIRST, still behind the allowlist, so a name
 *  this service answers itself is found before the catalogue is searched. */
export function askToolCatalogue(local: readonly McpTool[] = []): McpTool[] {
  const allowed = ASK_TOOL_NAMES as readonly string[];
  // A local tool STANDS IN for a catalogue one of the same name (the crawl on a press, ask-local.ts).
  const shadowed = new Set(local.map((tool) => tool.name));
  return [
    ...local.filter((tool) => allowed.includes(tool.name)),
    ...TOOLS.filter((tool) => allowed.includes(tool.name) && !shadowed.has(tool.name)),
  ];
}

/**
 * THE db-LAYER'S DRIVER, BUILT FROM THIS SERVICE'S.
 *
 * `packages/db`'s `PgDriver` demands `close()`; this service's own narrower
 * interface (connections-store.ts) does not carry it, because this service does
 * not own the pool's lifetime — `server.ts` does, and a route that could close
 * the pool is a route that will. Rather than cast the difference away, the
 * missing method is supplied and made LOUD: nothing on this path calls it, and
 * if something ever does the error says why rather than dropping the
 * connection out from under every other route.
 */
export interface DbDriver {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
  transaction<T>(fn: (tx: DbDriver) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function asDbDriver(db: PgDriver): DbDriver {
  return {
    query: (sql, params) => db.query(sql, params),
    exec: (sql, params) => db.exec(sql, params),
    transaction: (fn) => db.transaction((tx) => fn(asDbDriver(tx))),
    close: async () => {
      throw new Error(
        'ask: this service does not own the database pool and must not close it — server.ts does.',
      );
    },
  };
}

export interface AskToolRequest {
  name: string;
  args: Record<string, unknown>;
}

export interface AskToolOutcome {
  name: string;
  ok: boolean;
  payload?: unknown;
  refusal?: string;
}

/** How many tool calls one turn may make. A question is not an audit. */
export const MAX_TOOLS_PER_TURN = 4;

export type { AskStep };

/**
 * WHO IS ASKING, as far as a write is concerned.
 *
 * The door checks `ai_spend`, because a turn spends. The verbs a turn can then
 * run write funnels, swaps and board items, whose own routes ask for more. So
 * the turn carries the asker's seat here and each write meets the same rule
 * (`packages/db` `refusal`) its route does — the Owner holds every right.
 *
 *   membership  the browser's own seat; a token's creator's seat; or, for a
 *               Telegram chat, the seat of the person who linked it.
 *   scopes      a TOKEN turn only: what that token may exercise. A write whose
 *               spec names scopes runs only when the token holds them all, as
 *               on the MCP door. Absent means a person is in the product and
 *               can press.
 */
export interface AskAuthority {
  membership: Membership | null;
  scopes?: readonly string[];
}

/**
 * THE RIGHT EACH WRITE'S OWN ROUTE REQUIRES, mirrored rather than chosen:
 *   POST /connect/funnels (create, rename)          experiments
 *   POST /connect/swaps (save, disable)             experiments
 *   POST /connect/board, /connect/board/status      tasks
 *   POST /connect/github/push — what a queued push runs   repo_write
 *   POST /seo/action, a paid action (pulls, run-audit)    ai_spend
 *   POST /seo/action, a free setting (rank tracking)      experiments
 *   /connect/ask/memory (cvl_remember)              ai_spend
 * A write missing from this map is refused to everyone but the Owner.
 */
export const WRITE_RIGHTS: Readonly<Record<string, Requirement>> = {
  cvl_create_funnel: 'experiments',
  cvl_rename_funnel: 'experiments',
  cvl_draft_swap: 'experiments',
  cvl_disable_swap: 'experiments',
  cvl_add_board_item: 'tasks',
  cvl_set_board_status: 'tasks',
  cvl_queue_push: 'repo_write',
  cvl_run_seo_pull: 'ai_spend',
  cvl_set_rank_tracking: 'experiments',
  cvl_run_crawl: 'ai_spend',
  cvl_remember: 'ai_spend',
};

/** CVL-770: where a person makes a change Ask would not or could not make (the app's own words): a refusal's last sentence. */
const CHANGE_PLACE: Record<string, string> = { cvl_create_funnel: 'Funnels, then Make your own', cvl_add_board_item: 'What to do', cvl_set_board_status: 'What to do', cvl_run_crawl: 'SEO, then Run crawl now' };
export const changeYourself = (tool: string): string => `Say so plainly, and that the person can make the change themselves: ${CHANGE_PLACE[tool] ?? 'in the app, where that setting lives'}.`;

/** Why this write may not run on this turn, in the owner's words, or null. */
function writeRefusal(tool: McpTool, opts: Pick<RunAskToolsOptions, 'authority' | 'untrustedHistory'> & { pressCards?: boolean }): string | null {
  const authority = opts.authority;
  const seat = refusal(authority?.membership ?? null, WRITE_RIGHTS[tool.name] ?? 'owner');
  if (seat) {
    return `Nothing was changed — your seat in this workspace cannot do this (${seat}). The workspace owner can change that.`;
  }
  const missing = authority?.scopes ? tool.scopes.filter((s) => !authority.scopes!.includes(s)) : [];
  if (missing.length > 0) return `Nothing was changed: this credential is missing the ${missing.join(' and the ')} scope.`;
  // SEC-02 — the thread read a stranger's text earlier, and its answer is in
  // the history the router just picked from. A write that waits for the press
  // still goes (the person reads it before it happens); any other does not. So does a press-allow-listed tool on a turn that makes cards (CVL-770 S3b, M7).
  const pressed = (ALWAYS_PRESS.has(tool.name) && !authority?.scopes) || (opts.pressCards === true && PRESS_TOOLS.has(tool.name));
  if (opts.untrustedHistory && !pressed) {
    // CVL-770: the pane always has a page open, so "ask again with no page open" could not be taken; say where to do it.
    return (
      'Nothing was changed. Ask has read text other people wrote — a page, a visitor’s message or a name ' +
      'stored on this site — so it will not change anything in this conversation. ' +
      changeYourself(tool.name)
    );
  }
  return null;
}

export interface RunAskToolsOptions {
  ceiling?: number;
  /**
   * HOW MANY READINGS THIS CALL MAY RUN, when it is not the router choosing.
   *
   * `MAX_TOOLS_PER_TURN` bounds what a MODEL may pick — "a question is not an
   * audit". The deterministic floor is not a pick: it is a fixed set settled
   * before the router speaks, every entry local SQL. Left under the router's
   * cap, a floor that grew by one would have silently dropped its LAST entry —
   * `cvl_recall`, the mind — on every prefetched turn, and nothing would have
   * said so. So the floor passes its own length and the model's cap is
   * untouched.
   */
  maxTools?: number;
  /** THE STEPS ARE REAL (D4): `running` before each reading, `done` or
   *  `failed` after it, with the milliseconds it took. Every refusal below —
   *  a name off the menu, a finding, a tool that threw, a result over budget
   *  — is `failed`, because that is what the person saw happen. */
  onStep?: (step: AskStep) => void;
  /** Readings built in this service (ask-local.ts), merged ahead of the
   *  catalogue. */
  local?: readonly McpTool[];
  /** Who is asking. Absent, no write runs — a caller that forgot is refused. */
  authority?: AskAuthority;
  /** SEC-02: an earlier turn in this thread read a stranger's text. */
  untrustedHistory?: boolean;
}

/**
 * THE PER-CALL GUARD, ONE FUNCTION FOR BOTH DOORS (CVL-646 review #1): runAskTools below, and the worker's loop
 * (ask-loop.ts), which reads through the ToolDoor instead of in process. Before any tool runs: a name off the menu is
 * refused; a write meets its route's right, the credential's scopes and the SEC-02/SEC-04 press rule (writeRefusal);
 * writes are capped by CLASS at MAX_WRITES_PER_TURN (`writes` = writes that succeeded so far); and a finding names
 * its evidence. Returns the refusal in the owner's words, or null when the call may go.
 */
export function askCallRefusal(
  tool: McpTool | undefined,
  request: AskToolRequest,
  opts: Pick<RunAskToolsOptions, 'authority' | 'untrustedHistory'> & { pressCards?: boolean },
  writes: number,
): string | null {
  if (!tool) return `${request.name} is not one of the tools Ask can run. Ask reads: ${ASK_TOOL_NAMES.join(', ')}.`;
  const denied = executesImmediately(tool.class) ? null : writeRefusal(tool, opts);
  if (denied) return denied;
  if (tool.class === 'write' && writes >= MAX_WRITES_PER_TURN) {
    return (
      `This turn has already changed ${MAX_WRITES_PER_TURN} things, which is as many as one answer may. ` +
      'Nothing further was changed. Ask again for the next one, so each change is something you asked for.'
    );
  }
  // A FINDING FROM THIS SEAT NAMES THE TURN AND CITATION THAT PROVED IT
  // (0152), or it is refused before the tool runs. Ask mints no receipts;
  // what it has is the citation gate, and a finding that points at a turn's
  // resolved citation is the same discipline over that chain. The ledger
  // resolves the reference for the same workspace — this only refuses the
  // finding that names nothing at all.
  if (
    tool.name === 'cvl_remember' &&
    request.args?.kind === 'finding' &&
    !(typeof request.args?.turn_id === 'string' && typeof request.args?.citation_key === 'string')
  ) {
    return (
      'Ask cannot keep what it found (kind "finding") without the evidence — that needs the audited record or the ' +
      'turn and citation that proved it. Decisions, preferences and open questions can be kept from here.'
    );
  }
  return null;
}

export async function runAskTools(
  db: PgDriver,
  workspaceId: string,
  requests: readonly AskToolRequest[],
  opts: RunAskToolsOptions = {},
): Promise<AskToolOutcome[]> {
  const catalogue = askToolCatalogue(opts.local);
  const out: AskToolOutcome[] = [];
  // THE LOOP BRAKE (§4.6). Reads are bounded by MAX_TOOLS_PER_TURN and cost a
  // query; WRITES change a customer's workspace, so they are bounded far
  // tighter and separately. Three is a turn doing a job. Counted as they
  // SUCCEED rather than as they are asked for, so a refused write does not
  // spend the allowance — a model retrying a rejected argument would otherwise
  // exhaust the turn without changing anything.
  let writes = 0;
  let reportZone: string | undefined; // K2: the site's report zone, read once per turn, on the first tool that runs
  for (const request of requests.slice(0, opts.maxTools ?? MAX_TOOLS_PER_TURN)) {
    const label = TOOL_WORDS[request.name] ?? request.name;
    const started = Date.now();
    const report = (state: AskStep['state']): void => {
      if (!opts.onStep) return;
      opts.onStep(
        state === 'running'
          ? { id: request.name, label, state }
          : { id: request.name, label, state, ms: Date.now() - started },
      );
    };
    report('running');
    const tool = catalogue.find((t) => t.name === request.name);
    const refused = askCallRefusal(tool, request, opts, writes);
    if (refused !== null || !tool) {
      out.push({ name: request.name, ok: false, refusal: refused ?? '' });
      report('failed');
      continue;
    }
    try {
      const payload = await tool.run(
        {
          workspaceId,
          // A token turn's own scopes; a person in the product holds none.
          scopes: (opts.authority?.scopes ?? []) as never,
          principal: { kind: 'ask', name: 'Ask' },
          // Names the seat, never a credential value — the same rule every
          // audit identity in this repo follows.
          credential: 'ask:owner',
          db: asDbDriver(db),
          scopedWorkspaceId: workspaceId,
          reportZone: (reportZone ??= await getReportTimezone(asDbDriver(db), workspaceId)),
        },
        request.args ?? {},
      );
      const budgeted = withinBudget(tool, scrubCredits(payload), opts.ceiling);
      if (!budgeted.ok) {
        out.push({ name: tool.name, ok: false, refusal: budgeted.message });
        report('failed');
        continue;
      }
      if (tool.class === 'write') writes += 1;
      out.push({ name: tool.name, ok: true, payload: budgeted.value });
      report('done');
    } catch (error) {
      if (error instanceof ToolFailure) {
        out.push({ name: tool.name, ok: false, refusal: error.message });
        report('failed');
        continue;
      }
      // Ours, and said as ours. The message would be a detail of our database
      // and an owner cannot act on it either way.
      out.push({
        name: tool.name,
        ok: false,
        refusal: `${tool.name} failed on our side. Nothing from it is in this answer.`,
      });
      report('failed');
    }
  }
  return out;
}

/* ------------------------------------------------------------------------ */
// The sheet moved to ask-citations.ts at the 500-line ceiling; the import
// surface stays put so callers and tests keep one spelling.
export { buildCitations, type CitationSheet } from './ask-citations.ts';
