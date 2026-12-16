import { countReplayRecordings, getDb, listReplayRecordings } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../lib/auth';
import { bearerPresent, redirectToTool } from '../../../lib/tool-route';

/**
 * GET /api/replays — which sessions have a recording worth opening.
 *
 * Member-level and workspace-scoped from the caller's own session, matching the
 * playback route it feeds. Deliberately NOT on the reader-key path used by
 * `/api/reports/*`: those return aggregates, while this lists per-individual
 * recordings, and a full-tenant credential that can travel in a query string
 * (`lib/auth.ts` documents that hazard) has no business enumerating them.
 *
 * `limit` is clamped in the query itself, so a hostile value cannot turn this
 * into a table scan.
 *
 * `total` is counted, not inferred from `recordings.length`. The list is a page
 * and the header sentence names a retention window, so reporting the page size
 * as the number kept told an owner their recordings had been deleted early.
 */
export async function GET(req: Request): Promise<Response> {
  // A PERSONAL ACCESS TOKEN, not a session: this path is the spec-declared
  // mirror of `cvl_replays_list` (index only — playback chunks are never
  // served to a credential), and the one REST door for catalogue reads
  // serves it under `replays:read`, the same scope the MCP door demands.
  // The hazard the header names — a full-tenant key in a query string — is
  // the old reader key, not a scoped bearer.
  if (bearerPresent(req)) return redirectToTool(req, 'cvl_replays_list');
  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  const limitParam = new URL(req.url).searchParams.get('limit');
  const parsed = limitParam === null ? NaN : Number(limitParam);
  if (limitParam !== null && (!Number.isFinite(parsed) || parsed <= 0)) {
    return Response.json({ error: 'limit must be a positive number' }, { status: 400 });
  }

  const driver = (await getDb()).rawDriver();
  // One `now` for both queries, so the page and the count cannot disagree
  // about where the retention cutoff falls.
  const now = new Date();
  const [recordings, total] = await Promise.all([
    listReplayRecordings(driver, authz.workspaceId, Number.isFinite(parsed) ? parsed : 100, now),
    countReplayRecordings(driver, authz.workspaceId, now),
  ]);
  return Response.json({ recordings, total });
}
