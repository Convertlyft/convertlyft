/**
 * ASK'S TURN RUNNER — three routes (CVL-644, Ask S1). The contract, its reasons (the client polls; it does not stream)
 * and its error shapes are packages/db/src/ask-runner-contract.ts; the queue is packages/db/src/ask-runner.ts.
 *
 *   POST /connect/ask/start    start a turn and queue its first step for ask-worker; S14: carry on in a conversation
 *   GET  /connect/ask/steps    the owner's trail of one turn, after a cursor
 *   POST /connect/ask/cancel   stop a turn: it and every step still queued end cancelled
 *   GET  /connect/ask/on       whether the Ask pane shows on this site (the per-site switch, owner decision 1)
 *
 * NOT BEHIND ask-routes.ts's SWITCH. Those routes refuse everything while CVL_ASK_ENABLED is unset; `start` here
 * refuses unless the switch is on OR the workspace is on ASK_TEST_WORKSPACES (ask-switch.ts askStartAllowed), so the
 * runner can be proved on a test workspace while Ask stays off for everyone else. The switch is read AFTER the role
 * check, so a stranger learns nothing about which workspaces are on the list. `steps` and `cancel` do not read it: a
 * turn exists only if its start passed, and a running turn drains.
 *
 * NO ORACLE FOR TURN IDS. `steps` and `cancel` name only a turn. Not signed in is 401 whatever the id; a turn that
 * is not on one of the caller's own workspaces (MemberWorkspaces) is 404, exactly as a turn that does not exist — so
 * an id never confirms another workspace's turn, and a poll never trips requireRole's cross-workspace signal. On the
 * caller's own workspace the `ai_spend` right is then required (as every Ask door asks): 403 without it.
 */
import type http from 'node:http';
import type { EnvMap } from './config.ts';
import type { PgDriver } from './connections-store.ts';
import type { MemberWorkspaces, RequireRole } from './authz.ts';
import { titleFor } from './ask-store.ts';
import { MAPPED_PAGES } from './ask-page-map.ts';
import { ASK_OFF, askBackupOnFor, askOnFor, askPressOnFor } from '../../../packages/db/src/ask-switch.ts';
import {
  ASK_RUNNER_PATHS,
  CLIENT_TURN_ID_RE,
  MAX_QUESTION,
  PAGE_RE,
} from '../../../packages/db/src/ask-runner-contract.ts';
import { cancelTurn, enqueueTurnCapped, readSteps, turnByClientId, turnSeat } from '../../../packages/db/src/ask-runner.ts';
import { conversationClosed, ownConversation } from '../../../packages/db/src/ask-conversations.ts';
import { spendQuota } from '../../../packages/db/src/quota.ts';
import type { PgDriver as DbDriver } from '../../../packages/db/src/driver.ts';
import { close as closeRoute, crossSite, press as pressRoute, refuse } from './ask-press-routes.ts';

export interface AskRunnerDeps {
  env: EnvMap;
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
  /** The caller's own workspaces (authz.ts createMemberWorkspaces): the seat check that raises no security signal. */
  memberWorkspaces: MemberWorkspaces;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** connect-server's PgDriver has no close(); the queue never calls it. */
const db = (store: PgDriver): DbDriver => store as unknown as DbDriver;

/**
 * S2 (CVL-645; S1's security audit #2): the start and poll limits. Engineering values with their basis, shown in the
 * admin tab (S27) and set again from measured use once Ask runs (none exists yet: Ask has been off since 28 Sep).
 *   START_PER_MEMBER_PER_MINUTE   10: one question every 6 s, faster than anyone reads an answer (12 steps).
 *   START_PER_WORKSPACE_PER_MINUTE 30: three members asking at that rate at once.
 *   OPEN_TURNS_PER_WORKSPACE      10: questions a workspace has queued or running at once.
 *   POLLS_PER_MEMBER_PER_MINUTE   120: two panes polling at the client's rate (askPaneRunner POLL_MS = 1 s).
 * Counted in api_quota (spendQuota, fixed minute windows), keyed by member and by workspace, so every instance shares
 * them. Each refusal is the contract's `limit` (429); the client keeps the question.
 */
export const START_PER_MEMBER_PER_MINUTE = 10;
export const START_PER_WORKSPACE_PER_MINUTE = 30;
export const OPEN_TURNS_PER_WORKSPACE = 10;
export const POLLS_PER_MEMBER_PER_MINUTE = 120;
const ASK_START_CREDENTIAL = 'ask:start';
const CLOSED = { error: 'conversation_closed' } as const;
const ASK_POLL_CREDENTIAL = 'ask:poll';

async function start(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: AskRunnerDeps): Promise<void> {
  // CVL-770 S24 (#2161's review, M1): a question planted from a sibling subdomain would make cards on a press-on site.
  if (crossSite(req, deps.env)) return refuse(res, 'start', 403, { error: 'cross_site' });
  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) return json(res, 400, { error: 'bad_workspace' });
  const authz = await deps.requireRole(req, ws, 'ai_spend');
  if (!authz.ok) return json(res, authz.status, { error: authz.error });
  if (!(await askOnFor(deps.env, ws, deps.store))) return json(res, 503, ASK_OFF);
  const question = typeof body?.question === 'string' ? body.question.trim() : '';
  if (question === '' || question.length > MAX_QUESTION) return json(res, 400, { error: 'bad_question' });
  const page = typeof body?.page === 'string' ? body.page : '';
  if (!PAGE_RE.test(page)) return json(res, 400, { error: 'bad_page' });
  const clientTurnId = typeof body?.client_turn_id === 'string' ? body.client_turn_id : '';
  if (!CLIENT_TURN_ID_RE.test(clientTurnId)) return json(res, 400, { error: 'bad_client_turn_id' });
  // S14 (CVL-667): carry on in a conversation. Absent (or null): the question opens a new one.
  const asked = body?.conversation_id;
  if (asked !== undefined && asked !== null && (typeof asked !== 'string' || !UUID_RE.test(asked))) return json(res, 400, { error: 'bad_conversation' });
  const conversationId = typeof asked === 'string' ? asked : null;
  // A retried send of a start already made returns its turn and spends no limit (S2: start is idempotent).
  const seen = await turnByClientId(db(deps.store), ws, clientTurnId, authz.account.userId);
  if (seen) return json(res, 200, { turn_id: seen.turnId, status: seen.status, conversation_id: seen.conversationId });
  // NO ORACLE: another member's conversation, another workspace's, a deleted one and an unknown id are one 404, before
  // any limit is spent.
  if (conversationId && !(await ownConversation(db(deps.store), ws, authz.account.userId, conversationId))) return json(res, 404, { error: 'not_found' });
  // CVL-770 S24 (Q114): a closed conversation takes no follow-up, before any limit is spent; the pane opens a new one.
  if (conversationId && (await conversationClosed(db(deps.store), conversationId))) return json(res, 409, CLOSED);
  const quota = await spendQuota(db(deps.store), ASK_START_CREDENTIAL, [
    { scope: `member:${authz.account.userId}`, bucket: 'minute', limit: START_PER_MEMBER_PER_MINUTE },
    { scope: `ws:${ws}`, bucket: 'minute', limit: START_PER_WORKSPACE_PER_MINUTE },
  ]);
  if (!quota.ok) return json(res, 429, { error: 'limit' });
  // The open-turn cap is counted inside the start's own transaction, under the workspace's row lock (review-1984 M4).
  // CVL-648: the asker's own account; every step of this turn acts for this member only (0534).
  // CVL-770 S24 (M7): Apply on for the site now, as the turn is queued, is the only time the loop may make cards for it.
  const press = await askPressOnFor(ws, db(deps.store));
  // CVL-874 PR 2: the site's backup switch, read now as the turn is queued, never from the body (which is the client's).
  const backup = await askBackupOnFor(ws, db(deps.store));
  const turn = await enqueueTurnCapped(db(deps.store), {
    workspaceId: ws, memberId: authz.account.userId, page, question, clientTurnId, title: titleFor(question), conversationId, press, backup,
  }, OPEN_TURNS_PER_WORKSPACE);
  if (turn === 'not_found') return json(res, 404, { error: 'not_found' });
  if (turn === 'closed') return json(res, 409, CLOSED); // closed between the check above and the conversation's lock
  // The client id is another member's start on this workspace (review-2085): nothing of theirs is answered.
  if (turn === 'taken') return json(res, 400, { error: 'bad_client_turn_id' });
  if (!turn) return json(res, 429, { error: 'limit' });
  json(res, 201, { turn_id: turn.turnId, status: turn.status, conversation_id: turn.conversationId });
}

/**
 * True once the caller has the right on the turn's workspace; otherwise the refusal has been answered. The seat is
 * read from the caller's OWN workspace list first, so a poll for a turn they cannot see (another workspace's, a
 * missing one, a Chat turn) is a 404 that never reaches requireRole and never counts toward its cross-workspace
 * security signal. requireRole runs only on a workspace the caller sits on, for the 403 of a missing right.
 */
async function seatOnTurn(req: http.IncomingMessage, res: http.ServerResponse, turnId: string, deps: AskRunnerDeps): Promise<{ who: string; ws: string } | null> {
  const mine = await deps.memberWorkspaces(req);
  if (!mine.ok) {
    json(res, 401, { error: mine.error });
    return null;
  }
  const turn = await turnSeat(db(deps.store), turnId);
  // CVL-770: a turn is its asker's, as a conversation is (start's ownConversation): another member's is the same 404.
  // CVL-773: checked BEFORE the right, so a member without ai_spend cannot tell another member's turn (once 403) from a
  // missing one (404). The asker who has lost the right still gets the 403 below: they know the turn exists.
  if (!turn || !mine.workspaceIds.includes(turn.workspaceId) || turn.memberId !== mine.account.userId) {
    json(res, 404, { error: 'not_found' });
    return null;
  }
  const authz = await deps.requireRole(req, turn.workspaceId, 'ai_spend');
  if (!authz.ok) {
    json(res, authz.status, { error: authz.error });
    return null;
  }
  return { who: authz.account.userId, ws: turn.workspaceId };
}

/** The request as a POST, for a right checked by the rules of the write it leads to (a soft-suspended seat may read). */
const asPost = (req: http.IncomingMessage) => Object.create(req, { method: { value: 'POST' } }) as http.IncomingMessage;

async function steps(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: AskRunnerDeps): Promise<void> {
  const turnId = url.searchParams.get('turn_id') ?? '';
  const after = url.searchParams.get('after_step') ?? '0';
  if (!UUID_RE.test(turnId)) return json(res, 400, { error: 'bad_turn' });
  if (!/^\d{1,6}$/.test(after)) return json(res, 400, { error: 'bad_after_step' });
  const seat = await seatOnTurn(req, res, turnId, deps);
  if (!seat) return;
  const quota = await spendQuota(db(deps.store), ASK_POLL_CREDENTIAL, [{ scope: `member:${seat.who}`, bucket: 'minute', limit: POLLS_PER_MEMBER_PER_MINUTE }]);
  if (!quota.ok) return json(res, 429, { error: 'limit' });
  const read = await readSteps(db(deps.store), turnId, Number(after), seat.who);
  if (!read) return json(res, 404, { error: 'not_found' });
  // CVL-770 5a: a step's funnel draft goes only to a seat that may save it: the Funnels room's own Save needs
  // `experiments` (funnel-routes.ts), checked as that POST is. Any other seat reads the step's label alone.
  if (read.steps.some((s) => s.visible?.funnel_draft) && !(await deps.requireRole(asPost(req), seat.ws, 'experiments')).ok) {
    read.steps = read.steps.map((s) => (s.visible?.funnel_draft ? { ...s, visible: { label: s.visible.label } } : s));
  }
  // CVL-664: a finished answer carries the member's own Helpful / Not helpful, so the pane shows it pressed. The reader is
  // the turn's asker (seatOnTurn), so it is their own press; one read, only once the turn is done.
  if (read.status !== 'done') return json(res, 200, read);
  const [own] = await db(deps.store).query<{ helpful: boolean | null }>(
    'select helpful from ask_turn_feedback where turn_id = $1 and user_id = $2', [turnId, seat.who]);
  json(res, 200, { ...read, feedback: own?.helpful === true ? 1 : own?.helpful === false ? -1 : null });
}

async function cancel(req: http.IncomingMessage, res: http.ServerResponse, deps: AskRunnerDeps): Promise<void> {
  const body = await deps.readJson(req);
  const turnId = typeof body?.turn_id === 'string' ? body.turn_id : '';
  if (!UUID_RE.test(turnId)) return json(res, 400, { error: 'bad_turn' });
  if (!(await seatOnTurn(req, res, turnId, deps))) return;
  // CVL-770 S24 (Rev 2 M5): Stop is refused cross-site, as Apply is (ask-press-routes.ts crossSite).
  if (crossSite(req, deps.env)) return refuse(res, 'stop', 403, { error: 'cross_site' }); // M8: a security signal
  const status = await cancelTurn(db(deps.store), turnId);
  if (!status) return json(res, 404, { error: 'not_found' });
  json(res, 200, { turn_id: turnId, status });
}

/**
 * GET /connect/ask/on[?ws=] — owner decision 1: whether the Ask pane shows on this site (or, with no ws, on any of the
 * [removed when published: a note that named a real site or a private business detail]
 * start route refuses by. NO ORACLE: signed out is 401; a workspace the caller has no seat on, or a seat without the
 * ai_spend right (start would refuse it), answers { on: false }, the same as a site switched off. requireRole runs
 * only on the caller's own workspace, so the read never trips its cross-workspace signal. The seat is checked by START's
 * [removed when published: a note that named a real site or a private business detail]
 * not start, so the pane must not show for them either.
 */
async function on(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: AskRunnerDeps): Promise<void> {
  const mine = await deps.memberWorkspaces(req);
  if (!mine.ok) return json(res, 401, { error: mine.error });
  const asStart = asPost(req);
  const onHere = async (ws: string) => (await deps.requireRole(asStart, ws, 'ai_spend')).ok && askOnFor(deps.env, ws, deps.store);
  const asked = url.searchParams.get('ws');
  // [removed when published: a note that named a real site or a private business detail]
  // its Ask runtime (a hook) runs at all; each site's own answer then shows or hides the pane. Only the caller's own
  // workspaces are read, so it says nothing about anyone else's.
  if (asked === null) {
    for (const ws of mine.workspaceIds) if (await onHere(ws)) return json(res, 200, { on: true });
    return json(res, 200, { on: false });
  }
  const ws = asked.toLowerCase();
  if (!UUID_RE.test(ws)) return json(res, 400, { error: 'bad_workspace' });
  if (!mine.workspaceIds.includes(ws)) return json(res, 200, { on: false });
  // CVL-661: a site switched on gets the server's page map with the answer, the pane's "looking at" chip source. The
  // Chat's list route that carried it stays off on a per-site site (CVL_ASK_ENABLED unset). An off answer carries none.
  json(res, 200, (await onHere(ws)) ? { on: true, mapped_pages: MAPPED_PAGES } : { on: false });
}

export async function handleAskRunnerRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AskRunnerDeps,
): Promise<boolean> {
  const path = url.pathname;
  if (!(ASK_RUNNER_PATHS as readonly string[]).includes(path)) return false;
  const method = req.method ?? 'GET';
  if (path === '/connect/ask/start' && method === 'POST') await start(req, res, url, deps);
  else if (path === '/connect/ask/steps' && method === 'GET') await steps(req, res, url, deps);
  else if (path === '/connect/ask/cancel' && method === 'POST') await cancel(req, res, deps);
  else if (path === '/connect/ask/on' && method === 'GET') await on(req, res, url, deps);
  else if (path === '/connect/ask/press' && method === 'POST') await pressRoute(req, res, deps, OPEN_TURNS_PER_WORKSPACE);
  else if (path === '/connect/ask/close' && method === 'POST') await closeRoute(req, res, deps);
  else json(res, 405, { error: 'method_not_allowed' });
  return true;
}
