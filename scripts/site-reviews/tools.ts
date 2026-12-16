/**
 * CVL-519 — one MCP read tool run in-process for a review, exactly as the MCP dispatch runs it for the customer's AI
 * app: the same catalogue tool, the site's workspace, UTC days (the dispatch's zone). Read tools only: a tool that
 * spends (a paid search read) is refused here, so a review can never buy anything through this door (S3, G16).
 */
import type { PgDriver } from '../../packages/db/src/driver';
import { TOOLS } from '../../apps/mcp-server/lib/catalogue';
import type { ToolContext } from '../../apps/mcp-server/lib/registry';

export async function runReadTool<T>(db: PgDriver, workspaceId: string, name: string, args: Record<string, unknown>): Promise<T> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`${name} is not in the catalogue`);
  if (tool.class !== 'read') throw new Error(`${name} is not a read: a review never runs a tool that spends`);
  // Typed as the dispatch's own context (Ask builds it the same way), so a field the tools gain is a type error here.
  const ctx: ToolContext = {
    workspaceId,
    // A review holds no token scopes, like a person in the product.
    scopes: [] as never,
    principal: { kind: 'ask', name: 'Site review' },
    credential: 'review:job',
    db,
    scopedWorkspaceId: workspaceId,
    reportZone: 'UTC',
  };
  return (await tool.run(ctx, args)) as T;
}
