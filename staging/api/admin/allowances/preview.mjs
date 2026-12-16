import { adminRoute, holdPendingAction, readJsonBody } from '../../_lib/admin-guard.mjs';
import { readGrantRequest, runAllowanceGrant } from '../../_lib/admin-allowance-grants.mjs';
import { inTransaction } from '../../_lib/admin-store.mjs';
import { json } from '../../_lib/respond.mjs';

/** POST /api/admin/allowances/preview — "Preview changes" for a support allowance grant (0404): the real insert, rolled back, plus a nonce. */
export default adminRoute(async (req, res, ctx) => {
  const parsed = readGrantRequest(await readJsonBody(req));
  if (!parsed.ok) return json(res, 400, { error: parsed.error, field: parsed.field });
  const preview = await inTransaction((client) => runAllowanceGrant(client, parsed.input, { actorUserId: ctx.session.actorId, dryRun: true }));
  if (!preview.ok) return json(res, 409, { error: preview.reason });
  const held = await holdPendingAction(ctx, { action: 'allowance.grant', payload: { input: parsed.input } });
  return json(res, 200, { preview, nonce: held.nonce, expiresAt: held.expiresAt.toISOString() });
}, { methods: ['POST'] });
