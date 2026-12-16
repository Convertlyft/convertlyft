/**
 * AGENT SURFACE S11 — `GET /connect/usage`: the in-app view of usage and the
 * budget, on request (D17 amended, D25/P13, D31). The SAME read as the
 * `cvl_usage` tool and its REST twin (`packages/db/src/usage.ts`), so the room
 * and an agent cannot be told two different things.
 *
 * Usage about the site — today's search-data spend against its daily ceiling,
 * research bought, answers the tools gave — is a member's to see, like every
 * other reading about the site. The CREDIT BALANCE is not: it stays with the
 * billing right (§7.2; `/connect/billing` is owner-only), and a seat without it
 * gets `credits: null` and a sentence, never a zero.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { readShownUsage } from '../../../packages/db/src/usage.ts';

export interface UsageRouteDeps {
  store: PgDriver;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** Answers `/connect/usage`; false for any other path. */
export async function handleUsageRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: UsageRouteDeps,
): Promise<boolean> {
  if (url.pathname !== '/connect/usage') return false;
  if ((req.method ?? 'GET') !== 'GET') {
    json(res, 405, { error: 'method_not_allowed' });
    return true;
  }
  const ws = deps.workspaceFrom(url, null);
  if (!ws) {
    json(res, 400, { error: 'bad_workspace' });
    return true;
  }
  const authz = await deps.requireRole(req, ws, 'member');
  if (!authz.ok) {
    json(res, authz.status, { error: authz.error });
    return true;
  }
  const billing = await deps.requireRole(req, ws, 'billing');
  json(res, 200, await readShownUsage(deps.store, ws, { credits: billing.ok }));
  return true;
}
