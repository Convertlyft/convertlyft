import { adminRoute } from '../_lib/admin-guard.mjs';
import { meteringTab } from '../_lib/admin-metering-store.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * GET /api/admin/metering — the Metering health page (admin module A11;
 * pricing spec §6.4, §8 step 8). The last 30 UTC days of metering_coverage
 * (0266, written by the daily reconciliation) per vendor: what the vendor says
 * it billed against what vendor_calls recorded, and the paid-plans gate figure
 * (lowest coverage over each paid vendor's last 14 runs). Read only, through
 * the 0263 readers. A vendor figure that could not be known is null, never 0.
 */
export default adminRoute(async (_req, res) => json(res, 200, await meteringTab()));
