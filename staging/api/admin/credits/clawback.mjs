import { adminRoute } from '../../_lib/admin-guard.mjs';
import { executeCreditAction } from '../../_lib/admin-credit-execute.mjs';

/** POST /api/admin/credits/clawback { nonce } — run a previewed clawback (step-up required). */
export default adminRoute((req, res, ctx) => executeCreditAction(req, res, ctx, 'credit.clawback'), { methods: ['POST'] });
