import { adminRoute, holdPendingAction, readJsonBody } from '../_lib/admin-guard.mjs';
import {
  UUID, createPromoAudited, deactivatePromoAudited, listPromoCodes, promoDetail, promoLibs,
} from '../_lib/admin-promos.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * Tab 10, Promo codes (admin module A3; decisions §1.2, §6.2; Q4).
 *
 * GET  /api/admin/promos            every code, newest first, with its status
 * GET  /api/admin/promos?id=<uuid>  one code and who redeemed it
 * POST /api/admin/promos {op, confirm: true, ...}
 *   op 'create'     the Stripe-coupons-style form; `code` blank = generated
 *   op 'duplicate'  { id } - the same offer under a new generated code
 *   op 'deactivate' { id }
 * Every write needs the tick and is audited. A DISCOUNT code (create or
 * duplicate) is parked instead: 202 { stepUp, nonce } and it runs from
 * POST /api/admin/promos/run { nonce } after a fresh TOTP.
 */
export default adminRoute(async (req, res, ctx) => {
  if (req.method === 'GET') {
    const id = new URL(req.url ?? '/', 'http://admin').searchParams.get('id');
    if (id === null) {
      const data = await listPromoCodes();
      const { promoAdmin } = await promoLibs();
      // The tiers a trial may give, from plans.ts (the form's picker).
      return json(res, 200, { data, total: data.length, tiers: promoAdmin.tierOptions() });
    }
    if (!UUID.test(id)) return json(res, 400, { error: 'bad_id' });
    const one = await promoDetail(id);
    return one ? json(res, 200, one) : json(res, 404, { error: 'not_found' });
  }

  const body = await readJsonBody(req);
  if (!body || typeof body !== 'object') return json(res, 400, { error: 'bad_body' });
  if (body.confirm !== true) return json(res, 400, { error: 'confirm_required', field: 'confirm' });
  const { promoAdmin } = await promoLibs();

  let input;
  let source = null;
  if (body.op === 'create') {
    const read = promoAdmin.readPromoInput(body);
    if (!read.ok) return json(res, 400, { error: read.error, field: read.field });
    input = read.input;
  } else if (body.op === 'duplicate' || body.op === 'deactivate') {
    if (typeof body.id !== 'string' || !UUID.test(body.id)) return json(res, 400, { error: 'bad_id' });
    if (body.op === 'deactivate') {
      const done = await deactivatePromoAudited(body.id, ctx, req);
      return done ? json(res, 200, { promo: done }) : json(res, 409, { error: 'not_active' });
    }
    const one = await promoDetail(body.id);
    if (!one) return json(res, 404, { error: 'not_found' });
    input = promoAdmin.duplicateInput(one.promo);
    // CVL-448 (a): credit codes are retired; a copy of an old one would be a new one (readPromoInput refuses it too).
    if (input.kind === 'credits') return json(res, 400, { error: 'credit_promos_retired', field: 'kind' });
    // A copy of an expired code is not born expired: the admin sets a new date.
    if (input.expiresAt !== null && Date.parse(input.expiresAt) <= Date.now()) input.expiresAt = null;
    source = body.id;
  } else {
    return json(res, 400, { error: 'bad_op' });
  }

  if (input.kind === 'discount') {
    // Money off a price: the code is created only after a fresh TOTP step-up.
    const held = await holdPendingAction(ctx, { action: 'promo.create', payload: { input, source } });
    return json(res, 202, { stepUp: true, nonce: held.nonce, expiresAt: held.expiresAt.toISOString(), input });
  }
  const made = await createPromoAudited(input, ctx, { req, source });
  return made.ok ? json(res, 200, { promo: made.promo }) : json(res, 409, { error: made.reason });
}, { methods: ['GET', 'POST'] });
