/**
 * SHARE ONE ANSWER BY LINK (DESIGN.md D7) — RETIRED by CVL-388 S28 (owner grill Q26b: no link opens without
 * signing in).
 *
 *   POST /connect/ask/share {ws, action:'create'|'revoke', id:<turn>}
 *     -> 410 switched_off   create: no link is minted any more (/s/<token> answers 410 to every token)
 *     -> 200 {revoked:true} revoke: an owner can still clear a stored token (0389 cleared them all)
 *     -> 404 no_such_turn   not this workspace's turn, or no such turn
 *     -> 409 not_ready      the turn exists but is not ready|truncated
 *     -> 400 bad_action | bad_turn | bad_workspace
 *
 * THE OWNER GATE COMES BEFORE VALIDATION, like every Ask route: a refusal reveals nothing about the shape of a
 * workspace the caller cannot see. The workspace scope is in the SQL (`ask-store.ts`).
 */
import type http from 'node:http';
import type { AskRouteDeps } from './ask-routes.ts';
import { findTurnShare, setShareToken } from './ask-store.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function handleShare(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AskRouteDeps,
): Promise<void> {
  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) return json(res, 400, { error: 'bad_workspace' });
  const authz = await deps.requireRole(req, ws, 'ai_spend');
  if (!authz.ok) return json(res, authz.status, { error: authz.error });

  const action = body?.action;
  if (action !== 'create' && action !== 'revoke') return json(res, 400, { error: 'bad_action' });
  const id = typeof body?.id === 'string' && UUID_RE.test(body.id) ? body.id : null;
  if (!id) return json(res, 400, { error: 'bad_turn' });

  const turn = await findTurnShare(deps.store, ws, id);
  if (!turn) return json(res, 404, { error: 'no_such_turn' });
  if (turn.status !== 'ready' && turn.status !== 'truncated') return json(res, 409, { error: 'not_ready' });

  if (action === 'revoke') {
    await setShareToken(deps.store, ws, id, null);
    return json(res, 200, { revoked: true });
  }
  // CVL-388 S28 (owner grill Q26b): no link that opens without signing in is minted any more; /s/<token>
  // answers 410 to every token. Revoke stays, so an owner can still clear one.
  return json(res, 410, { error: 'switched_off', message: 'Links that open without signing in are switched off.' });
}
