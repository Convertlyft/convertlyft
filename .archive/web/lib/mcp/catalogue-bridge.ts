import { DEMO_CREDENTIAL_PREFIX, getDb } from '@convertlyft/db';
import { scrubCredits } from '../../../../packages/db/src/pricing-v2-scrub';
import { liveTools } from '../../../../apps/mcp-server/lib/catalogue';
import { provideRoomChain } from '../../../../apps/mcp-server/lib/tools/seo-room';
import { doorRoomActions } from '../../../../apps/web/seo-room-door.mjs';
import {
  ToolFailure as CatalogueToolFailure,
  type McpTool as CatalogueTool,
  type ToolContext as CatalogueContext,
} from '../../../../apps/mcp-server/lib/registry';
import type { PgDriver } from '../../../../packages/db/src/driver';
import { doorZone } from '../../../../packages/db/src/workspace-timezone';
import { ToolFailure, type McpTool, type ToolContext } from './registry';

/**
 * THE BRIDGE FROM THE DOOR PRODUCTION SERVES TO THE CATALOGUE ASK RUNS.
 *
 * Measured 2026-09-01 against `mcp.convertlyft.example/mcp` with a real token:
 * `tools/call cvl_ask` answered `no tool named cvl_ask`, and `cvl_seo_rank`
 * the same. This transport (`transport.ts`) resolved every name from
 * `registry.ts` — the nineteen tools of the archived application — while
 * `apps/mcp-server/lib/catalogue.ts`, the twenty-eight-tool list the chat runs
 * in-process and every design document calls "one registration serving MCP,
 * the REST API and Ask alike", was deployed nowhere public. The Railway
 * service for it holds no deployment and no domain. So an MCP client could not
 * talk to the agent, and the doors the product advertises did not agree.
 *
 * WHAT THIS DOES. Every catalogue tool whose NAME the archived registry does
 * not carry is adapted to this transport's call shape and appended to the
 * published list. A name present in both resolves to the ARCHIVED one, so a
 * client built against yesterday's list gets yesterday's payload — this is a
 * widening, never a swap.
 *
 * WHAT THE ADAPTER SUPPLIES, and why each is honest:
 *   - `db`: the catalogue's tools take the driver as an argument; the archived
 *     ones reach for `getDb()` themselves. Same pool, handed explicitly.
 *   - `principal`: this door refuses every credential kind but a personal
 *     access token before a tool is reached (`credential_kind_not_accepted`),
 *     so the principal here is always a PAT. `isDemo` is read off the audit
 *     identity the resolver already stamps (`demo:` prefix), which is the same
 *     fact `quota.ts` keys its demo buckets on — no second source.
 *   - refusals: the catalogue's `ToolFailure` becomes this registry's, carrying
 *     the same message and detail, so the transport's `isError` path is the
 *     one the model already reads.
 */
// Agent Surface S11 (D26): the production door runs the room's paid steps
// through the room's own chain. Handed in here, not imported by the catalogue,
// because connect-server bundles the catalogue for Ask (seo-room.ts says why).
provideRoomChain(doorRoomActions);

function adapt(tool: CatalogueTool): McpTool {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema as McpTool['inputSchema'],
    scopes: tool.scopes,
    hiddenWhenScoped: tool.hiddenWhenScoped,
    mirrors: tool.mirrors,
    narrowWith: tool.narrowWith,
    keepFields: tool.keepFields,
    alternate: tool.alternate,
    class: tool.class,
    executesWithScope: tool.executesWithScope,
    async run(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
      if (ctx.principal.kind !== 'pat') {
        throw new ToolFailure('this door takes a personal access token; no other credential reaches a tool here.', {
          code: 'credential_kind_not_accepted',
        });
      }
      const db = (await getDb()).rawDriver() as unknown as PgDriver;
      const context: CatalogueContext = {
        workspaceId: ctx.workspaceId,
        scopes: ctx.scopes,
        credential: ctx.credential,
        principal: { ...ctx.principal, isDemo: ctx.credential.startsWith(DEMO_CREDENTIAL_PREFIX) },
        db,
        scopedWorkspaceId: ctx.scopedWorkspaceId,
        // Owner 2026-10-16: the API and MCP count UTC days everywhere. CVL-758 (owner Q107): Ask's own step
        // credential, and only that, counts the site's days (its report zone), as the dashboard does.
        reportZone: await doorZone(db, ctx.workspaceId, ctx.askStep),
      };
      try {
        return scrubCredits(await tool.run(context, args));
      } catch (error) {
        if (error instanceof CatalogueToolFailure) {
          throw new ToolFailure(error.message, { code: 'refused', ...scrubCredits(error.detail ?? {}) });
        }
        throw error;
      }
    },
  };
}

/** The catalogue tools this door did not already have, adapted. Order is the
 *  catalogue's own — appended, never shuffled, for the same reason its file
 *  says so. `liveTools`, not `TOOLS`: with Ask switched off the catalogue
 *  withholds `cvl_ask`, and this door must not publish it behind its back. */
export function bridgedTools(archived: readonly McpTool[]): McpTool[] {
  const have = new Set(archived.map((t) => t.name));
  return liveTools().filter((tool) => !have.has(tool.name)).map(adapt);
}
