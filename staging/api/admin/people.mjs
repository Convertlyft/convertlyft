import { adminRoute } from '../_lib/admin-guard.mjs';
import { listPeople } from '../_lib/admin-reporting.mjs';
import { setAccountTag } from '../_lib/admin-reporting-writes.mjs';
import { dispatchPost, intParam, urlOf } from '../_lib/admin-route-helpers.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * Tab 3, Users (decisions doc §1.1; R18). "People", in the console's words.
 *   GET  /api/admin/people?q=&page=&perPage=   search by address or id: sign-in providers, workspaces,
 *                                              last sign-in, tag, attribution ("unattributed" when no row)
 *   POST { action: 'tag', userId, kind: internal|external|test|partner|null, reason? }   audited
 */
export default adminRoute(async (req, res, ctx) => {
  if (req.method === 'POST') return dispatchPost(req, res, ctx, { tag: setAccountTag });
  const url = urlOf(req);
  const perPage = intParam(url, 'perPage', 50, 200);
  const page = intParam(url, 'page', 1, 100000);
  const { rows, total } = await listPeople({ q: url.searchParams.get('q') ?? '', limit: perPage, offset: (page - 1) * perPage });
  return json(res, 200, { data: rows, total });
}, { methods: ['GET', 'POST'] });
