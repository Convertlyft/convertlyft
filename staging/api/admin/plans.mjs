import { adminRoute } from '../_lib/admin-guard.mjs';
import { UUID, accountPlanState } from '../_lib/admin-promos.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/admin/plans?account=<uuid> - one billing account's plan: the paid
 * tier (what Stripe sold), the open override (comp, trial, sandbox), the
 * effective plan (the higher of the two), and whether "Change paid plan" can
 * run and why not.
 */
export default adminRoute(async (req, res) => {
  const account = new URL(req.url ?? '/', 'http://admin').searchParams.get('account');
  if (account === null || !UUID.test(account)) return json(res, 400, { error: 'bad_account' });
  const state = await accountPlanState(account);
  return state ? json(res, 200, state) : json(res, 404, { error: 'unknown_account' });
});
