import { conversionPaths, getDb, notAVisitSessions, parseAttributionParams } from '@convertlyft/db';
import { archivedResponse, resolveReportScope } from '../../../../lib/report-scope';

/**
 * GET /api/reports/conversion-paths — CVL-340 Story 9 (docs/EPIC-attribution-module.md).
 *
 * The top 20 channel paths buyers took before converting, each with its buyers, revenue per
 * currency, share of conversions and the converting session ids (replay click-through), plus the
 * path-length and time-to-convert histograms. Query: lookback, goal, first_purchase, group,
 * collapse — the same contract as /api/reports/attribution (parseAttributionParams).
 *
 * Auth: the reader model — member -> 200, cross-tenant -> 403. Scopes sessions:read + reports:read.
 */
/** CVL-582 S17c GATE 7: a read that reaches an archived month (first purchase only, the lookback) is the scope's 400. */
export async function GET(req: Request): Promise<Response> {
  try {
    return await paths(req);
  } catch (error) {
    return archivedResponse(error);
  }
}

async function paths(req: Request): Promise<Response> {
  const resolved = await resolveReportScope(req, ['sessions:read', 'reports:read']);
  if (!resolved.ok) return resolved.response;
  const { scope } = resolved;
  const url = new URL(req.url);
  const params = parseAttributionParams((k) => url.searchParams.get(k));
  if (!params.ok) return Response.json({ error: params.error }, { status: 400 });
  const db = await getDb();
  const [result, notAVisit] = await Promise.all([
    conversionPaths(db.rawDriver(), scope.workspaceId, {
      ...params.value,
      from: scope.opts.from,
      to: scope.opts.to,
      purchaseStageId: scope.purchaseStageId,
    }),
    notAVisitSessions(db.rawDriver(), scope.workspaceId, scope.opts),
  ]);
  return Response.json({ evidence: 'measured', window: scope.window, filters: scope.filters, ...result, not_a_visit_sessions: notAVisit });
}
