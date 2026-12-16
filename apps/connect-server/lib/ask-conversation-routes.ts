/**
 * CVL-667 (Ask S14, epic CVL-636): Past conversations, for the Ask pane. Two paths, each two segments deep:
 *
 *   GET    /connect/ask/conversations  ?ws=&q=           ->  200 { conversations: [{ id, title, turns, created_at, updated_at }] }
 *   GET    /connect/ask/conversation   ?ws=&id=          ->  200 { id, title, turns: [{ turn_id, question, answer, status, asked_at }] }
 *   POST   /connect/ask/conversation   { ws, id, title } ->  200 { id, title }            (rename)
 *   DELETE /connect/ask/conversation   ?ws=&id=          ->  200 { id, deleted: true }   (delete = archive)
 *
 * WHOSE. The caller's own conversations only (packages/db/src/ask-conversations.ts: the member who asked the first
 * question). The same right as starting a turn (`ai_spend` on `ws`) is needed. Another member's conversation, another
 * workspace's, a deleted one and an unknown id are one 404 `not_found` (no oracle); a malformed id is 400.
 *
 * NOT BEHIND THE SWITCH. As `steps` and `cancel`, these never read the per-site switch: an owner's history is kept for
 * the life of the account (G7), and nothing here spends.
 *
 * DELETE IS ARCHIVE. The conversation leaves the owner's list and answers like one that does not exist; its turns and
 * their spend stay, for the ledger and the research trail (G7).
 */
import type http from 'node:http';
import type { AskRunnerDeps } from './ask-runner-routes.ts';
import { titleFor } from './ask-store.ts';
import {
  deleteOwnConversation, listOwnConversations, readOwnConversation, renameOwnConversation,
} from '../../../packages/db/src/ask-conversations.ts';
import { spendQuota } from '../../../packages/db/src/quota.ts';
import type { PgDriver as DbDriver } from '../../../packages/db/src/driver.ts';

export const ASK_CONVERSATION_PATHS = ['/connect/ask/conversations', '/connect/ask/conversation'] as const;
/** Reads and changes per member per minute: the pane lists once per open and per search keystroke pause. */
export const CONVERSATION_CALLS_PER_MEMBER_PER_MINUTE = 60;
const MAX_SEARCH = 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}
const db = (deps: AskRunnerDeps): DbDriver => deps.store as unknown as DbDriver;

export async function handleAskConversationRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: AskRunnerDeps): Promise<boolean> {
  const path = url.pathname;
  if (!(ASK_CONVERSATION_PATHS as readonly string[]).includes(path)) return false;
  const method = req.method ?? 'GET';
  const allowed = path === '/connect/ask/conversations' ? ['GET'] : ['GET', 'POST', 'DELETE'];
  if (!allowed.includes(method)) {
    json(res, 405, { error: 'method_not_allowed' });
    return true;
  }
  const body = method === 'POST' ? await deps.readJson(req) : null;
  const ws = deps.workspaceFrom(url, body);
  if (!ws) {
    json(res, 400, { error: 'bad_workspace' });
    return true;
  }
  const authz = await deps.requireRole(req, ws, 'ai_spend');
  if (!authz.ok) {
    json(res, authz.status, { error: authz.error });
    return true;
  }
  const me = authz.account.userId;
  const quota = await spendQuota(db(deps), 'ask:conversations', [{ scope: `member:${me}`, bucket: 'minute', limit: CONVERSATION_CALLS_PER_MEMBER_PER_MINUTE }]);
  if (!quota.ok) {
    json(res, 429, { error: 'limit' });
    return true;
  }

  if (path === '/connect/ask/conversations') {
    const q = (url.searchParams.get('q') ?? '').slice(0, MAX_SEARCH);
    json(res, 200, { conversations: await listOwnConversations(db(deps), ws, me, q) });
    return true;
  }

  const raw = method === 'POST' ? body?.id : url.searchParams.get('id');
  if (typeof raw !== 'string' || !UUID_RE.test(raw)) {
    json(res, 400, { error: 'bad_conversation' });
    return true;
  }
  if (method === 'GET') {
    const thread = await readOwnConversation(db(deps), ws, me, raw);
    if (!thread) json(res, 404, { error: 'not_found' });
    else json(res, 200, thread);
    return true;
  }
  if (method === 'POST') {
    const wanted = typeof body?.title === 'string' ? body.title.trim() : '';
    if (wanted === '') {
      json(res, 400, { error: 'bad_title' });
      return true;
    }
    const title = await renameOwnConversation(db(deps), ws, me, raw, titleFor(wanted));
    if (title === null) json(res, 404, { error: 'not_found' });
    else json(res, 200, { id: raw, title });
    return true;
  }
  if (await deleteOwnConversation(db(deps), ws, me, raw)) json(res, 200, { id: raw, deleted: true });
  else json(res, 404, { error: 'not_found' });
  return true;
}
