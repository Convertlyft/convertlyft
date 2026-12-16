import { adminRoute, holdPendingAction, readJsonBody } from '../../_lib/admin-guard.mjs';
import { clientStore, needsSuperAdmin, readCreditRequest, runCreditAction } from '../../_lib/admin-credits.mjs';
import { inTransaction } from '../../_lib/admin-store.mjs';
import { json } from '../../_lib/respond.mjs';

/**
 * POST /api/admin/credits/preview — "Preview changes" for a credit grant or
 * clawback (decisions §1.2: dry run first). The real write runs inside
 * BEGIN … ROLLBACK and the before/after comes back with a one-time nonce; the
 * request is parked server-side, so what /grant or /clawback runs after the
 * TOTP step-up is exactly what was previewed.
 */
export default adminRoute(async (req, res, ctx) => {
  const parsed = readCreditRequest(await readJsonBody(req));
  if (!parsed.ok) return json(res, 400, { error: parsed.error, field: parsed.field });
  if (needsSuperAdmin(parsed) && ctx.session.role !== 'super_admin') return json(res, 403, { error: 'super_admin_required' });

  const preview = await inTransaction((client) =>
    runCreditAction(clientStore(client), parsed, { actorUserId: ctx.session.actorId, dryRun: true }));
  if (!preview.ok) return json(res, 409, { error: preview.reason });

  const held = await holdPendingAction(ctx, { action: parsed.action, payload: { kind: parsed.kind, input: parsed.input } });
  return json(res, 200, { preview, nonce: held.nonce, expiresAt: held.expiresAt.toISOString() });
}, { methods: ['POST'] });
