import { adminRoute, holdPendingAction, readJsonBody } from '../_lib/admin-guard.mjs';
import { DIRECT_ACTIONS, STEP_UP_ACTIONS, listControls, readControlRequest, runDirectAction, workspaceControls } from '../_lib/admin-controls.mjs';
import { endAmend, endViewAs, openViewAs } from '../_lib/admin-view-as.mjs';
import { inTransaction } from '../_lib/admin-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * Admin module A7 — account controls (decisions §1.2, §4, §6.3; Q9, Q10, R16).
 *
 * GET  /api/admin/controls                  every workspace with its suspension and ingest state
 * GET  /api/admin/controls?workspace=<uuid> one workspace: state, tokens, notices, view-as and amend windows
 * POST /api/admin/controls { action, confirm: true, reason, <target> }
 *   suspend_soft | unsuspend            billing_account_id
 *   pause_ingest | resume_ingest        workspace_id
 *   revoke_token                        token_id
 *   view_as                             workspace_id  -> { enterUrl, expiresAt } (30 min, read-only)
 *   end_view_as | end_amend             id
 *   suspend_lock (billing_account_id) | amend_start (workspace_id) | mfa_reset (user_id, Q38)
 *       super_admin only; PARKED -> { nonce }; run by POST /api/admin/controls/run
 *       after a TOTP step-up (decisions §1.2 "lock = super_admin + TOTP", §4 amend).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default adminRoute(async (req, res, ctx) => {
  if (req.method === 'GET') {
    const ws = new URL(req.url ?? '/', 'http://admin').searchParams.get('workspace');
    if (ws === null) {
      const data = await listControls();
      return json(res, 200, { data, total: data.length });
    }
    if (!UUID.test(ws)) return json(res, 400, { error: 'bad_workspace' });
    const detail = await workspaceControls(ws);
    return detail ? json(res, 200, detail) : json(res, 404, { error: 'unknown_workspace' });
  }

  const parsed = readControlRequest(await readJsonBody(req));
  if (!parsed.ok) return json(res, 400, { error: parsed.error, field: parsed.field });
  const meta = { userAgent: req.headers?.['user-agent'] ?? null };

  if (STEP_UP_ACTIONS.includes(parsed.action)) {
    if (ctx.session.role !== 'super_admin') return json(res, 403, { error: 'super_admin_required' });
    const held = await holdPendingAction(ctx, { action: `control.${parsed.action}`, payload: parsed });
    return json(res, 200, { held: true, nonce: held.nonce, expiresAt: held.expiresAt.toISOString() });
  }

  const result = await inTransaction(async (client) => {
    if (DIRECT_ACTIONS.includes(parsed.action)) return runDirectAction(client, parsed, ctx, meta);
    if (parsed.action === 'view_as') return openViewAs(client, { workspaceId: parsed.target, reason: parsed.reason }, ctx, meta);
    if (parsed.action === 'end_view_as') return endViewAs(client, { jti: parsed.target }, ctx, meta);
    return endAmend(client, { id: parsed.target }, ctx, meta);
  });
  if (!result.ok) return json(res, result.error === 'view_as_not_configured' ? 503 : 409, { error: result.error });
  return json(res, 200, result);
}, { methods: ['GET', 'POST'] });
