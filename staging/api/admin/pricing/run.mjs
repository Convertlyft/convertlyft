import { adminRoute, readJsonBody, takePendingAction } from '../../_lib/admin-guard.mjs';
import { publishRun } from '../../_lib/admin-pricing.mjs';
import { json } from '../../_lib/respond.mjs';

/** POST /api/admin/pricing/run { nonce } - publish a previewed price book version (fresh TOTP step-up required). */
export default adminRoute(async (req, res, ctx) => {
  const body = await readJsonBody(req);
  const taken = await takePendingAction(req, ctx, { nonce: body?.nonce, action: 'pricing.publish' });
  if (!taken.ok) return json(res, taken.status, { error: taken.error });
  const out = await publishRun(taken.payload, ctx, req);
  return out.ok ? json(res, 200, out) : json(res, 409, { error: out.reason });
}, { methods: ['POST'] });
