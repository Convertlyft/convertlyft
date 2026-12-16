import { getDb, pathChannelTable } from '@convertlyft/db';
import { resolveReportScope } from '../../../../lib/report-scope';

/**
 * GET /api/reports/paths — the per-landing-page table (SEO S1 / CVL-89):
 * path × channel × sessions × engaged time × conversions × crashes, from
 * external sessions, window-bounded on session start.
 *
 * Floor-aware: when the requested window is open-ended or starts before the
 * workspace's data floor (the date from which landing path + channel are
 * fully populated — see migration 0034), the response carries
 * `status: 'before_data_floor'` and the floor date INSTEAD of rows. A number
 * over that range would be wrong, not merely incomplete, and this product
 * does not print wrong numbers.
 *
 * Auth: the reader model (secret_key OR an account that is a member of the
 * session workspace) — member -> 200, cross-tenant -> 403.
 */
export async function GET(req: Request): Promise<Response> {
  const resolved = await resolveReportScope(req, 'sessions:read');
  if (!resolved.ok) return resolved.response;
  const { scope } = resolved;
  const db = await getDb();

  const table = await pathChannelTable(db.rawDriver(), scope.workspaceId, scope.opts);
  if (table.status === 'before_data_floor') {
    return Response.json({
      window: scope.window,
      filters: scope.filters,
      status: table.status,
      data_floor: table.data_floor,
    });
  }
  return Response.json({
    window: scope.window,
    filters: scope.filters,
    status: table.status,
    rows: table.rows,
  });
}
