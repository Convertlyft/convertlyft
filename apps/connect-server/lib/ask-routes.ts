/**
 * ASK — the orchestrator seat, as five routes.
 *
 *   GET  /connect/ask/list     the saved threads for this workspace
 *   GET  /connect/ask/thread   one thread, in order
 *   POST /connect/ask/turn     ask a question (SSE, or JSON on request)
 *   POST /connect/ask/manage   rename, archive, feedback, or record a router-lane turn
 *   POST /connect/ask/share    share one answer by link, or take the link back (ask-share.ts)
 *
 * TWO MODEL CALLS PER TURN, AND NEVER A THIRD. The model ROUTES (one
 * non-streaming call that picks readings), the SERVER runs those readings
 * deterministically, and the model NARRATES (one streaming call with no tools).
 * Every figure the owner reads is a resolved citation the server rendered; the
 * model can only refer to one as `{{id}}` and the gate in `ask-gate.ts` blocks
 * an answer that types a numeral of its own.
 *
 * WHY HERE AND NOT apps/web/server.mjs — the same reason board-routes,
 * funnel-routes, alert-routes and heatmap-routes give: that service is
 * read-only by construction and unauthenticated. This spends money and writes
 * rows, so it carries a real check.
 *
 * THERE IS NO SERVICE-WIDE GATE IN FRONT OF THIS FILE ANY MORE. `X-Owner-Token`
 * used to be applied once by the caller, and this header used to say "nothing
 * below re-checks it". That is deleted (`docs/DESIGN.md` §7.2), and every route
 * below now carries its OWN `requireRole` — writes at `owner`, reads at
 * `member`. A NEW ROUTE ADDED HERE WITHOUT THAT CALL IS OPEN. Its refusal cases
 * belong in this family's `*-authz.test.ts`.
 *
 * WHY TWO PATH SEGMENTS. `staging/api/connect/[provider]/[action].mjs` reaches
 * exactly two, and `/connect/:path*` cannot cover a third — a deeper route
 * answers locally and 404s on the live site, which is the failure that took
 * four cards off the Connections page.
 *
 * ASK IS OWNER-ONLY and the page says so rather than refusing in silence: every
 * route here requires `owner`, so a signed-in MEMBER of the workspace gets 403.
 * `model_available` and the composer gate on the page are how that is stated out
 * loud. Until Phase 2 the same effect came from the staging wrapper injecting
 * `X-Owner-Token` for one hard-coded email; it is now the workspace's own role.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { EnvMap } from './config.ts';
import type { Authz, RequireRole } from './authz.ts';
import { assertRoutingIntegrity } from '../../../packages/db/src/operator-routing.ts';
import {
  archiveConversation,
  finishTurn,
  listConversations,
  openConversation,
  readThread,
  renameConversation,
  setFeedback,
  startTurn,
} from './ask-store.ts';
import { searchConversations } from './ask-search.ts';
import { forgetMemory, ownerNotes, recallMemory, writeOwnerNote } from '../../../packages/db/src/agent-memory.ts';
import { COVERAGE_LINE, MODE_MODEL, MODE_ROUTER, STOPPED_LINE } from './ask-copy.ts';
import { handleTurn } from './ask-door.ts';
import { askEntryFrom, recordAppOpen } from './ask-events.ts';
import { ownerTimeZone } from './ask-dates.ts';
import { ledger } from './ask-ledger.ts';
import { handleShare } from './ask-share.ts';
import { handleMemory } from './ask-memory-route.ts';
import { handlePins } from './ask-pins-route.ts';
import { handleProjects } from './ask-projects-route.ts';
import { handleFeed } from './ask-feed-route.ts';
import { MAPPED_PAGES } from './ask-page-map.ts';
import { pricingV2On } from '../../../packages/db/src/pricing-v2.ts';
import { ASK_OFF, askEnabled, askOnFor } from '../../../packages/db/src/ask-switch.ts';

/**
 * THE OWNER'S BANS, RE-PROVED AT IMPORT. A config edit that puts a banned model
 * on any run class is a boot-time explosion here rather than a quiet reroute at
 * the moment somebody asks a question.
 */
assertRoutingIntegrity();

/** Published so the segment-depth and owner-gate tests can iterate them. */
export const ASK_ROUTE_PATHS = [
  '/connect/ask/list',
  '/connect/ask/thread',
  '/connect/ask/turn',
  '/connect/ask/manage',
  '/connect/ask/share',
  // T4.1 / T4.2 — what Ask remembers about this workspace, and the one way to
  // make it forget. Two segments, owner-gated, like the five above.
  '/connect/ask/memory',
  // D5 — "Since you were last here": the cards, and the two decisions an
  // owner can take on one. GET reads, POST dismisses or records an approval.
  '/connect/ask/feed',
  // D6 / D7 — the pins grid, and the four things that can be done to one.
  '/connect/ask/pins',
  // D15 — projects: the chips, the project page, and moving a thread in or out.
  '/connect/ask/projects',
  // D13a — one row per workspace per day the app was opened. The denominator
  // of "the share of days that include an Ask question", and the only way to
  // know it without a tracking tag. Owner-gated like the rest of the family.
  '/connect/ask/open',
] as const;

export interface AskRouteDeps {
  env: EnvMap;
  store: PgDriver;
  fetchImpl: typeof fetch;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** 401 unauthenticated · 403 non-member · 403 member-when-owner-required. */
  requireRole: RequireRole;
}

const MAX_QUESTION = 2_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Answer a refusal. The caller returns immediately after. */
function refuse(res: http.ServerResponse, denied: Extract<Authz, { ok: false }>): void {
  json(res, denied.status, { error: denied.error });
}

async function handleManage(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AskRouteDeps,
): Promise<void> {
  const body = await deps.readJson(req);
  const action = typeof body?.action === 'string' ? body.action : '';
  // CVL-664 (staging read, 8 Nov): every action here but one is The Chat's, refused while its deployment switch is off,
  // before anything else (as every Chat route, handleAskRoute). Helpful / Not helpful is pressed on Ask's own answers,
  // so it answers to the site's own switch instead, after the role check (as ask-memory-route.ts).
  if (action !== 'feedback' && !askEnabled(deps.env)) return json(res, 503, ASK_OFF);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) return json(res, 400, { error: 'bad_workspace' });
  // BEFORE ANY FIELD VALIDATION, so a refusal reveals nothing about the shape
  // of a workspace the caller has no business knowing anything about.
  const authz = await deps.requireRole(req, ws, 'ai_spend');
  if (!authz.ok) return refuse(res, authz);
  if (action === 'feedback' && !(await askOnFor(deps.env, ws, deps.store))) return json(res, 503, ASK_OFF);
  const id = typeof body?.id === 'string' && UUID_RE.test(body.id) ? body.id : null;

  if (action === 'rename') {
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    if (!id || title === '') return json(res, 400, { error: 'bad_rename' });
    await renameConversation(deps.store, ws, id, title);
    return json(res, 200, { ok: true });
  }
  if (action === 'archive') {
    if (!id) return json(res, 400, { error: 'bad_thread' });
    await archiveConversation(deps.store, ws, id);
    return json(res, 200, { ok: true });
  }
  // HELPFUL / NOT HELPFUL ON AN ANSWER (D9, CVL-664): 1, -1, or 0 to take it back. `id` is a TURN here, not a
  // thread; the store scopes it to this workspace and a finished answer in SQL, and the row is the signed-in member's.
  if (action === 'feedback') {
    if (!id) return json(res, 400, { error: 'bad_turn' });
    const value = body?.value;
    if (value !== 1 && value !== -1 && value !== 0) return json(res, 400, { error: 'bad_value' });
    if (!(await setFeedback(deps.store, ws, id, authz.account.userId, value))) return json(res, 404, { error: 'no_such_turn' });
    return json(res, 200, { feedback: value === 0 ? null : value });
  }
  /**
   * THE DETERMINISTIC LANE'S TURN, SAVED.
   *
   * When no model is configured the browser answers from the findings it
   * already holds, and that answer deserves the same trail as a model one —
   * otherwise half the threads a person can produce vanish on reload. It is
   * recorded as `mode: 'router'` and costs zero, which is what it cost.
   */
  if (action === 'record') {
    const question = typeof body?.question === 'string' ? body.question.trim() : '';
    const answer = typeof body?.answer === 'string' ? body.answer : '';
    if (question === '' || question.length > MAX_QUESTION) return json(res, 400, { error: 'bad_question' });
    // WHERE IT STARTED, on this lane too (D13a). The router lane is still a
    // person asking from a composer, so a turn it saves without a label would
    // give NULL a second meaning on any deploy with no model key.
    const entry = body?.entry === undefined || body?.entry === null ? null : askEntryFrom(body.entry);
    if (body?.entry !== undefined && body?.entry !== null && (entry === null || entry === 'mcp')) {
      return json(res, 400, { error: 'bad_entry' });
    }
    const conversationId = id ?? (await openConversation(deps.store, ws, question));
    const turnId = await startTurn(deps.store, ws, conversationId, question, entry);
    if (turnId === '') return json(res, 404, { error: 'no_such_thread' });
    await finishTurn(deps.store, turnId, {
      status: 'ready',
      answer,
      citations: [],
      toolsUsed: [],
      costUsd: 0,
      firstTokenMs: null,
      refusal: null,
      mode: 'router',
      // The deterministic lane reads no coverage, so it has no limit to state.
      // Empty because that is what this turn showed, not because nobody looked.
      cannotMeasure: [],
    });
    return json(res, 200, { ok: true, conversation_id: conversationId, turn_id: turnId });
  }
  return json(res, 400, { error: 'unknown_action' });
}

export async function handleAskRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AskRouteDeps,
): Promise<boolean> {
  const path = url.pathname;
  if (!(ASK_ROUTE_PATHS as readonly string[]).includes(path)) return false;
  const method = req.method ?? 'GET';

  // ASK SWITCHED OFF (packages/db/src/ask-switch.ts): every route refuses
  // before its role check — the switch is a fact about the deployment, not
  // about a workspace. The feed and the open-day are not Ask and stay; the
  // feed's one Ask verb, `draft`, is refused inside ask-feed-route.ts. What Ask
  // remembers answers to the site's own switch, after its role check
  // (ask-memory-route.ts; CVL-770: notes a per-site press wrote could not be deleted).
  // A POST to /connect/ask/manage checks it itself (handleManage): its one Ask action answers to the site's own switch.
  if (!askEnabled(deps.env) && path !== '/connect/ask/feed' && path !== '/connect/ask/open' && path !== '/connect/ask/memory'
    && !(path === '/connect/ask/manage' && method === 'POST')) {
    json(res, 503, ASK_OFF);
    return true;
  }

  if (path === '/connect/ask/list' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    const authz = await deps.requireRole(req, ws, 'ai_spend');
    if (!authz.ok) {
      refuse(res, authz);
      return true;
    }
    const available = Boolean(deps.env.OPENROUTER_API_KEY);
    const spend = await ledger(deps.store, ws);
    /**
     * SEARCH RIDES THE LIST ROUTE, ON A QUERY PARAMETER (T5.1).
     *
     * Not `/connect/ask/list/search`. The header of this file says why in full:
     * the staging wrapper reaches exactly two path segments, so a third answers
     * locally and 404s on the live site — the failure that took four cards off
     * the Connections page. A parameter costs no segment and no new door, and
     * inherits the owner check above rather than needing its own.
     *
     * `deep` IS THE SECOND STAGE. The surface asks for titles on every
     * keystroke and turns on every pause, so a slow or failed content search
     * leaves the title matches on screen instead of emptying the list.
     */
    const q = url.searchParams.get('q') ?? '';
    const search = q.trim() === ''
      ? null
      : await searchConversations(deps.store, ws, q, { deep: url.searchParams.get('deep') === '1' });
    json(res, 200, {
      conversations: search ? search.conversations : await listConversations(deps.store, ws),
      // ABSENT WHEN NOBODY SEARCHED, rather than false. "No search was run" and
      // "a search ran and was not capped" are different facts about this
      // response, and only the second is one it is entitled to state.
      ...(search ? { search: { query: q.trim(), capped: search.capped } } : {}),
      model_available: available,
      mode_line: available ? MODE_MODEL : MODE_ROUTER,
      coverage: COVERAGE_LINE,
      // D2 — WHICH PAGES ASK CAN ACTUALLY READ. Published so the "looking at"
      // chip shows for exactly those and no others: the chip is a promise, and
      // a browser that decided for itself would eventually promise something
      // the server does not do.
      mapped_pages: MAPPED_PAGES,
      // WHAT STOP DOES, from the one place that says it. The page used to
      // carry its own copy of a sentence that was false on the deploy; served
      // here, the wording and the behaviour cannot drift apart again.
      stop_line: STOPPED_LINE,
      // CVL-446 #7b (limits-display-plan.md line 111): no dollar on the owner's Ask under Pricing v2.
      spend: pricingV2On() ? null : { ask: spend.ask, operator: spend.operator, cap: spend.cap, is_platform_default: spend.isPlatformDefault },
    });
    return true;
  }

  if (path === '/connect/ask/thread' && method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    const id = url.searchParams.get('id') ?? '';
    if (!ws || !UUID_RE.test(id)) {
      json(res, 400, { error: 'bad_thread' });
      return true;
    }
    const authz = await deps.requireRole(req, ws, 'ai_spend');
    if (!authz.ok) {
      refuse(res, authz);
      return true;
    }
    const turns = await readThread(deps.store, ws, id, authz.account.userId);
    // CVL-446 #7b: a turn's cost stays on ask_turns; under Pricing v2 the owner's thread read carries none.
    json(res, 200, { turns: pricingV2On() ? turns.map((t) => ({ ...t, cost_usd: null })) : turns });
    return true;
  }

  // WHAT ASK REMEMBERS, AND WHAT THE OWNER TOLD IT — `ask-memory-route.ts`.
  // Split out at the 500-line ceiling when D14 gave the surface two writers;
  // its header carries the reasoning that used to live here.
  if (path === '/connect/ask/memory') {
    return handleMemory(req, res, url, deps);
  }

  /**
   * THE DAY THIS WORKSPACE OPENED THE APP (D13a).
   *
   * The dashboard calls this once per load, and the second call of a day
   * writes nothing — the UNIQUE in 0158 is what makes a reload free. That is
   * why the answer says whether THIS call recorded the day rather than just
   * `ok`: a denominator that counts a reload is a share that can exceed 1.
   *
   * THE DAY IS UTC, on both sides of the fraction. The numerator counts saved
   * turns by their own UTC date, so a local-midnight day here would put an
   * open and its question on different days for half the world.
   *
   * A STRANGER IS TOLD 404, not 403. This row is a fact about a workspace, and
   * the PRD's authorization rule is that a workspace you are not in answers as
   * if it did not exist. 401 stays 401: not signed in is a different answer
   * from not yours.
   */
  if (path === '/connect/ask/open' && method === 'POST') {
    const body = await deps.readJson(req);
    const ws = deps.workspaceFrom(url, body);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    const authz = await deps.requireRole(req, ws, 'ai_spend');
    if (!authz.ok) {
      if (authz.status === 401) refuse(res, authz);
      else json(res, 404, { error: 'not_found' });
      return true;
    }
    const day = new Date().toISOString().slice(0, 10);
    json(res, 200, { day, recorded: await recordAppOpen(deps.store, ws, day) });
    return true;
  }

  // D5 — `ask-feed-route.ts`. The cards, and the three things an owner can do
  // to one: dismiss it, have its change drafted, or approve what was drafted.
  if (path === '/connect/ask/feed') {
    return handleFeed(req, res, url, deps);
  }

  // D6 / D7 — `ask-pins-route.ts`. Rendering the grid runs nothing; only a
  // press can, and only when there is new data to run it over.
  if (path === '/connect/ask/pins') {
    return handlePins(req, res, url, deps);
  }

  // D15 — `ask-projects-route.ts`. The chips, the project page's own list,
  // and moving a thread in or out.
  if (path === '/connect/ask/projects') {
    return handleProjects(req, res, url, deps);
  }

  if (path === '/connect/ask/turn' && method === 'POST') {
    await handleTurn(req, res, url, deps);
    return true;
  }

  if (path === '/connect/ask/manage' && method === 'POST') {
    await handleManage(req, res, url, deps);
    return true;
  }

  if (path === '/connect/ask/share' && method === 'POST') {
    await handleShare(req, res, url, deps);
    return true;
  }

  json(res, 404, { error: 'not_found' });
  return true;
}
