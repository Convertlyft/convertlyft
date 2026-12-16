import { adminRoute } from '../_lib/admin-guard.mjs';
import { listWorkspaces, workspaceDetail } from '../_lib/admin-reporting.mjs';
import { setWorkspaceOverride } from '../_lib/admin-reporting-writes.mjs';
import { dispatchPost, intParam, internalParam, urlOf } from '../_lib/admin-route-helpers.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * Tab 2, Workspaces (decisions doc §1.1; R17, R18).
 *   GET  /api/admin/workspaces?page=&perPage=&internal=exclude  the list, deleted sites included (anonymised)
 *   GET  /api/admin/workspaces?id=<uuid>                         one workspace: plan, usage meters, cost vs
 *                                                               revenue, jobs, errors (read-only; A7 adds actions)
 *   POST { action: 'override', workspaceId, treatAsCustomer, reason }  the audited "treat as customer" switch
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default adminRoute(async (req, res, ctx) => {
  if (req.method === 'POST') return dispatchPost(req, res, ctx, { override: setWorkspaceOverride });
  const url = urlOf(req);
  const id = url.searchParams.get('id');
  if (id !== null) {
    if (!UUID_RE.test(id)) return json(res, 400, { error: 'bad_input', field: 'id' });
    const one = await workspaceDetail(id.toLowerCase());
    return one ? json(res, 200, { data: one }) : json(res, 404, { error: 'not_found' });
  }
  const perPage = intParam(url, 'perPage', 50, 200);
  const page = intParam(url, 'page', 1, 100000);
  const { rows, total } = await listWorkspaces({ internal: internalParam(url), limit: perPage, offset: (page - 1) * perPage });
  return json(res, 200, { data: rows, total, window: { events30d: 'last 30 days (UTC hours)', cost30d: 'last 30 UTC days' } });
}, { methods: ['GET', 'POST'] });
