/**
 * AGENT SURFACE S11 (D17) — the eight any-domain SEO research tools on the
 * machine door. Each is a thin wrapper over `createResearch().run`
 * (apps/web/seo-research-door.mjs), which is the ONE path to the provider for
 * them: stored answer first (free), then credentials, then the daily ceilings,
 * then one metered purchase that is stored. No per-call yes (D17 as amended):
 * the class is `write` with the `seo:write` opt-in, so the door runs it rather
 * than drafting, and the ceilings are the spend control.
 *
 * THE SEAT, AS IN THE ROOM. The room's paid presses need the `ai_spend` right
 * (seo-server.mjs: PAID_ACTIONS -> 'ai_spend'), while `seo:write` maps to the
 * `experiments` right. So a token buys only if the seat that minted it may
 * spend right now — never more than the same person could press in the room.
 */
import { createResearch } from '../../../web/seo-research-door.mjs';
import { RESEARCH_TOOL_SPECS } from '../../../../packages/tools/src/research-tool-specs';
import { getMembership, refusal, type Right } from '../../../../packages/db/src/members';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { creditsFor, dryRun, holdToConfirmCost } from './spend';

/** The handlers take a pg-shaped pool ({ rows }); the door holds a driver (rows[]). CVL-537: `transaction` runs `fn` on
 *  ONE client (the driver's own), so a handler's transaction (an allowance lock, its gate and its write) never splits
 *  across the shared pool's connections. */
export const poolOf = (ctx: ToolContext) => ({
  query: async (sql: string, params?: unknown[]) => ({ rows: await ctx.db.query(sql, (params ?? []) as unknown[]) }),
  transaction: <T,>(fn: (tx: ToolContext['db']) => Promise<T>) => ctx.db.transaction(fn),
});

/** May the seat that minted this token use `right` now? Null = yes, else the refusal sentence. */
export async function seatRefusal(ctx: ToolContext, right: Right): Promise<string | null> {
  const p = ctx.principal as { kind: string; tokenId?: string };
  if (p.kind !== 'pat' || !p.tokenId) return `the ${right} right is required`;
  const rows = await ctx.db.query<{ created_by: string | null }>(
    'select created_by from api_tokens where token_id = $1 and revoked_at is null',
    [p.tokenId],
  );
  const userId = rows[0]?.created_by;
  return userId ? refusal(await getMembership(ctx.db, ctx.workspaceId, userId), right) : `the ${right} right is required`;
}

export async function seatMay(ctx: ToolContext, right: Right): Promise<boolean> {
  return (await seatRefusal(ctx, right)) === null;
}

/** Refuses a paid call when the seat may not spend (the room's own rule). */
export async function requireSpendRight(ctx: ToolContext): Promise<void> {
  const refused = await seatRefusal(ctx, 'ai_spend');
  if (refused) throw new ToolFailure(`This would buy search data, and ${refused} on the seat that made this connection. Nothing was bought.`, { code: 'missing_right', required_right: 'ai_spend', http_status: 403 });
}

const asResearch = (name: string): McpTool => ({
  ...spec(name),
  async run(ctx, args) {
    // #90: the estimate first — a dry run buys nothing; confirm_cost is the caller's ceiling.
    if (args.dry_run === true || typeof args.confirm_cost === 'number') {
      const est = await createResearch({ pool: poolOf(ctx), env: process.env }).estimate(ctx.workspaceId, name, args);
      if ('_status' in est) throw new ToolFailure(est.reason, { code: est.error, http_status: est._status });
      const credits = est.stored ? 0 : creditsFor(est.usd_max);
      if (args.dry_run === true) return dryRun(ctx, name, { stored: est.stored });
      holdToConfirmCost(args, credits);
    }
    await requireSpendRight(ctx);
    const out = await createResearch({ pool: poolOf(ctx), env: process.env }).run(ctx.workspaceId, name, args);
    if (typeof out._status === 'number' && out._status >= 400) {
      throw new ToolFailure(String(out.reason ?? out.error), { code: String(out.error), http_status: out._status });
    }
    return out;
  },
});

export const RESEARCH_TOOLS: McpTool[] = RESEARCH_TOOL_SPECS.map((s) => asResearch(s.name));
/** CVL-446 #19: appended at the END of the catalogue (route-lock order). */
export const rankedKeywordsTool: McpTool = asResearch('cvl_seo_ranked_keywords');
/** CVL-621 #2: the sites that link to a site. Appended at the END of the catalogue, like rankedKeywordsTool. */
export const referringDomainsTool: McpTool = asResearch('cvl_seo_referring_domains');
/** CVL-853: long-tail searches from seed searches. Appended at the END of the catalogue, like referringDomainsTool. */
export const longTailTool: McpTool = asResearch('cvl_seo_long_tail');
