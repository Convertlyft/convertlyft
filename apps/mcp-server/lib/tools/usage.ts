/**
 * AGENT SURFACE S11 (D17 amended, D25/P13, D31) — `cvl_usage`: usage and the
 * budget, on request. One read (`packages/db/src/usage.ts`) shared with the
 * in-app usage panel (`/connect/usage`), so the two cannot disagree.
 *
 * The credit block is the owner's (§7.2, the Billing room is owner-only): it is
 * filled only when the seat that minted this token may see billing right now.
 */
import { readShownUsage } from '../../../../packages/db/src/usage';
import { spec, type McpTool } from '../registry';
import { seatMay } from './seo-research';

export const usage: McpTool = {
  ...spec('cvl_usage'),
  async run(ctx) {
    // Pricing v2: the month's allowances instead of the credit block (readShownUsage).
    return readShownUsage(ctx.db, ctx.workspaceId, { credits: await seatMay(ctx, 'billing') });
  },
};
