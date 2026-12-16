import { getDb } from '@convertlyft/db';
import { archivedSince } from '../../../../../../apps/web/kpi-sql.mjs';
import { authErrorResponse, authenticateReader } from '../../../../lib/auth';

/**
 * GET /api/funnel-report/filter-values?funnel_id=
 *
 * Distinct utm_source / utm_campaign values among the funnel's mapped,
 * non-internal events, each with its unique-visitor count (cap 50) — powers
 * the dashboard's Source/Campaign dropdowns with real choices.
 * Same reader auth; foreign funnel -> 404.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, 'reports:read');
  if (!auth.ok) {
    return authErrorResponse(auth);
  }

  const funnelId = url.searchParams.get('funnel_id');
  if (!funnelId) {
    return Response.json({ error: 'funnel_id query parameter is required' }, { status: 400 });
  }

  const db = await getDb();
  const funnel = await db.getFunnelWithStages(funnelId);
  if (!funnel || funnel.workspace_id !== auth.workspaceId) {
    return Response.json({ error: 'funnel not found' }, { status: 404 });
  }

  // CVL-582 S17c GATE 7b (owner Q56, default (a)): all-time counts over a site with an archived month say where they
  // count from, in one line, rather than count that month as nothing without saying so.
  const archived = await archivedSince((sql, p) => db.rawDriver().query<Record<string, unknown>>(sql, p), auth.workspaceId);
  const since = archived ? `${archived.month}-01T00:00:00.000Z` : null;
  return Response.json({ ...(await db.filterValues(auth.workspaceId, funnelId, since)), ...(archived ? { archived_since: archived } : {}) });
}
