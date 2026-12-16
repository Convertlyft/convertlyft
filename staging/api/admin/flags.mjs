import { adminRoute, readJsonBody } from '../_lib/admin-guard.mjs';
import { listFlags, readFlagRequest, setFlagAudited } from '../_lib/admin-flags.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * CVL-444 S51 (0453): the Convertlyft runtime flags.
 *
 * GET  /api/admin/flags   every flag row: name, enabled, changed_at, changed_by, and the admin
 *                         (actor_email, reason) behind its last admin flip
 * POST /api/admin/flags { name, enabled: boolean, reason, confirm: true }
 *                         sets one flag with its admin_audit row (old -> new) in one transaction;
 *                         409 { error: 'unchanged' } when it already has that state.
 * Every door reads a flip within packages/db/src/runtime-flags.ts FLAG_CACHE_MS (30 s).
 */
export default adminRoute(async (req, res, ctx) => {
  if (req.method === 'GET') {
    const data = await listFlags();
    return json(res, 200, { data, total: data.length });
  }
  const parsed = await readFlagRequest(await readJsonBody(req));
  if (!parsed.ok) return json(res, 400, { error: parsed.error, field: parsed.field });
  const done = await setFlagAudited(parsed, ctx, { userAgent: req.headers?.['user-agent'] ?? null });
  return done.ok ? json(res, 200, { flag: done.flag }) : json(res, 409, { error: done.error });
}, { methods: ['GET', 'POST'] });
