/**
 * WHAT COUNTS AS YOUR RESULT — the panel's read (owner rulings 15 Nov, Q-S10).
 *
 *   GET /connect/results/counting ?ws   what the site sent in the last 30 days that can be a result, with its count,
 *                                       what counts now, what is suggested, and `may_edit` (any member reads)
 *
 * The store is packages/db/src/result-counting.ts. THE WRITE IS NOT HERE: PATCH /api/workspaces/[id] `results` (the
 * archived route production serves, as the report time zone) writes it and records it in the audit trail, which this
 * pool's role may not. `may_edit` is the rule that route enforces: the Owner or an admin. Two segments under /connect
 * (staging/api/connect/[provider]/[action].mjs matches exactly two).
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { readResultCounting } from '../../../packages/db/src/result-counting.ts';

export interface ResultCountingRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
}

const PATH = '/connect/results/counting';

function json(res: http.ServerResponse, status: number, body: unknown): void {
  // A settings read is re-read right after its own write: never cached.
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
  res.end(JSON.stringify(body));
}

export async function handleResultCountingRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: ResultCountingRouteDeps,
): Promise<boolean> {
  if ((req.method ?? 'GET') !== 'GET' || url.pathname !== PATH) return false;
  const ws = deps.workspaceFrom(url, null);
  if (!ws) { json(res, 400, { error: 'workspace is required' }); return true; }
  const authz = await deps.requireRole(req, ws, 'member');
  if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
  const read = await readResultCounting(deps.store, ws);
  json(res, 200, { ...read, may_edit: authz.role === 'owner' || authz.role === 'admin' });
  return true;
}
