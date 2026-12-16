import { adminRoute, readJsonBody, takePendingAction } from '../../_lib/admin-guard.mjs';
import { clientStore } from '../../_lib/admin-credits.mjs';
import { changePaidPlan, clearPlanChangeHold, runOverride } from '../../_lib/admin-promos.mjs';
import { audit, inTransaction } from '../../_lib/admin-store.mjs';
import { json } from '../../_lib/respond.mjs';

const KINDS = ['comp', 'end', 'change', 'clear-hold'];

/**
 * POST /api/admin/plans/run { kind, nonce } - run a previewed plan action after
 * a fresh TOTP step-up. comp / end: the override row and its admin_audit row
 * commit together. change: Stripe, with intent and outcome audit rows.
 * clear-hold: the previewed held marker is cleared with its audit row in one
 * transaction; 409 hold_changed when it is no longer that marker.
 */
export default adminRoute(async (req, res, ctx) => {
  const body = await readJsonBody(req);
  if (!KINDS.includes(body?.kind)) return json(res, 400, { error: 'bad_kind' });
  const action = `plan.${body.kind}`;
  const taken = await takePendingAction(req, ctx, { nonce: body?.nonce, action });
  if (!taken.ok) return json(res, taken.status, { error: taken.error });
  const request = { kind: taken.payload.kind, action, input: taken.payload.input };

  if (request.kind === 'clear-hold') {
    const done = await clearPlanChangeHold(request, ctx, req);
    return done.ok ? json(res, 200, done) : json(res, done.status, { error: done.error });
  }
  if (request.kind === 'change') {
    const done = await changePaidPlan(request, ctx, req);
    return done.ok ? json(res, 200, done) : json(res, done.status, { error: done.error });
  }
  const result = await inTransaction(async (client) => {
    const done = await runOverride(clientStore(client), request, { actorUserId: ctx.session.actorId, dryRun: false });
    await audit({
      actorId: ctx.session.actorId, actorEmail: ctx.session.email,
      action: request.kind === 'comp' ? 'admin.plan.comp' : 'admin.plan.end',
      targetType: 'billing_account', targetId: request.input.billingAccountId,
      before: done.ok ? done.before : undefined,
      after: done.ok ? { ...done.after, clawedBack: done.clawedBack } : { refused: done.reason },
      reason: request.input.reason, outcome: done.ok ? 'ok' : 'refused',
      ip: ctx.ip, userAgent: req.headers?.['user-agent'] ?? null,
    }, client);
    return done;
  });
  return result.ok ? json(res, 200, result) : json(res, 409, { error: result.reason });
}, { methods: ['POST'] });
