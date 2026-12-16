import { adminRoute } from '../_lib/admin-guard.mjs';
import { accountLedger, listCreditAccounts } from '../_lib/admin-credits.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/admin/credits                — tab 4: every billing account, its
 *   balance and this UTC month's grant and spend, lowest balance first.
 * GET /api/admin/credits?account=<uuid> — one account's ledger (with the
 *   admin's reasons) and what is left of each grant, for a linked clawback.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default adminRoute(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://admin');
  const account = url.searchParams.get('account');
  if (account === null) {
    const data = await listCreditAccounts();
    return json(res, 200, { data, total: data.length });
  }
  if (!UUID.test(account)) return json(res, 400, { error: 'bad_account' });
  return json(res, 200, await accountLedger(account));
});
