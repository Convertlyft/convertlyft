import { readJsonBody, takePendingAction } from './admin-guard.mjs';
import { clientStore, needsSuperAdmin, runCreditAction } from './admin-credits.mjs';
import { audit, inTransaction } from './admin-store.mjs';
import { json } from './respond.mjs';

/**
 * Run a previewed credit action: POST { nonce } after a fresh TOTP step-up.
 * The ledger row and its admin_audit row commit together or not at all
 * (decisions §7: DB-only actions write audit in the same transaction).
 */
export async function executeCreditAction(req, res, ctx, action) {
  const body = await readJsonBody(req);
  const taken = await takePendingAction(req, ctx, { nonce: body?.nonce, action });
  if (!taken.ok) return json(res, taken.status, { error: taken.error });
  const request = { kind: taken.payload.kind, action, input: taken.payload.input };
  if (needsSuperAdmin(request) && ctx.session.role !== 'super_admin') return json(res, 403, { error: 'super_admin_required' });

  const result = await inTransaction(async (client) => {
    const done = await runCreditAction(clientStore(client), request, { actorUserId: ctx.session.actorId, dryRun: false });
    await audit({
      actorId: ctx.session.actorId, actorEmail: ctx.session.email,
      action: action === 'credit.grant' ? 'admin.credits.grant' : 'admin.credits.clawback',
      targetType: 'billing_account', targetId: request.input.billingAccountId,
      before: done.ok ? { balance: done.before } : undefined,
      after: done.ok ? { balance: done.after, entry: done.entry, allowNegative: request.input.allowNegative === true } : { refused: done.reason },
      reason: request.input.reason, outcome: done.ok ? 'ok' : 'refused',
      ip: ctx.ip, userAgent: req.headers?.['user-agent'] ?? null,
    }, client);
    return done;
  });
  if (!result.ok) return json(res, 409, { error: result.reason });
  return json(res, 200, result);
}
