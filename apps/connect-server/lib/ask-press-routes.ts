/**
 * CVL-770 item 5 (S24) P1 — APPLY AND CLOSE (design final 3 Nov: Rev 2 M4/M5/M8, owner Q114). Two runner routes:
 *
 *   POST /connect/ask/press  { card_id, args_digest }  the asker presses Apply on a change card Ask proposed
 *   POST /connect/ask/close  { conversation_id }       the pane closed: the conversation closes, its open cards expire
 *
 * THE PRESS, IN ORDER (each answers before the next runs):
 *   401 signed out · 403 `cross_site` (M5) · 400 `bad_card` / `bad_digest` · 404 `not_found` (a card that is not on one
 *   of the caller's sites or not theirs: one answer, no oracle) · 403 the seat (ai_spend, checked as a POST, and the
 *   tool's own right, WRITE_RIGHTS) · 503 `ask_off` · 503 `press_off` (the site's press switch) · 200 the same press
 *   again (a double tap, a lost answer: no quota spent) · 429 `limit` (6 presses a minute a member, 20 a site; and the
 *   site's open-turn cap, as a question) · then 0560's ask_press_card, whose answer is the route's:
 *     ok 201 · replay 200 · expired / conversation_closed 410 · not_pressable / digest_mismatch 409 ·
 *     right_removed / account_suspended 403 · not_found / seat_removed 404 · bad_request 400.
 * The connect pool never writes ask_presses: it reads display columns and moves a card only through 0560's functions.
 *
 * M5, CROSS-SITE REFUSED STRICTLY: press, close and Stop (/connect/ask/cancel) need a JSON body AND
 * `Sec-Fetch-Site: same-origin`, or, only when that header is absent, an Origin equal to the app's own
 * (CONVERTLYFT_APP_URL, set in production; unset or empty refuses: fail closed). readJson accepts any content type,
 * so a same-site subdomain could otherwise POST with the Lax cookie and no preflight. M8: every refusal of press, close
 * and Stop (403 404 409 410) is a security signal, beside the cross-workspace one.
 */
import type http from 'node:http';
import { createHash } from 'node:crypto';
import type { AskRunnerDeps } from './ask-runner-routes.ts';
import { ACCOUNT_COOKIE_NAME, readCookie } from './account.ts';
import { WRITE_RIGHTS } from './ask-tools.ts';
import { refusal } from '../../../packages/db/src/members.ts';
import { ASK_OFF, askOnFor, askPressOnFor } from '../../../packages/db/src/ask-switch.ts';
import { ASK_NOT_CHANGED, ASK_PRESS } from '../../../packages/db/src/owner-words.ts';
import { closeConversation, pressCardCapped, readPressCard, type PressCode } from '../../../packages/db/src/ask-press-card.ts';
import { spendQuota } from '../../../packages/db/src/quota.ts';
import { captureSignalThrottled } from '../../../packages/db/src/server-errors.ts';
import type { PgDriver as DbDriver } from '../../../packages/db/src/driver.ts';

/** Presses a minute: one every 10 s a member (faster than anyone reads a card), 20 a site (several members at once). */
export const PRESS_PER_MEMBER_PER_MINUTE = 6;
export const PRESS_PER_WORKSPACE_PER_MINUTE = 20;
const ASK_PRESS_CREDENTIAL = 'ask:press';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const db = (store: AskRunnerDeps['store']): DbDriver => store as unknown as DbDriver;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** M8: a refused press, close, Stop or start is a security signal (a refusal from the pane itself is rare). */
export function refuse(res: http.ServerResponse, route: string, status: number, body: { error: string }): void {
  if ([403, 404, 409, 410].includes(status)) captureSignalThrottled('connect', `ask.${route}_refused`, { code: body.error }, { warning: true });
  json(res, status, body);
}

const header = (req: http.IncomingMessage, name: string): string | null => {
  const v = req.headers[name];
  return typeof v === 'string' ? v : Array.isArray(v) ? (v[0] ?? null) : null;
};

/** M5: true when the request is not from the app itself (or carries no JSON body); the route answers 403 `cross_site`. */
export function crossSite(req: http.IncomingMessage, env: AskRunnerDeps['env']): boolean {
  const type = (header(req, 'content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/json') return true;
  const site = header(req, 'sec-fetch-site');
  if (site !== null) return site !== 'same-origin';
  const origin = header(req, 'origin');
  const appUrl = env.CONVERTLYFT_APP_URL?.trim();
  if (!appUrl || origin === null) return true;
  try {
    return origin !== new URL(appUrl).origin;
  } catch {
    return true;
  }
}

/** What each ask_press_card answer is, on the wire. */
const PRESS_ANSWER: Readonly<Record<Exclude<PressCode, 'ok' | 'replay' | 'limit'>, number>> = {
  expired: 410, conversation_closed: 410, not_pressable: 409, digest_mismatch: 409,
  right_removed: 403, account_suspended: 403, not_found: 404, seat_removed: 404, bad_request: 400,
};

/** The session the press came from, as a digest only (M8): never the cookie itself. */
const sessionRef = (req: http.IncomingMessage): string | null => {
  const cookie = readCookie(req, ACCOUNT_COOKIE_NAME);
  return cookie ? createHash('sha256').update(cookie, 'utf8').digest('hex') : null;
};

/** The request as a POST, for a right checked by the rules of the write it leads to. */
const asPost = (req: http.IncomingMessage) => Object.create(req, { method: { value: 'POST' } }) as http.IncomingMessage;

export async function press(req: http.IncomingMessage, res: http.ServerResponse, deps: AskRunnerDeps, openLimit: number): Promise<void> {
  const mine = await deps.memberWorkspaces(req);
  if (!mine.ok) return json(res, 401, { error: mine.error });
  if (crossSite(req, deps.env)) return refuse(res, 'press', 403, { error: 'cross_site' });
  const body = await deps.readJson(req);
  const cardId = typeof body?.card_id === 'string' ? body.card_id : '';
  const digest = typeof body?.args_digest === 'string' ? body.args_digest : '';
  if (!UUID_RE.test(cardId)) return json(res, 400, { error: 'bad_card' });
  if (!DIGEST_RE.test(digest)) return json(res, 400, { error: 'bad_digest' });
  const who = mine.account.userId;
  const card = await readPressCard(db(deps.store), cardId);
  // No oracle: a card that does not exist, is on another site or is another member's is one answer.
  if (!card || !mine.workspaceIds.includes(card.workspace_id) || card.member_id !== who) {
    return refuse(res, 'press', 404, { error: 'not_found' });
  }
  const ws = card.workspace_id;
  const authz = await deps.requireRole(asPost(req), ws, 'ai_spend');
  if (!authz.ok) return refuse(res, 'press', authz.status, { error: authz.error });
  const right = WRITE_RIGHTS[card.tool];
  if (!right || refusal(authz.membership, right)) {
    return refuse(res, 'press', 403, { error: 'right_removed' });
  }
  if (!(await askOnFor(deps.env, ws, db(deps.store)))) return json(res, 503, ASK_OFF);
  if (!(await askPressOnFor(ws, db(deps.store)))) return json(res, 503, { error: 'press_off' });
  // The same press again spends nothing (design §3.4); ask_press_card below stays the authority for everything else.
  if (card.pressed_by === who && card.apply_turn_id && card.args_digest === digest) {
    return json(res, 200, { card_id: cardId, apply_turn_id: card.apply_turn_id });
  }
  const quota = await spendQuota(db(deps.store), ASK_PRESS_CREDENTIAL, [
    { scope: `member:${who}`, bucket: 'minute', limit: PRESS_PER_MEMBER_PER_MINUTE },
    { scope: `ws:${ws}`, bucket: 'minute', limit: PRESS_PER_WORKSPACE_PER_MINUTE },
  ]);
  if (!quota.ok) return json(res, 429, { error: 'limit' });
  const words = ASK_NOT_CHANGED as Readonly<Record<string, string>>;
  const change = Object.hasOwn(words, card.tool) ? words[card.tool]! : ASK_NOT_CHANGED.anyChange;
  const out = await pressCardCapped(db(deps.store), {
    workspaceId: ws, cardId, memberId: who, digest, question: ASK_PRESS.applyQuestion.replace('{change}', change),
    sessionRef: sessionRef(req), openLimit,
  });
  if (out.code === 'ok' || out.code === 'replay') {
    return json(res, out.code === 'ok' ? 201 : 200, { card_id: cardId, apply_turn_id: out.applyTurnId });
  }
  if (out.code === 'limit') return json(res, 429, { error: 'limit' });
  return refuse(res, 'press', PRESS_ANSWER[out.code] ?? 404, { error: out.code });
}

export async function close(req: http.IncomingMessage, res: http.ServerResponse, deps: AskRunnerDeps): Promise<void> {
  const mine = await deps.memberWorkspaces(req);
  if (!mine.ok) return json(res, 401, { error: mine.error });
  if (crossSite(req, deps.env)) return refuse(res, 'close', 403, { error: 'cross_site' });
  const body = await deps.readJson(req);
  const conversationId = typeof body?.conversation_id === 'string' ? body.conversation_id : '';
  if (!UUID_RE.test(conversationId)) return json(res, 400, { error: 'bad_conversation' });
  // The asker only (0560 reads the conversation's first turn); anything else is the same 404 as one that does not exist.
  const closed = await closeConversation(db(deps.store), conversationId, mine.account.userId);
  if (closed !== 'closed') return refuse(res, 'close', 404, { error: 'not_found' });
  json(res, 200, { conversation_id: conversationId, closed: true });
}
