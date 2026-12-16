/**
 * CVL-916 — "AI at work", the room's switch read.
 *
 *   GET /connect/desk ?ws    200 { on: true } while the room is on for this site (member); 404 while it is off
 *
 * On is the runtime flag `ai_at_work` (every site) or `ai_at_work_ws_<site id>` (one site), both off by default. The
 * menu draws the room's entry only once this read answers (internals/places.js `when`), so a site whose switch is off
 * never sees a dead link. The room itself reads and starts what the SEO room already reads and starts; this file holds
 * no job and no figure.
 *
 * The production wrapper (`staging/api/connect`) has already passed the session and the workspace door; the route
 * still asks `requireRole`, as every route here does, and asks it BEFORE the switch, so a stranger learns nothing
 * about a site's switch.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { isFlagOn } from '../../../packages/db/src/runtime-flags.ts';

export interface DeskRouteDeps {
  store: PgDriver;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
}

const PATH = '/connect/desk';
export const DESK_FLAG = 'ai_at_work';
/** One site's own switch: the id lower case with no hyphens, as the other per-site switches name theirs. */
export const deskSiteFlag = (ws: string): string => `${DESK_FLAG}_ws_${ws.toLowerCase().replaceAll('-', '')}`;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function handleDeskRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: DeskRouteDeps,
): Promise<boolean> {
  if (url.pathname !== PATH || (req.method ?? 'GET') !== 'GET') return false;
  const ws = deps.workspaceFrom(url, null);
  if (!ws) { json(res, 400, { error: 'workspace is required' }); return true; }
  const authz = await deps.requireRole(req, ws, 'member');
  if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
  const on = (await isFlagOn(deps.store as never, DESK_FLAG)) || (await isFlagOn(deps.store as never, deskSiteFlag(ws)));
  if (!on) { json(res, 404, { error: 'not_found' }); return true; }
  json(res, 200, { on: true });
  return true;
}
