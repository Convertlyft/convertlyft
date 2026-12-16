import { adminRoute, readJsonBody, takePendingAction } from '../../_lib/admin-guard.mjs';
import { createPromoAudited } from '../../_lib/admin-promos.mjs';
import { json } from '../../_lib/respond.mjs';

/** POST /api/admin/promos/run { nonce } - create a parked discount code (fresh TOTP step-up required). */
export default adminRoute(async (req, res, ctx) => {
  const body = await readJsonBody(req);
  const taken = await takePendingAction(req, ctx, { nonce: body?.nonce, action: 'promo.create' });
  if (!taken.ok) return json(res, taken.status, { error: taken.error });
  const made = await createPromoAudited(taken.payload.input, ctx, { req, source: taken.payload.source ?? null });
  return made.ok ? json(res, 200, { promo: made.promo }) : json(res, 409, { error: made.reason });
}, { methods: ['POST'] });
