import { adminRoute, holdPendingAction, readJsonBody } from '../_lib/admin-guard.mjs';
import {
  createDraftAudited, deleteDraftAudited, pricingLibs, pricingState, previewImpact, setNoticeAudited, updateDraftAudited,
} from '../_lib/admin-pricing.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * Tab 11, Pricing (admin module A4; decisions §6.1, Q6, Q7, R7–R9, R15, D).
 *
 * GET  /api/admin/pricing           versions with their rows and retention flags, the notice
 *                                   period, retention kept, PAID_PLANS_OPEN and Stripe mode
 *                                   (read-only), pins per version, moves, notices
 * POST /api/admin/pricing {op, ...}
 *   op 'notice'        { days, reason, confirm }        the ONE platform notice period (audited)
 *   op 'draft_create'  { based_on, label, confirm }     a draft copied from a published version
 *   op 'draft_update'  { version, edit }                checked figures on the draft (audited)
 *   op 'draft_delete'  { version, confirm }
 *   op 'preview'       { version, grandfather, tier_map }   the impact preview and its hash
 *   op 'publish'       { version, grandfather, tier_map, hash, confirm }
 *                      → 202 { stepUp, nonce }; runs from POST /api/admin/pricing/run { nonce }
 *                        after a fresh TOTP. The hash must be the preview's.
 */
const intOf = (v) => (Number.isInteger(v) && v > 0 ? v : null);
const REFUSAL_STATUS = { bad_label: 400, bad_value: 400, bad_tier_map: 400 };

export default adminRoute(async (req, res, ctx) => {
  if (req.method === 'GET') return json(res, 200, await pricingState());
  const body = await readJsonBody(req);
  if (!body || typeof body !== 'object') return json(res, 400, { error: 'bad_body' });
  const refused = (out) => json(res, REFUSAL_STATUS[out.reason] ?? 409, { error: out.reason, ...(out.field ? { field: out.field } : {}), ...(out.detail ? { detail: out.detail } : {}) });
  const ticked = body.confirm === true;

  if (body.op === 'preview') {
    const version = intOf(body.version);
    if (version === null) return json(res, 400, { error: 'bad_version' });
    const out = await previewImpact({ version, grandfather: body.grandfather !== false, tierMap: body.tier_map });
    return out.ok ? json(res, 200, { impact: out.impact }) : refused(out);
  }
  if (body.op === 'draft_update') {
    const version = intOf(body.version);
    if (version === null) return json(res, 400, { error: 'bad_version' });
    const out = await updateDraftAudited(version, body.edit ?? {}, ctx, req);
    return out.ok ? json(res, 200, { ok: true }) : refused(out);
  }
  if (!ticked) return json(res, 400, { error: 'confirm_required', field: 'confirm' });

  if (body.op === 'notice') {
    const { priceBookAdmin } = await pricingLibs();
    const days = priceBookAdmin.readNoticeDays(body.days);
    if (days === null) return json(res, 400, { error: 'bad_days', field: 'days' });
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
    if (reason === '') return json(res, 400, { error: 'reason_required', field: 'reason' });
    return json(res, 200, await setNoticeAudited(days, reason, ctx, req));
  }
  if (body.op === 'draft_create') {
    const basedOn = intOf(body.based_on);
    if (basedOn === null) return json(res, 400, { error: 'bad_version', field: 'based_on' });
    const out = await createDraftAudited(basedOn, body.label, ctx, req);
    return out.ok ? json(res, 200, { version: out.version }) : refused(out);
  }
  if (body.op === 'draft_delete') {
    const version = intOf(body.version);
    if (version === null) return json(res, 400, { error: 'bad_version' });
    const out = await deleteDraftAudited(version, ctx, req);
    return out.ok ? json(res, 200, { ok: true }) : refused(out);
  }
  if (body.op === 'publish') {
    const version = intOf(body.version);
    if (version === null) return json(res, 400, { error: 'bad_version' });
    if (typeof body.hash !== 'string' || !/^[0-9a-f]{64}$/.test(body.hash)) return json(res, 400, { error: 'preview_required', field: 'hash' });
    // The preview is checked now (a stale or refused one never reaches step-up) and again at run.
    const grandfather = body.grandfather !== false;
    const now = await previewImpact({ version, grandfather, tierMap: body.tier_map });
    if (!now.ok) return refused(now);
    if (now.impact.hash !== body.hash) return json(res, 409, { error: 'preview_stale' });
    const held = await holdPendingAction(ctx, {
      action: 'pricing.publish', payload: { version, grandfather, tierMap: now.impact.tierMap, hash: body.hash },
    });
    return json(res, 202, { stepUp: true, nonce: held.nonce, expiresAt: held.expiresAt.toISOString(), impact: now.impact });
  }
  return json(res, 400, { error: 'bad_op' });
}, { methods: ['GET', 'POST'] });
