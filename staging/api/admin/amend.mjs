import { adminRoute, readJsonBody } from '../_lib/admin-guard.mjs';
import { runAmend } from '../_lib/admin-amend.mjs';
import { inTransaction } from '../_lib/admin-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * POST /api/admin/amend { grant_id, op, input } — one allowlisted change inside
 * an open amend window (decisions §4). super_admin; the window was opened after
 * a TOTP step-up and lasts 15 minutes. The change and its before/after audit
 * row commit together.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default adminRoute(async (req, res, ctx) => {
  const body = await readJsonBody(req);
  if (!UUID.test(String(body?.grant_id ?? ''))) return json(res, 400, { error: 'bad_grant' });
  const result = await inTransaction((client) =>
    runAmend(client, { grantId: body.grant_id, op: body.op, input: body.input }, ctx, { userAgent: req.headers?.['user-agent'] ?? null }));
  if (!result.ok) return json(res, result.status, { error: result.error });
  return json(res, 200, result);
}, { methods: ['POST'] });
