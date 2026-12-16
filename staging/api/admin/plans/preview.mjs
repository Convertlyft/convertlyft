import { adminRoute, holdPendingAction, readJsonBody } from '../../_lib/admin-guard.mjs';
import { clientStore } from '../../_lib/admin-credits.mjs';
import { accountPlanState, planChangeHold, promoLibs, readPlanRequest, runOverride } from '../../_lib/admin-promos.mjs';
import { inTransaction } from '../../_lib/admin-store.mjs';
import { json } from '../../_lib/respond.mjs';

/**
 * POST /api/admin/plans/preview { kind: comp | end | change | clear-hold,
 *   billing_account_id, plan?, ends_on?, interval?, reason, confirm: true }
 *
 * comp / end: "Preview changes" - the real write inside BEGIN ... ROLLBACK, the
 * before/after back with a one-time nonce. change: refused with its reason
 * while PAID_PLANS_OPEN is false or there is no subscription; otherwise parked
 * (Stripe cannot be dry-run). clear-hold (CVL-448): the held plan change, or
 * 409 no_hold / change_in_flight; the nonce carries its claim time, so the run
 * clears that marker only. Each runs from /api/admin/plans/run after step-up.
 */
export default adminRoute(async (req, res, ctx) => {
  const { promoAdmin } = await promoLibs();
  const parsed = readPlanRequest(await readJsonBody(req), promoAdmin.isGivableTier);
  if (!parsed.ok) return json(res, 400, { error: parsed.error, field: parsed.field });

  let preview;
  let input = parsed.input;
  if (parsed.kind === 'clear-hold') {
    const hold = await planChangeHold(parsed.input.billingAccountId);
    if (!hold) return json(res, 409, { error: 'no_hold' });
    if (hold.inFlight) return json(res, 409, { error: 'change_in_flight' });
    const before = { to: hold.to, at: hold.at, heldSince: hold.heldSince };
    preview = { ok: true, dryRun: true, hold: before, leftOver: hold.leftOver };
    input = { ...input, atMs: hold.atMs, before };
  } else if (parsed.kind === 'change') {
    const state = await accountPlanState(parsed.input.billingAccountId);
    if (!state) return json(res, 404, { error: 'unknown_account' });
    if (!state.paidChange.enabled) return json(res, 409, { error: state.paidChange.reason });
    preview = {
      ok: true, dryRun: true,
      from: { plan: state.paidPlan, interval: state.interval },
      to: { plan: parsed.input.plan, interval: parsed.input.interval },
    };
  } else {
    preview = await inTransaction((client) =>
      runOverride(clientStore(client), parsed, { actorUserId: ctx.session.actorId, dryRun: true }));
    if (!preview.ok) return json(res, 409, { error: preview.reason });
  }
  const held = await holdPendingAction(ctx, { action: parsed.action, payload: { kind: parsed.kind, input } });
  return json(res, 200, { preview, nonce: held.nonce, expiresAt: held.expiresAt.toISOString() });
}, { methods: ['POST'] });
