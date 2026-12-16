import { adminRoute, readJsonBody } from '../_lib/admin-guard.mjs';
import { MCP_WINDOW_DAYS, addChange, changeInput, mcpUsageTab, mcpWindowDays, trafficParam } from '../_lib/admin-mcp-usage-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * CVL-859, the MCP usage view in the Ask & MCP tab.
 *
 * GET /api/admin/mcp-usage?days=7|28|90&traffic=outsider|all — adoption, who connects, usage and reliability per tool
 * and client, the optimize signals, and the optimization log with each change's before and after. Outsiders only
 * unless traffic=all.
 *
 * POST /api/admin/mcp-usage { tool, kind, why, signal?, commitSha?, changedAt } — appends one row to the optimization
 * log (admin and super_admin; support is not ticked in SUPPORT_MAY). Append-only: a correction is a new row.
 */
export default adminRoute(async (req, res, ctx) => {
  if (req.method === 'POST') {
    const parsed = changeInput(await readJsonBody(req));
    if (!parsed.ok) return json(res, 400, { error: parsed.error });
    return json(res, 201, { id: await addChange(parsed.row, ctx) });
  }
  const url = new URL(req.url ?? '/', 'http://admin');
  const days = mcpWindowDays(url.searchParams.get('days'));
  if (days === null) return json(res, 400, { error: 'bad_window', allowed: MCP_WINDOW_DAYS });
  return json(res, 200, await mcpUsageTab(days, trafficParam(url.searchParams.get('traffic'))));
}, { methods: ['GET', 'POST'] });
