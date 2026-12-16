/**
 * `GET /connect/github/status` — the GitHub card's own live read.
 *
 * WHY THIS EXISTS. The card used to take its row from the dashboard's
 * `/connections`, which is a thirty-second TTL cache on a different service,
 * fetched exactly once when the page mounted. Straight after the install
 * callback redirected back, the page therefore showed the green "GitHub is
 * connected" banner and a "Not connected" chip at the same time, and kept
 * showing it until somebody reloaded — OBS-38(b).
 *
 * The two brokered Google cards never had that problem: they poll
 * `/connect/channels` on THIS service every five seconds, uncached, and take
 * its answer over the dashboard's. This is the same arrangement for the one
 * native provider.
 *
 * READ-ONLY BY CONSTRUCTION. It lists and it answers. It never reconciles,
 * never mints a token, never touches GitHub, and never writes a row — so
 * polling it costs one indexed SELECT and can have no side effect, however
 * often the card asks.
 *
 * IT READS `config.environment`, like every other read on this service. That is
 * the other half of the same observation: `connections` is keyed
 * (workspace_id, provider, environment), one workspace can hold two `github`
 * rows, and a read that ignores the environment can answer about the wrong one.
 *
 * THE INSTALLATION ID IS NOT RETURNED. `account_ref` names the customer's
 * GitHub App installation; the card has no use for it and the same rule already
 * governs the MCP tool that reports connections (apps/mcp-server/lib/tools/
 * core.ts). Status, custody, the chosen repository and the timestamps are what
 * a card renders.
 *
 * MOUNT IT BELOW THE OWNER-TOKEN GATE. Unlike the two routes in
 * `github-routes.ts`, the caller here is our own dashboard, which has a token.
 */

import type http from 'node:http';
import type { ConnectConfig } from './config.ts';
import { listConnections, type PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';

export interface GithubStatusDeps {
  config: ConnectConfig;
  store: PgDriver;
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** A READ, so `member` — 401 unauthenticated · 403 non-member. */
  requireRole: RequireRole;
}

/** True when it handled the request, false when the path was not its own —
 *  the same contract every other route module here answers. */
export async function handleGithubStatus(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: GithubStatusDeps,
): Promise<boolean> {
  if (url.pathname !== '/connect/github/status' || (req.method ?? 'GET') !== 'GET') return false;

  const ws = deps.workspaceFrom(url, null);
  if (!ws) {
    deps.json(res, 400, { error: 'bad_workspace' });
    return true;
  }
  // The card polls this every few seconds, so it runs often — it is still one
  // indexed SELECT on `workspace_members` in front of one on `connections`.
  const authz = await deps.requireRole(req, ws, 'member');
  if (!authz.ok) {
    deps.json(res, authz.status, { error: authz.error });
    return true;
  }

  const rows = await listConnections(deps.store, ws, deps.config.environment);
  const row = rows.find((r) => r.provider === 'github');
  // A workspace that has never connected is a 200 with a null row, never a 404:
  // "we looked, there is nothing" is an answer, and a 404 would read to the
  // card as the route being missing — which is the failure it was built for.
  deps.json(res, 200, {
    row: row
      ? {
          provider: row.provider,
          custody: row.custody,
          status: row.status,
          environment: row.environment,
          asset_ref: row.asset_ref,
          asset_label: row.asset_label,
          connected_at: row.connected_at,
          last_ok_at: row.last_ok_at,
          revoke_incomplete: row.revoke_requested_at !== null,
        }
      : null,
  });
  return true;
}
