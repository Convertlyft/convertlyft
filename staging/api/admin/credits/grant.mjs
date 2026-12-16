import { adminRoute } from '../../_lib/admin-guard.mjs';
import { executeCreditAction } from '../../_lib/admin-credit-execute.mjs';

/** POST /api/admin/credits/grant { nonce } — run a previewed grant (step-up required). */
export default adminRoute((req, res, ctx) => executeCreditAction(req, res, ctx, 'credit.grant'), { methods: ['POST'] });
