import { adminRoute, readJsonBody, takePendingAction } from '../../_lib/admin-guard.mjs';
import { runAllowanceGrant } from '../../_lib/admin-allowance-grants.mjs';
import { audit, inTransaction } from '../../_lib/admin-store.mjs';
import { json } from '../../_lib/respond.mjs';

/** POST /api/admin/allowances/grant { nonce } — run a previewed support grant (step-up required); the grant and its audit row commit together. */
export default adminRoute(async (req, res, ctx) => {
  const body = await readJsonBody(req);
  const taken = await takePendingAction(req, ctx, { nonce: body?.nonce, action: 'allowance.grant' });
  if (!taken.ok) return json(res, taken.status, { error: taken.error });
  const input = taken.payload.input;
  const result = await inTransaction(async (client) => {
    const done = await runAllowanceGrant(client, input, { actorUserId: ctx.session.actorId, dryRun: false });
    await audit({
      actorId: ctx.session.actorId, actorEmail: ctx.session.email,
      action: 'admin.allowance.grant', targetType: 'billing_account', targetId: input.billingAccountId,
      before: done.ok ? done.before : undefined,
      after: done.ok ? { ...done.after, grant: done.grant } : { refused: done.reason },
      reason: input.reason, outcome: done.ok ? 'ok' : 'refused',
      ip: ctx.ip, userAgent: req.headers?.['user-agent'] ?? null,
    }, client);
    return done;
  });
  if (!result.ok) return json(res, 409, { error: result.reason });
  return json(res, 200, result);
}, { methods: ['POST'] });
