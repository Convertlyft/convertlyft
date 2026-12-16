import { adminRoute, readJsonBody, takePendingAction } from '../../_lib/admin-guard.mjs';
import { runDirectAction } from '../../_lib/admin-controls.mjs';
import { resetTwoStep } from '../../_lib/admin-mfa-reset.mjs';
import { openAmend } from '../../_lib/admin-view-as.mjs';
import { inTransaction } from '../../_lib/admin-store.mjs';
import { json } from '../../_lib/respond.mjs';

/**
 * POST /api/admin/controls/run { nonce, action } — run a parked suspend_lock,
 * amend_start or mfa_reset (a customer's two-step sign-in, Q38): super_admin,
 * a TOTP step-up no older than 15 minutes, the nonce
 * unused and issued to this session for this action (admin-guard
 * takePendingAction). What runs is what was parked, not what the browser resends.
 */
export default adminRoute(async (req, res, ctx) => {
  const body = await readJsonBody(req);
  const action = body?.action;
  if (!['suspend_lock', 'amend_start', 'mfa_reset'].includes(action)) return json(res, 400, { error: 'bad_action' });
  if (ctx.session.role !== 'super_admin') return json(res, 403, { error: 'super_admin_required' });
  const taken = await takePendingAction(req, ctx, { nonce: body?.nonce, action: `control.${action}` });
  if (!taken.ok) return json(res, taken.status, { error: taken.error });
  const parked = taken.payload;
  const meta = { userAgent: req.headers?.['user-agent'] ?? null };
  if (action === 'mfa_reset') {
    // GoTrue calls first, then its own transaction: not inside one held open across HTTP.
    const reset = await resetTwoStep(ctx, parked, meta);
    if (!reset.ok) {
      const { ok: _ok, status, ...refusal } = reset;
      return json(res, status, refusal);
    }
    return json(res, 200, reset);
  }
  const result = await inTransaction((client) =>
    action === 'suspend_lock'
      ? runDirectAction(client, parked, ctx, meta)
      : openAmend(client, { workspaceId: parked.target, reason: parked.reason }, ctx, meta));
  if (!result.ok) return json(res, 409, { error: result.error });
  return json(res, 200, result);
}, { methods: ['POST'] });
